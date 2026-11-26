// /api/search.js
// Free, key-less web search done on the server (no CORS problems):
//   • DuckDuckGo HTML results        • Bing HTML results
//   • Google News RSS (fresh news)   • Wikipedia (user language + English)
//   • SearXNG public instances       • GitHub (only for programming questions)
// The top web pages are fetched and reduced to plain text ("deep read") so the
// model can answer from real, current content.
//
// Live data ("instant answers"), no key needed: exchange rates (open.er-api.com, open access).
//
// POST { query, language: 'tr' | 'en' | …, deepRead: true, depth: 'normal' | 'deep' }

import { guard, isPublicHttpUrl } from './_lib/guard.js';

const TIMEOUT_MS = 7000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function fetchWithTimeout(url, ms, init = {}) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), ms);
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(t));
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ');
}
const stripTags = s => decodeHtmlEntities(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

function normalizeUrlKey(url) {
  try { const u = new URL(url); return (u.hostname.replace(/^www\./, '') + u.pathname).replace(/\/$/, '').toLowerCase(); }
  catch (e) { return url; }
}
function dedupeResults(list) {
  const seen = new Set();
  const out = [];
  for (const r of list) {
    if (!r || !r.url || !r.title || !/^https?:\/\//.test(r.url)) continue;
    const key = normalizeUrlKey(r.url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}
const REGION = { tr: 'tr-tr', en: 'us-en', de: 'de-de', fr: 'fr-fr', es: 'es-es', it: 'it-it', pt: 'br-pt', ru: 'ru-ru', ar: 'xa-ar', ja: 'jp-jp', ko: 'kr-kr', zh: 'cn-zh', nl: 'nl-nl', pl: 'pl-pl' };
const GL = { tr: 'TR', en: 'US', de: 'DE', fr: 'FR', es: 'ES', it: 'IT', pt: 'BR', ru: 'RU', ar: 'SA', ja: 'JP', ko: 'KR', zh: 'CN', nl: 'NL', pl: 'PL' };

// ---------- DuckDuckGo (HTML endpoint) ----------
async function searchDuckDuckGo(query, lang) {
  try {
    const r = await fetchWithTimeout('https://html.duckduckgo.com/html/', TIMEOUT_MS, {
      method: 'POST',
      headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', 'Accept-Language': lang },
      body: new URLSearchParams({ q: query, kl: REGION[lang] || 'wt-wt' }).toString()
    });
    if (!r.ok) return [];
    const html = await r.text();
    const out = [];
    const blocks = html.split(/<div class="result results_links/).slice(1);
    for (const b of blocks) {
      if (/result--ad/.test(b.slice(0, 200))) continue;
      const a = b.match(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
      if (!a) continue;
      let url = decodeHtmlEntities(a[1]);
      const ud = url.match(/[?&]uddg=([^&]+)/);
      if (ud) url = decodeURIComponent(ud[1]);
      if (url.startsWith('//')) url = 'https:' + url;
      if (/duckduckgo\.com\/y\.js/.test(url)) continue;
      const sn = b.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
      out.push({ title: stripTags(a[2]).slice(0, 120), url, snippet: stripTags(sn ? sn[1] : '').slice(0, 320), source: 'DuckDuckGo' });
      if (out.length >= 8) break;
    }
    return out;
  } catch (e) { return []; }
}

// ---------- Bing (HTML) ----------
async function searchBing(query, lang) {
  try {
    const gl = GL[lang] || 'US';
    const r = await fetchWithTimeout(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=${lang}&cc=${gl}&count=10`, TIMEOUT_MS, {
      headers: { 'User-Agent': UA, 'Accept-Language': `${lang},en;q=0.8` }
    });
    if (!r.ok) return [];
    const html = await r.text();
    const out = [];
    const blocks = html.split(/<li class="b_algo"/).slice(1);
    for (const b of blocks) {
      const a = b.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
      if (!a) continue;
      let url = decodeHtmlEntities(a[1]);
      // bing sometimes wraps links: /ck/a?...&u=a1<base64url>
      const u = url.match(/[?&]u=a1([^&]+)/);
      if (u) { try { url = Buffer.from(u[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch (_) {} }
      const sn = b.match(/<p[^>]*>([\s\S]*?)<\/p>/);
      out.push({ title: stripTags(a[2]).slice(0, 120), url, snippet: stripTags(sn ? sn[1] : '').slice(0, 320), source: 'Bing' });
      if (out.length >= 8) break;
    }
    return out;
  } catch (e) { return []; }
}

// ---------- Google News RSS (fresh news, no key) ----------
async function searchNews(query, lang) {
  try {
    const gl = GL[lang] || 'US';
    const r = await fetchWithTimeout(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${lang}&gl=${gl}&ceid=${gl}:${lang}`, TIMEOUT_MS, { headers: { 'User-Agent': UA } });
    if (!r.ok) return [];
    const xml = await r.text();
    return xml.split('<item>').slice(1, 6).map(it => {
      const g = tag => { const m = it.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`)); return m ? decodeHtmlEntities(m[1].replace(/<!\[CDATA\[|\]\]>/g, '')).trim() : ''; };
      const date = g('pubDate');
      const src = g('source');
      return { title: stripTags(g('title')).slice(0, 140), url: g('link'), snippet: `${src ? src + ' · ' : ''}${date ? new Date(date).toISOString().slice(0, 10) : ''}`, source: 'News' };
    }).filter(x => x.url);
  } catch (e) { return []; }
}

// ---------- SearXNG (JSON API) ----------
const SEARXNG_INSTANCES = ['https://searx.be', 'https://priv.au', 'https://search.inetol.net', 'https://searx.tiekoetter.com', 'https://search.hbubli.cc'];
async function searchSearXNG(query, lang) {
  const q = encodeURIComponent(query);
  const attempts = SEARXNG_INSTANCES.map(base =>
    fetchWithTimeout(`${base}/search?q=${q}&format=json&language=${lang || 'auto'}`, TIMEOUT_MS, { headers: { 'User-Agent': UA } }).then(async r => {
      if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) throw new Error('bad');
      const data = await r.json();
      const res = (data.results || []).slice(0, 8).map(x => ({ title: decodeHtmlEntities(x.title || '').slice(0, 120), url: x.url, snippet: decodeHtmlEntities(x.content || '').slice(0, 320), source: 'SearXNG' }));
      if (!res.length) throw new Error('empty');
      return res;
    }));
  try { return await Promise.any(attempts); } catch (e) { return []; }
}

// ---------- Wikipedia ----------
async function searchWikipedia(query, lang) {
  try {
    const r = await fetchWithTimeout(`https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=3&utf8=1`, TIMEOUT_MS, { headers: { 'User-Agent': 'NexusAI/2.0 (search)' } });
    if (!r.ok) return [];
    const data = await r.json();
    return (data?.query?.search || []).map(s => ({
      title: s.title,
      url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(s.title.replace(/ /g, '_'))}`,
      snippet: stripTags(s.snippet).slice(0, 320),
      source: 'Wikipedia'
    }));
  } catch (e) { return []; }
}

// ---------- GitHub (programming questions only) ----------
function looksTechnical(q) {
  return /\b(github|repo|library|librar|framework|npm|pip|package|api|sdk|code|kod|javascript|typescript|python|java|rust|golang|react|vue|node|docker|kubernetes|linux|bug|error|hata)\b/i.test(q);
}
async function searchGitHub(query) {
  try {
    const r = await fetchWithTimeout('https://api.github.com/search/repositories?q=' + encodeURIComponent(query) + '&sort=stars&order=desc&per_page=3', TIMEOUT_MS, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'NexusAI' } });
    if (!r.ok) return [];
    const data = await r.json();
    return (data.items || []).map(repo => ({
      title: repo.full_name + (repo.stargazers_count ? ` ⭐${repo.stargazers_count}` : ''),
      url: repo.html_url,
      snippet: decodeHtmlEntities(repo.description || '').slice(0, 300) + (repo.language ? ` [${repo.language}]` : ''),
      source: 'GitHub'
    }));
  } catch (e) { return []; }
}

// ---------- page text (deep read) ----------
function htmlToText(html) {
  let main = html;
  const art = html.match(/<article[\s\S]*?<\/article>/i) || html.match(/<main[\s\S]*?<\/main>/i);
  if (art && art[0].length > 1500) main = art[0];
  let out = main
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(nav|header|footer|aside|noscript|form|iframe|svg|button)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|section)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  out = decodeHtmlEntities(out).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  return out;
}
async function fetchPageFullText(url, timeoutMs, maxChars = 4000) {
  try {
    // follow redirects manually so every hop is checked (no requests into private networks)
    let current = url;
    let r = null;
    for (let hop = 0; hop < 4; hop++) {
      if (!isPublicHttpUrl(current)) return null;
      r = await fetchWithTimeout(current, timeoutMs, { headers: { 'User-Agent': UA, Accept: 'text/html' }, redirect: 'manual' });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
        current = new URL(r.headers.get('location'), current).toString();
        continue;
      }
      break;
    }
    if (!r || !r.ok || !(r.headers.get('content-type') || '').includes('text/html')) return null;
    const html = (await r.text()).slice(0, 1500000);
    const text = htmlToText(html);
    if (!text || text.length < 200) return null;
    return text.slice(0, maxChars);
  } catch (e) { return null; }
}

function pageTitleFrom(text, url) {
  const first = String(text || '').split('\n').map(x => x.trim()).find(x => x.length > 3 && x.length < 140);
  try { return first || new URL(url).hostname; } catch (e) { return first || url; }
}

// ---------- live data (instant answers) ----------
const CURRENCY_WORDS = [
  [/(\b(usd|dolar|dollar)\b|долл|دولار|美元|ドル|달러)/i, 'USD'],
  [/(\b(eur|euro|avro)\b|евро|يورو|欧元|ユーロ|유로)/i, 'EUR'],
  [/(\b(gbp|sterlin|sterling|pound)\b|фунт|英镑|ポンド|파운드)/i, 'GBP'],
  [/(\btl\b|türk lirası|turkish lira|\blira\b|лир)/i, 'TRY'],
  [/(\b(jpy|yen)\b|日元|円)/i, 'JPY'],
  [/\b(chf|frank|franc)\b/i, 'CHF'],
  [/(\b(rub|ruble|rubl)\b|рубл)/i, 'RUB'],
  [/(\b(cny|yuan|renminbi)\b|人民币)/i, 'CNY'],
  [/\b(azn|manat)\b/i, 'AZN'],
  [/\b(riyal)\b/i, 'SAR'],
  [/\b(aed|dirham)\b/i, 'AED'],
  [/\b(cad)\b/i, 'CAD'], [/\b(aud)\b/i, 'AUD'], [/\b(inr|rupee|rupi)\b/i, 'INR'], [/\b(krw)\b/i, 'KRW']
];
const LOCAL_CURRENCY = { tr: 'TRY', de: 'EUR', fr: 'EUR', es: 'EUR', it: 'EUR', pt: 'EUR', ru: 'RUB', ja: 'JPY', zh: 'CNY', ko: 'KRW', ar: 'SAR', az: 'AZN', en: 'USD' };
const RATE_INTENT = /(kur|kaç|kac|fiyat|price|rate|exchange|döviz|doviz|convert|çevir|cevir|курс|سعر|汇率|為替|환율|wechselkurs|cours|cambio|câmbio|tasso|\d)/i;

async function liveCurrency(q, lang) {
  const found = [];
  for (const [re, code] of CURRENCY_WORDS) if (re.test(q) && !found.includes(code)) found.push(code);
  if (!found.length || !RATE_INTENT.test(q)) return null;
  const local = LOCAL_CURRENCY[lang] || 'USD';
  const r = await fetchWithTimeout('https://open.er-api.com/v6/latest/USD', 5000).catch(() => null);
  if (!r || !r.ok) return null;
  const data = await r.json().catch(() => null);
  const rates = data?.rates;
  if (!rates) return null;
  const pairs = [];
  const targets = found.length === 1 ? [found[0] === local ? (local === 'USD' ? 'EUR' : 'USD') : local] : found.slice(1);
  const bases = found.length === 1 ? (found[0] === local ? ['USD', 'EUR', 'GBP'].filter(c => c !== local) : found) : [found[0]];
  for (const b of bases) for (const t of (found.length === 1 && found[0] === local ? [local] : targets)) {
    if (b === t || !rates[b] || !rates[t]) continue;
    const v = rates[t] / rates[b];
    pairs.push(`1 ${b} = ${v >= 100 ? v.toFixed(2) : v.toFixed(4)} ${t}`);
  }
  if (!pairs.length) return null;
  const updated = data.time_last_update_utc ? new Date(data.time_last_update_utc).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '';
  const text = `LIVE EXCHANGE RATES (updated ${updated}, source: open.er-api.com, mid-market rates; banks/exchange offices apply a spread):\n` + pairs.join('\n');
  return { title: `Live exchange rates — ${pairs[0]}`, url: 'https://www.exchangerate-api.com/', snippet: pairs.join(' · '), fullText: text, source: 'Live data' };
}

const NEWSY = /(haber|son dakika|bugün|dün|güncel|son durum|news|latest|today|yesterday|breaking|current|aktuell|heute|nachrichten|actualit|hoy|noticias|oggi|notizie|новост|сегодня|أخبار|新闻|ニュース|뉴스|202[4-9])/i;

export default async function handler(req, res) {
  if (!(await guard(req, res, { name: 'search', limits: [[12, 60], [150, 3600], [600, 86400]], maxBytes: 20000 }))) return;
  const { query, language, deepRead, depth, url } = req.body || {};
  // read one page (the assistant's "open this link" tool)
  if (typeof url === 'string' && url) {
    const u = url.trim().slice(0, 2000);
    if (!isPublicHttpUrl(u)) { res.status(400).json({ error: 'Only public http(s) URLs can be read.' }); return; }
    const text = await fetchPageFullText(u, 12000, 14000);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ results: text ? [{ title: pageTitleFrom(text, u), url: u, fullText: text, source: 'Page' }] : [] });
    return;
  }
  if (!query || typeof query !== 'string') { res.status(400).json({ error: 'query is required.' }); return; }
  const q = query.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300);
  const lang = typeof language === 'string' && /^[a-z]{2,3}$/.test(language) ? language : 'en';
  const deep = depth === 'deep';

  const [ddg, bing, news, searx, wiki, wikiEn, gh, fx] = await Promise.all([
    searchDuckDuckGo(q, lang),
    searchBing(q, lang),
    searchNews(q, lang),
    searchSearXNG(q, lang),
    searchWikipedia(q, lang),
    lang !== 'en' ? searchWikipedia(q, 'en') : Promise.resolve([]),
    looksTechnical(q) ? searchGitHub(q) : Promise.resolve([]),
    liveCurrency(q, lang).catch(() => null)
  ]);

  // interleave the web engines so one failing engine does not dominate
  const web = [];
  for (let i = 0; i < 8; i++) [ddg[i], bing[i], searx[i]].forEach(x => x && web.push(x));
  const newsFirst = NEWSY.test(q);
  const live = [fx].filter(Boolean);
  const ordered = newsFirst
    ? [...news.slice(0, 4), ...web.slice(0, 6), ...wiki.slice(0, 1), ...gh, ...web.slice(6), ...wikiEn.slice(0, 1)]
    : [...web.slice(0, 6), ...news.slice(0, 3), ...wiki.slice(0, 2), ...gh, ...web.slice(6), ...wikiEn.slice(0, 1)];
  const max = deep ? 14 : 10;
  let results = [...live, ...dedupeResults(ordered).slice(0, max - live.length)];

  if (!results.length) {
    res.status(200).json({ results: [] });
    return;
  }

  if (deepRead !== false) {
    const readable = results.filter(r => ['DuckDuckGo', 'Bing', 'SearXNG', 'Wikipedia', 'News'].includes(r.source) && r.source !== 'News');
    const candidates = readable.slice(0, deep ? 7 : 4);
    await Promise.all(candidates.map(async r => { const text = await fetchPageFullText(r.url, deep ? 9000 : 7000, deep ? 6000 : 4000); if (text) r.fullText = text; }));
  }
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ results });
}
