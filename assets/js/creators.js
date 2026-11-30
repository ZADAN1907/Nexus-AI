/* Nexus AI — file & image creators
 * -----------------------------------------------------------------------
 * Everything here runs in the browser: no API key, no server cost.
 *   • PowerPoint (.pptx) ........ PptxGenJS (CDN, loaded on demand)
 *   • Word (.docx) .............. docx (CDN, loaded on demand)
 *   • PDF (.pdf) ................ pdfmake (CDN), html2pdf fallback for scripts
 *                                 Roboto can't render (CJK, Arabic, Hindi…)
 *   • Excel (.xlsx) ............. ExcelJS (CDN), SheetJS fallback
 *   • Images .................... Pollinations.ai (free, no key) with /api/image
 *                                 server proxy as a fallback
 * The assistant describes a file as JSON inside a ```nexus-doc block and an
 * image inside a ```nexus-image block; this module turns those into files.
 */
(function () {
    'use strict';

    // ------------------------------------------------------------------ libs
    const LIBS = {
        pptx: { url: 'https://cdn.jsdelivr.net/npm/pptxgenjs@4.0.1/dist/pptxgen.bundle.js', test: () => window.PptxGenJS },
        docx: { url: 'https://cdn.jsdelivr.net/npm/docx@9.8.1/dist/index.iife.min.js', test: () => window.docx && window.docx.Document },
        pdfmake: { url: 'https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.2.12/pdfmake.min.js', test: () => window.pdfMake },
        pdfmakeFonts: { url: 'https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.2.12/vfs_fonts.min.js', test: () => window.pdfMake && window.pdfMake.vfs && Object.keys(window.pdfMake.vfs).length },
        html2pdf: { url: 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js', test: () => window.html2pdf },
        exceljs: { url: 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js', test: () => window.ExcelJS },
        xlsx: { url: 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js', test: () => window.XLSX }
    };
    const loading = {};
    function loadLib(name) {
        const lib = LIBS[name];
        if (lib.test()) return Promise.resolve();
        if (loading[name]) return loading[name];
        loading[name] = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = lib.url;
            s.async = true;
            s.onload = () => (lib.test() ? resolve() : reject(new Error(name + ' failed to initialise')));
            s.onerror = () => { delete loading[name]; reject(new Error('Could not load ' + name)); };
            document.head.appendChild(s);
        });
        return loading[name];
    }

    // ---------------------------------------------------------------- themes
    // pptx colours are hex without '#'. doc* colours are used on white paper.
    const THEMES = {
        midnight: { dark: true, bg: '0B1120', surface: '16213A', primary: '38BDF8', accent: 'A78BFA', text: 'F1F5F9', muted: '94A3B8', docPrimary: '0369A1', docAccent: '7C3AED', tint: 'EFF6FF' },
        ocean:    { dark: false, bg: 'FFFFFF', surface: 'EEF5FC', primary: '0B5FA5', accent: '0EA5A4', text: '0F172A', muted: '64748B', docPrimary: '0B5FA5', docAccent: '0EA5A4', tint: 'EEF5FC' },
        sunset:   { dark: true, bg: '1C1017', surface: '2B1821', primary: 'FB923C', accent: 'F43F5E', text: 'FFF7ED', muted: 'D4B5A8', docPrimary: 'C2410C', docAccent: 'BE123C', tint: 'FFF4EC' },
        forest:   { dark: false, bg: 'FFFFFF', surface: 'EEF8F1', primary: '166534', accent: 'CA8A04', text: '0F1F17', muted: '52645A', docPrimary: '166534', docAccent: 'A16207', tint: 'EEF8F1' },
        royal:    { dark: true, bg: '140F2E', surface: '221B4D', primary: 'A78BFA', accent: 'FBBF24', text: 'F5F3FF', muted: 'A9A3CF', docPrimary: '5B21B6', docAccent: 'B45309', tint: 'F3F0FF' },
        minimal:  { dark: false, bg: 'FFFFFF', surface: 'F4F4F5', primary: '18181B', accent: '2563EB', text: '18181B', muted: '71717A', docPrimary: '18181B', docAccent: '2563EB', tint: 'F4F4F5' },
        coral:    { dark: false, bg: 'FFFBF7', surface: 'FDEEE4', primary: 'E0533A', accent: '2B6CB0', text: '1F2933', muted: '6B7280', docPrimary: 'C2412B', docAccent: '2B6CB0', tint: 'FDF1EA' },
        slate:    { dark: true, bg: '111315', surface: '1E2226', primary: 'F3F4F6', accent: '22D3EE', text: 'F9FAFB', muted: '9CA3AF', docPrimary: '1F2937', docAccent: '0891B2', tint: 'F1F5F9' }
    };
    const EXTRA_CHART = ['F59E0B', '10B981', 'EF4444', '6366F1', 'EC4899', '14B8A6', '84CC16'];
    function pickTheme(spec) {
        const key = String(spec.theme || '').toLowerCase();
        if (THEMES[key]) return { key, ...THEMES[key] };
        const keys = Object.keys(THEMES);
        let h = 0; for (const c of String(spec.title || 'x')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
        const k = keys[h % keys.length];
        return { key: k, ...THEMES[k] };
    }

    // --------------------------------------------------------------- helpers
    const FONT = 'Calibri';
    const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
    const arr = v => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);
    const str = v => (v == null ? '' : typeof v === 'string' ? v : typeof v === 'number' ? String(v) : (v.text || v.title || v.name || JSON.stringify(v)));
    const NUMERIC = /^\s*[-+−]?\s*(?:[$€£₺¥%]\s*)?[\d.,]+\s*(?:%|‰|[kKmMbB]n?|bin|milyon|milyar|TL|TRY|USD|EUR|MW|GW|kWh|MWh|GWh|m²|m2|km|kg|ton|adet|yıl|ay|gün|x)?\s*$/;
    const isNumeric = v => NUMERIC.test(String(v == null ? '' : v)) && /\d/.test(String(v));
    const srcHost = u => { try { const h = new URL(u).hostname.replace(/^www\./, ''); return /news\.google\.|bing\.com|duckduckgo/.test(h) ? '' : h; } catch (e) { return ''; } };
    function sourcesOf(spec) {
        return arr(spec.sources || spec.references || spec.kaynaklar).map(x => typeof x === 'string' ? { title: x.replace(/^https?:\/\//, '').slice(0, 120), url: /^https?:\/\//.test(x) ? x : '' } : { title: str(x.title || x.name || x.url || ''), url: str(x.url || x.link || '') })
            .filter(x => x.title || x.url).slice(0, 12);
    }
    const stripMd = s => str(s).replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/(^|[^*])\*(?!\s)([^*]+?)\*(?!\*)/g, '$1$2').replace(/`([^`]+)`/g, '$1').trim();
    const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/gu;
    function slugFile(title, ext) {
        const base = String(title || 'nexus-ai').replace(EMOJI_RE, '').replace(/[\\/:*?"<>|#%{}~&]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'nexus-ai';
        return base + '.' + ext;
    }
    function lighten(hex, amt) { // amt 0..1 toward white
        const n = parseInt(hex, 16); let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
        r = Math.round(r + (255 - r) * amt); g = Math.round(g + (255 - g) * amt); b = Math.round(b + (255 - b) * amt);
        return ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1).toUpperCase();
    }
    // **bold** / *italic* → runs
    function mdRuns(text) {
        const s = str(text);
        const out = [];
        const re = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|`[^`]+`)/g;
        let last = 0, m;
        while ((m = re.exec(s))) {
            if (m.index > last) out.push({ text: s.slice(last, m.index) });
            const tok = m[0];
            if (tok.startsWith('**') || tok.startsWith('__')) out.push({ text: tok.slice(2, -2), bold: true });
            else if (tok.startsWith('`')) out.push({ text: tok.slice(1, -1), code: true });
            else out.push({ text: tok.slice(1, -1), italic: true });
            last = m.index + tok.length;
        }
        if (last < s.length) out.push({ text: s.slice(last) });
        return out.length ? out : [{ text: '' }];
    }

    // -------------------------------------------------------- JSON parsing
    function tryParse(s) { try { return JSON.parse(s); } catch (e) { return undefined; } }
    function closeTruncated(s) {
        const stack = []; let inStr = false, esc = false;
        for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
            if (c === '"') inStr = true; else if (c === '{' || c === '[') stack.push(c); else if (c === '}' || c === ']') stack.pop();
        }
        let out = s;
        if (inStr) out += '"';
        out = out.replace(/[,:\s]+$/, '').replace(/,\s*"[^"]*"\s*$/, '');
        while (stack.length) out += stack.pop() === '{' ? '}' : ']';
        return out;
    }
    function parseLenient(raw) {
        let s = String(raw || '').trim().replace(/^```[\w-]*\s*/, '').replace(/```\s*$/, '').trim();
        const first = s.search(/[{[]/);
        if (first > 0) s = s.slice(first);
        let v = tryParse(s); if (v !== undefined) return v;
        let t = s.replace(/[“”]/g, '"').replace(/,\s*([}\]])/g, '$1').replace(/^\s*\/\/.*$/gm, '');
        v = tryParse(t); if (v !== undefined) return v;
        const lastBrace = t.lastIndexOf('}');
        if (lastBrace > 0) { v = tryParse(t.slice(0, lastBrace + 1)); if (v !== undefined) return v; }
        v = tryParse(closeTruncated(t).replace(/,\s*([}\]])/g, '$1'));
        if (v !== undefined) return v;
        // structural slips in long answers: a missing "}" before ",{" or a missing "]" / "}" before the other closer
        v = tryParse(structFix(t).replace(/,\s*([}\]])/g, '$1'));
        if (v !== undefined) return v;
        v = tryParse(structFix(closeTruncated(t)).replace(/,\s*([}\]])/g, '$1'));
        if (v !== undefined) return v;
        throw new Error('Invalid JSON');
    }
    function structFix(src) {
        let out = '', inStr = false, esc = false, expectKey = false;
        const stack = [];
        for (let i = 0; i < src.length; i++) {
            const ch = src[i];
            if (inStr) { out += ch; if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
            if (ch === '"') { inStr = true; expectKey = false; out += ch; continue; }
            if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') { out += ch; continue; }
            const top = stack[stack.length - 1];
            if (ch === '{' || ch === '[') {
                if (top === '{' && expectKey && ch === '{' && stack.length > 1) { out = out.replace(/,\s*$/, '') + '},'; stack.pop(); }
                stack.push(ch); expectKey = ch === '{'; out += ch; continue;
            }
            if (ch === '}' || ch === ']') {
                const want = ch === '}' ? '{' : '[';
                if (!stack.includes(want)) continue;            // stray closer
                while (stack[stack.length - 1] !== want) out += stack.pop() === '{' ? '}' : ']';
                stack.pop(); out += ch; expectKey = false; continue;
            }
            if (ch === ',') { out += ch; expectKey = top === '{'; continue; }
            if (ch === ':') { expectKey = false; out += ch; continue; }
            out += ch;
        }
        while (stack.length) out += stack.pop() === '{' ? '}' : ']';
        return out;
    }

    function normalizeSpec(spec) {
        if (!spec || typeof spec !== 'object') throw new Error('Empty spec');
        if (Array.isArray(spec)) spec = { slides: spec };
        // a whole document wrapped in another key (e.g. {"slides":[{ "type":"docx", "sections":[…] }]}) → unwrap it
        for (const k of ['slides', 'document', 'doc', 'spec', 'data', 'content', 'file', 'report']) {
            const v = spec[k];
            // {"slides":[{doc header + sections}, {section}, {section}…]} → put the stray sections back
            if (Array.isArray(v) && v.length > 1 && v[0] && Array.isArray(v[0].sections) && v.slice(1).some(x => x && typeof x === 'object' && (x.heading || x.paragraphs))) { v[0].sections = v[0].sections.concat(v.slice(1).filter(x => x.heading || x.paragraphs)); spec = v[0]; break; }
            const o = Array.isArray(v) && v.length === 1 ? v[0] : v;
            if (o && typeof o === 'object' && !Array.isArray(o) && o !== spec && (Array.isArray(o.sections) || Array.isArray(o.sheets) || Array.isArray(o.slides))) { spec = o; break; }
        }
        let type = String(spec.type || spec.format || '').toLowerCase().replace(/^\./, '');
        const map = { powerpoint: 'pptx', ppt: 'pptx', presentation: 'pptx', slides: 'pptx', word: 'docx', doc: 'docx', document: 'docx', excel: 'xlsx', xls: 'xlsx', spreadsheet: 'xlsx', sheet: 'xlsx', csv: 'xlsx' };
        type = map[type] || type;
        if (!['pptx', 'docx', 'pdf', 'xlsx'].includes(type)) type = spec.slides ? 'pptx' : spec.sheets ? 'xlsx' : 'docx';
        spec.type = type;
        spec.title = stripMd(spec.title || (spec.slides && spec.slides[0] && spec.slides[0].title) || 'Nexus AI');
        if (type === 'pptx') {
            spec.slides = arr(spec.slides).filter(s => s && typeof s === 'object');
            if (!spec.slides.length) spec.slides = [{ layout: 'title', title: spec.title, subtitle: spec.subtitle }];
        } else if (type === 'xlsx') {
            if (!spec.sheets && (spec.rows || spec.columns)) spec.sheets = [{ name: spec.title, columns: spec.columns, rows: spec.rows, totals: spec.totals }];
            spec.sheets = arr(spec.sheets).filter(s => s && typeof s === 'object');
            if (!spec.title || spec.title === 'Nexus AI') { const f = spec.sheets[0] || {}; spec.title = stripMd(f.title || f.name || 'Nexus AI'); }
        } else {
            if (!spec.sections && spec.content) spec.sections = arr(spec.content);
            spec.sections = arr(spec.sections).map(s => (typeof s === 'string' ? { paragraphs: [s] } : s)).filter(Boolean);
        }
        return spec;
    }

    // ------------------------------------------------------------- images
    const IMAGES_ENABLED = false;
    const POLL = 'https://image.pollinations.ai/prompt/';
    function imageParams(w, h, seed, model) {
        return `width=${w}&height=${h}&seed=${seed}&model=${encodeURIComponent(model || 'flux')}&nologo=true&private=true&safe=true&referrer=nexus-ai`;
    }
    function imageUrl(prompt, w, h, seed, model) {
        return POLL + encodeURIComponent(String(prompt).slice(0, 900)) + '?' + imageParams(w, h, seed, model);
    }
    function proxyImageUrl(prompt, w, h, seed, model) {
        return `/api/image?prompt=${encodeURIComponent(String(prompt).slice(0, 900))}&w=${w}&h=${h}&seed=${seed}&model=${encodeURIComponent(model || 'flux')}`;
    }
    function randSeed() { return Math.floor(Math.random() * 2147483000); }
    function blobToDataUrl(blob) {
        return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
    }
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    async function fetchBlob(url, ms) {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
        try {
            const r = await fetch(url, { signal: ctl.signal });
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const b = await r.blob();
            if (!/^image\//.test(b.type) || b.size < 1000) throw new Error('not an image');
            return b;
        } finally { clearTimeout(t); }
    }

    // ---- free image generation with rate-limit handling -----------------
    // The anonymous Pollinations tier allows ~1 image / 45 s per IP. We use two
    // "lanes": the user's own IP (direct request) and the Vercel proxy (server IP).
    // Requests are serialised; each lane remembers when it may be used again.
    // Finished images are cached in the Cache API so reloading a chat is free.
    const lane = { direct: 0, proxy: 0 };
    const laneOff = { direct: false, proxy: false }; const laneFails = { direct: 0, proxy: 0 };
    let proxyUnlimited = false;
    let imageQueue = Promise.resolve();
    const CACHE_NAME = 'nexus-images-v1';
    const cacheKey = (prompt, w, h, seed) => 'https://nexus-cache.local/img?' + new URLSearchParams({ p: String(prompt).slice(0, 900), w, h, s: seed });
    async function cacheGet(key) { try { const c = await caches.open(CACHE_NAME); const r = await c.match(key); return r ? await r.blob() : null; } catch (e) { return null; } }
    async function cachePut(key, blob) { try { const c = await caches.open(CACHE_NAME); await c.put(key, new Response(blob, { headers: { 'Content-Type': blob.type } })); } catch (e) {} }
    async function attempt(url) {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 75000);
        try {
            const r = await fetch(url, { signal: ctl.signal });
            if (r.status === 402 || r.status === 429) {
                let wait = parseFloat(r.headers.get('retry-after'));
                try { const j = await r.json(); const m = /retry after (\d+)\s*s/i.exec((j && j.error && (j.error.message || j.error)) || ''); if (m) wait = Math.max(wait || 0, +m[1]); } catch (e) {}
                return { retryAfter: Math.max(2, isFinite(wait) ? wait : 20) };
            }
            if (!r.ok) return { fatal: r.status === 404 || r.status === 400, error: 'HTTP ' + r.status };
            if (r.headers.get('x-nexus-unlimited') === '1') proxyUnlimited = true;
            const b = await r.blob();
            if (!/^image\//.test(b.type) || b.size < 1500) return { error: 'not an image' };
            return { blob: b };
        } catch (e) { return { fatal: e.name !== 'AbortError', error: e.message }; }
        finally { clearTimeout(t); }
    }
    async function generate(prompt, w, h, seed, onWait) {
        const key = cacheKey(prompt, w, h, seed);
        const cached = await cacheGet(key);
        if (cached) return cached;
        // Give lanes another chance on a new request if earlier errors switched them all off.
        if (laneOff.direct && laneOff.proxy) { laneOff.direct = laneOff.proxy = false; laneFails.direct = laneFails.proxy = 0; }
        const deadline = Date.now() + 180000;
        let lastErr = 'image generation failed';
        while (Date.now() < deadline) {
            const lanes = ['direct', 'proxy'].filter(l => !laneOff[l]);
            if (!lanes.length) break;
            lanes.sort((a, b) => lane[a] - lane[b]);
            const l = proxyUnlimited && lanes.includes('proxy') ? 'proxy' : lanes[0];
            const wait = lane[l] - Date.now();
            if (wait > 0) {
                for (let left = Math.ceil(wait / 1000); left > 0; left--) { onWait && onWait(left); await sleep(1000); }
            }
            const res = await attempt(l === 'direct' ? imageUrl(prompt, w, h, seed) : proxyImageUrl(prompt, w, h, seed));
            if (res.blob) {
                laneFails[l] = 0;
                if (l === 'direct') lane.direct = Date.now() + 46000;
                cachePut(key, res.blob);
                return res.blob;
            }
            if (res.retryAfter) { lane[l] = Date.now() + res.retryAfter * 1000; continue; }
            lastErr = res.error;
            laneFails[l] = (laneFails[l] || 0) + 1;
            // Temporary upstream errors (5xx, busy) are retried with backoff; a lane is only dropped after repeated failures.
            if (res.fatal || laneFails[l] >= 4) laneOff[l] = true;
            else lane[l] = Date.now() + 4000 * laneFails[l];
        }
        throw new Error(lastErr);
    }
    // Public: get an image blob (queued so lanes are shared fairly).
    function generateImage(prompt, w, h, seed, onWait) {
        if (!IMAGES_ENABLED) return Promise.reject(new Error('image generation is disabled'));
        const job = imageQueue.then(() => generate(prompt, w, h, seed, onWait));
        imageQueue = job.catch(() => {});
        return job;
    }
    // Fetch an image as a data URL (for embedding in files).
    const sniffMime = u8 => (u8[0] === 0x89 && u8[1] === 0x50 ? 'image/png' : u8[0] === 0xFF && u8[1] === 0xD8 ? 'image/jpeg' : u8[0] === 0x52 && u8[1] === 0x49 ? 'image/webp' : 'image/png');
    const aiImagesOn = () => !!(window.NexusAIImage && window.NexusAIImage.enabled());
    async function fetchImageDataUrl(prompt, w, h, seed, onWait) {
        if (aiImagesOn()) {
            const buf = await window.NexusAIImage.generate(prompt, w, h, seed, t => { const m = /(\d+)\s*sn/.exec(String(t || '')); if (m && onWait) onWait(+m[1]); });
            const u8 = new Uint8Array(buf);
            let blob = new Blob([u8], { type: sniffMime(u8) });
            if (blob.type === 'image/webp') {   // Word/PowerPoint want PNG or JPEG
                const bmp = await createImageBitmap(blob); const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height;
                cv.getContext('2d').drawImage(bmp, 0, 0); blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.92));
            }
            return blobToDataUrl(blob);
        }
        return blobToDataUrl(await generateImage(prompt, w, h, seed || randSeed(), onWait));
    }
    function imageSize(dataUrl) {
        return new Promise(res => { const im = new Image(); im.onload = () => res({ w: im.naturalWidth || 1024, h: im.naturalHeight || 768 }); im.onerror = () => res({ w: 1024, h: 768 }); im.src = dataUrl; });
    }
    function dataUrlToBytes(dataUrl) {
        const b64 = dataUrl.split(',')[1] || '';
        const bin = atob(b64); const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }
    // Collect image prompts from a spec, fetch them sequentially (the free tier is rate-limited).
    async function resolveImages(jobs, onProgress, max = 4) {
        const result = new Map();
        if (!IMAGES_ENABLED && !aiImagesOn()) return result;
        // phones use the free cloud (one picture per ~45 s), so they only get the cover picture
        const cap = window.NexusAIImage && window.NexusAIImage.light && window.NexusAIImage.light() ? 1 : max;
        const list = jobs.slice(0, cap);
        for (let i = 0; i < list.length; i++) {
            const j = list[i];
            onProgress && onProgress('images', i + 1, list.length);
            try { result.set(j.key, await fetchImageDataUrl(j.prompt, j.w, j.h, j.seed || (1000 + i), wait => onProgress && onProgress('wait', i + 1, list.length, wait))); } catch (e) { /* skip image */ }
        }
        return result;
    }

    // ================================================================ PPTX
    async function buildPptx(spec, onProgress) {
        await loadLib('pptx');
        const T = pickTheme(spec);
        const pptx = new window.PptxGenJS();
        pptx.layout = 'LAYOUT_WIDE'; // 13.333 x 7.5 in
        pptx.title = spec.title; pptx.author = spec.author || 'Nexus AI'; pptx.company = 'Nexus AI';
        if (window.NexusI18n && window.NexusI18n.LANG.rtl) pptx.rtlMode = true;
        const W = 13.333, H = 7.5, M = 0.6;
        const S = pptx.ShapeType;
        const chartColors = [T.primary, T.accent, ...EXTRA_CHART];

        pptx.defineSlideMaster({
            title: 'NEXUS', background: { color: T.bg },
            objects: [
                { rect: { x: 0, y: 0, w: W, h: 0.07, fill: { color: T.primary } } },
                { text: { text: stripMd(spec.title).slice(0, 90), options: { x: M, y: H - 0.48, w: 9, h: 0.3, fontFace: FONT, fontSize: 10, color: T.muted } } }
            ],
            slideNumber: { x: W - 1.1, y: H - 0.48, w: 0.6, h: 0.3, fontFace: FONT, fontSize: 10, color: T.muted, align: 'right' }
        });

        // images to fetch
        const jobs = [];
        spec.slides.forEach((s, i) => {
            const p = s.image || s.imagePrompt || s.image_prompt;
            if (p && typeof p === 'string') {
                const full = (s.layout || '').toLowerCase() === 'image';
                jobs.push({ key: i, prompt: p + ', high quality, professional, no text', w: full ? 1344 : 896, h: full ? 768 : 1024, seed: s.seed });
            }
        });
        const imgs = jobs.length ? await resolveImages(jobs, onProgress) : new Map();
        onProgress && onProgress('build');

        const title = (slide, text, opts = {}) => {
            const t = stripMd(text);
            slide.addShape(S.rect, { x: M, y: 0.55, w: 0.6, h: 0.07, fill: { color: T.accent } });
            slide.addText(t, { x: M, y: 0.68, w: opts.w || W - 2 * M, h: 0.95, fontFace: FONT, fontSize: t.length > 70 ? 22 : t.length > 45 ? 26 : 30, bold: true, color: T.text, valign: 'top', margin: 0, fit: 'shrink' });
        };
        // pptxgenjs writes paragraph properties for every run, so a second run in a paragraph cancels a real bullet.
        // The marker is therefore a coloured character of its own: every item looks the same, labels stay bold.
        const bulletRuns = (items, size, color) => {
            const runs = [];
            const list = arr(items);
            list.forEach((b, k) => {
                const s = stripMd(b);
                const m = s.match(/^([^:]{2,42}):\s+(.+)$/);
                const last = k === list.length - 1;
                const base = { color, fontSize: size, fontFace: FONT, paraSpaceAfter: Math.round(size * 0.6) };
                runs.push({ text: '\u25A0  ', options: { ...base, color: k % 2 ? T.accent : T.primary, fontSize: Math.round(size * 0.7) } });
                if (m) {
                    runs.push({ text: m[1] + ': ', options: { ...base, bold: true, color: T.dark ? T.text : T.primary } });
                    runs.push({ text: m[2], options: { ...base, breakLine: !last } });
                } else runs.push({ text: s, options: { ...base, breakLine: !last } });
            });
            return runs;
        };
        const sizeFor = (items) => { const n = arr(items).reduce((a, b) => a + stripMd(b).length, 0); return n > 620 ? 13 : n > 470 ? 15 : n > 330 ? 17 : n > 200 ? 19 : 21; };
        const addImg = (slide, key, box) => {
            const d = imgs.get(key); if (!d) return false;
            slide.addImage({ data: d.replace(/^data:/, ''), x: box.x, y: box.y, w: box.w, h: box.h, sizing: { type: 'cover', w: box.w, h: box.h } });
            return true;
        };
        const card = (slide, x, y, w, h) => slide.addShape(S.roundRect, { x, y, w, h, rectRadius: 0.12, fill: { color: T.surface }, line: { color: T.dark ? lighten(T.surface, 0.08) : lighten(T.primary, 0.85), width: 0.75 } });
        const splitLabel = b => { const t = stripMd(b); const m = t.match(/^([^:]{2,48}):\s+(.+)$/) || t.match(/^(.{2,48}?)\s+[–—-]\s+(.+)$/); return m ? { label: m[1], text: m[2] } : { label: '', text: t }; };
        // 2–6 short points → a grid of numbered cards
        const cardGrid = (slide, items, box) => {
            const list = arr(items).map(splitLabel);
            const n = list.length, cols = n <= 3 ? n : n === 4 ? 2 : 3, rows = Math.ceil(n / cols), gap = 0.3;
            const cw = (box.w - gap * (cols - 1)) / cols, rh = (box.h - gap * (rows - 1)) / rows;
            list.forEach((it, k) => {
                const x = box.x + (k % cols) * (cw + gap), y = box.y + Math.floor(k / cols) * (rh + gap);
                card(slide, x, y, cw, rh);
                const c = k % 2 ? T.accent : T.primary;
                slide.addShape(S.rect, { x, y: y + 0.25, w: 0.08, h: Math.min(0.9, rh - 0.5), fill: { color: c }, line: { type: 'none' } });
                slide.addText(String(k + 1).padStart(2, '0'), { x: x + 0.3, y: y + 0.18, w: 1.2, h: 0.5, fontFace: FONT, fontSize: 16, bold: true, color: c, margin: 0 });
                const longest = Math.max(it.label.length * 1.4, it.text.length);
                const fsz = rows > 1 ? (longest > 130 ? 13 : longest > 80 ? 14 : 16) : (longest > 170 ? 14 : longest > 100 ? 16 : 18);
                if (it.label) {
                    slide.addText(it.label, { x: x + 0.3, y: y + 0.68, w: cw - 0.55, h: 0.75, fontFace: FONT, fontSize: fsz + 3, bold: true, color: T.text, margin: 0, valign: 'top', fit: 'shrink' });
                    slide.addText(it.text, { x: x + 0.3, y: y + 1.4, w: cw - 0.55, h: rh - 1.55, fontFace: FONT, fontSize: fsz, color: T.muted, margin: 0, valign: 'top', fit: 'shrink', paraSpaceAfter: 4 });
                } else {
                    slide.addText(it.text, { x: x + 0.3, y: y + 0.72, w: cw - 0.55, h: rh - 0.9, fontFace: FONT, fontSize: fsz + 1, color: T.text, margin: 0, valign: 'top', fit: 'shrink' });
                }
            });
        };
        const useCards = items => { const a = arr(items).map(stripMd); return a.length >= 2 && a.length <= 6 && a.every(x => x.length <= 190) && a.reduce((t, x) => t + x.length, 0) <= 720; };
        const numericCol = (rows, c) => { const v = rows.map(r => r[c]).filter(x => x != null && String(x).trim() !== ''); return v.length && v.filter(isNumeric).length >= v.length * 0.7; };

        const srcs = sourcesOf(spec);
        if (srcs.length && !spec.slides.some(x => /^(sources|references)$/.test(String(x.layout || '')))) {
            const lastIdx = spec.slides.length - 1, last = spec.slides[lastIdx];
            const at = last && /^(closing|end|thanks)$/.test(String(last.layout || '').toLowerCase()) ? lastIdx : spec.slides.length;
            spec.slides.splice(at, 0, { layout: 'sources', title: spec.sourcesTitle || (window.NexusI18n && window.NexusI18n.LANG.base === 'tr' ? 'Kaynaklar' : 'Sources') });
        }
        spec.slides.forEach((s, i) => {
            const layout = String(s.layout || s.type || (i === 0 ? 'title' : 'bullets')).toLowerCase().replace(/[_\s]/g, '-');
            const isCover = ['title', 'cover', 'closing', 'end', 'thanks', 'section'].includes(layout);
            const slide = isCover ? pptx.addSlide() : pptx.addSlide({ masterName: 'NEXUS' });
            if (s.notes) slide.addNotes(stripMd(s.notes));

            if (layout === 'title' || layout === 'cover' || layout === 'closing' || layout === 'end' || layout === 'thanks') {
                slide.background = { color: T.dark ? T.bg : T.primary };
                const fg = T.dark ? T.text : 'FFFFFF';
                const sub = T.dark ? T.muted : lighten(T.primary, 0.75);
                const hasImg = imgs.has(i);
                const tw = hasImg ? W * 0.52 - M - 0.5 : 10.5;
                if (hasImg) {
                    addImg(slide, i, { x: W * 0.52, y: 0, w: W * 0.48, h: H });
                    slide.addShape(S.rect, { x: W * 0.52, y: 0, w: 0.08, h: H, fill: { color: T.accent } });
                } else {
                    slide.addShape(S.ellipse, { x: W - 4.6, y: -1.6, w: 6.2, h: 6.2, fill: { color: T.dark ? T.primary : 'FFFFFF', transparency: T.dark ? 86 : 88 }, line: { type: 'none' } });
                    slide.addShape(S.ellipse, { x: W - 2.6, y: 3.9, w: 4.2, h: 4.2, fill: { color: T.accent, transparency: 80 }, line: { type: 'none' } });
                }
                slide.addShape(S.rect, { x: M + 0.1, y: 2.35, w: 1.0, h: 0.09, fill: { color: T.accent } });
                const t = stripMd(s.title || spec.title);
                slide.addText(t, { x: M + 0.1, y: 2.55, w: tw, h: 1.9, fontFace: FONT, fontSize: t.length > 60 ? 32 : t.length > 35 ? 38 : 46, bold: true, color: fg, valign: 'top', margin: 0, fit: 'shrink' });
                let st = String(s.subtitle || (layout === 'title' || layout === 'cover' ? spec.subtitle : '') || '');
                let pts = arr(s.bullets || s.points);
                if (!pts.length && /\n\s*[-•*]\s+/.test(st)) { const parts = st.split(/\n/); pts = parts.filter(x => /^\s*[-•*]\s+/.test(x)).map(x => x.replace(/^\s*[-•*]\s+/, '')); st = parts.filter(x => !/^\s*[-•*]\s+/.test(x)).join(' ').replace(/:\s*$/, ''); }
                st = stripMd(st);
                if (st) slide.addText(st, { x: M + 0.1, y: 4.5, w: tw, h: pts.length ? 0.6 : 1.0, fontFace: FONT, fontSize: 18, color: sub, valign: 'top', margin: 0, fit: 'shrink' });
                if (pts.length) {
                    const list = pts.slice(0, 6).map(stripMd), y0 = st ? 5.15 : 4.6, rh = Math.min(0.42, (H - 0.6 - y0) / list.length);
                    list.forEach((p2, k) => {
                        slide.addShape(S.ellipse, { x: M + 0.12, y: y0 + k * rh + rh / 2 - 0.09, w: 0.18, h: 0.18, fill: { color: T.accent }, line: { type: 'none' } });
                        slide.addText(p2, { x: M + 0.45, y: y0 + k * rh, w: tw - 0.4, h: rh, fontFace: FONT, fontSize: 15, color: fg, valign: 'middle', margin: 0, fit: 'shrink' });
                    });
                }
                const meta = [spec.author, (layout === 'title' || layout === 'cover') ? new Date().toLocaleDateString(window.NexusI18n ? window.NexusI18n.LANG.tag : undefined, { year: 'numeric', month: 'long' }) : ''].filter(Boolean).join('  ·  ');
                if (meta && !pts.length) slide.addText(meta, { x: M + 0.1, y: H - 1.0, w: tw, h: 0.4, fontFace: FONT, fontSize: 12, color: sub, margin: 0 });
                return;
            }
            if ((layout === 'section' || layout === 'agenda') && arr(s.bullets || s.items || s.points).length >= 2) {
                slide.background = { color: T.bg };
                const items = arr(s.bullets || s.items || s.points).slice(0, 8).map(stripMd);
                slide.addShape(S.rect, { x: 0, y: 0, w: 4.4, h: H, fill: { color: T.dark ? T.surface : T.primary }, line: { type: 'none' } });
                slide.addShape(S.rect, { x: M, y: 2.6, w: 0.9, h: 0.08, fill: { color: T.accent }, line: { type: 'none' } });
                slide.addText(stripMd(s.title || 'Gündem'), { x: M, y: 2.8, w: 3.4, h: 1.6, fontFace: FONT, fontSize: 36, bold: true, color: T.dark ? T.text : 'FFFFFF', margin: 0, valign: 'top', fit: 'shrink' });
                const rh = Math.min(0.78, (H - 1.4) / items.length);
                const y0 = (H - rh * items.length) / 2;
                items.forEach((it, k) => {
                    const y = y0 + k * rh;
                    slide.addText(String(k + 1).padStart(2, '0'), { x: 5.0, y, w: 0.9, h: rh, fontFace: FONT, fontSize: 22, bold: true, color: k % 2 ? T.accent : T.primary, valign: 'middle', margin: 0 });
                    slide.addText(it, { x: 6.0, y, w: W - 6.0 - M, h: rh, fontFace: FONT, fontSize: items.length > 6 ? 18 : 21, color: T.text, valign: 'middle', margin: 0, fit: 'shrink' });
                    if (k < items.length - 1) slide.addShape(S.line, { x: 5.0, y: y + rh, w: W - 5.0 - M, h: 0, line: { color: T.dark ? lighten(T.bg, 0.15) : 'E5E7EB', width: 0.75 } });
                });
                return;
            }
            if (layout === 'section') {
                slide.background = { color: T.dark ? T.surface : T.primary };
                const fg = T.dark ? T.text : 'FFFFFF';
                const num = String(s.number || '').trim() || String(spec.slides.slice(0, i + 1).filter(x => String(x.layout || '').toLowerCase() === 'section').length).padStart(2, '0');
                slide.addText(num, { x: M + 0.1, y: 1.6, w: 4, h: 1.4, fontFace: FONT, fontSize: 80, bold: true, color: T.accent, margin: 0 });
                slide.addText(stripMd(s.title), { x: M + 0.1, y: 3.1, w: 11, h: 1.3, fontFace: FONT, fontSize: 38, bold: true, color: fg, margin: 0, valign: 'top', fit: 'shrink' });
                if (s.subtitle) slide.addText(stripMd(s.subtitle), { x: M + 0.1, y: 4.45, w: 11, h: 0.9, fontFace: FONT, fontSize: 18, color: T.dark ? T.muted : lighten(T.primary, 0.75), margin: 0, valign: 'top' });
                return;
            }
            if (layout === 'image' || layout === 'full-image' || layout === 'photo') {
                const ok = addImg(slide, i, { x: 0, y: 0, w: W, h: H });
                if (ok) slide.addShape(S.rect, { x: 0, y: H - 2.6, w: W, h: 2.6, fill: { color: '000000', transparency: 35 }, line: { type: 'none' } });
                slide.addText(stripMd(s.title || ''), { x: M, y: H - 2.3, w: W - 2 * M, h: 1.0, fontFace: FONT, fontSize: 32, bold: true, color: ok ? 'FFFFFF' : T.text, margin: 0, valign: 'bottom', fit: 'shrink' });
                if (s.caption || s.subtitle) slide.addText(stripMd(s.caption || s.subtitle), { x: M, y: H - 1.25, w: W - 2 * M, h: 0.6, fontFace: FONT, fontSize: 16, color: ok ? 'E5E7EB' : T.muted, margin: 0, valign: 'top' });
                return;
            }
            if (layout === 'quote') {
                slide.addText('“', { x: M, y: 0.6, w: 2, h: 2, fontFace: 'Georgia', fontSize: 160, color: T.primary, transparency: 30, margin: 0 });
                const q = stripMd(s.quote || s.text || s.title);
                slide.addText(q, { x: 1.4, y: 1.8, w: W - 2.8, h: 3.4, fontFace: 'Georgia', fontSize: q.length > 200 ? 22 : q.length > 120 ? 26 : 32, italic: true, color: T.text, align: 'center', valign: 'middle', fit: 'shrink' });
                if (s.author) slide.addText('— ' + stripMd(s.author), { x: 1.4, y: 5.35, w: W - 2.8, h: 0.5, fontFace: FONT, fontSize: 16, color: T.primary, bold: true, align: 'center' });
                return;
            }

            title(slide, s.title || '');
            const top = 1.85, bottom = H - 0.75, ch = bottom - top;
            if (layout === 'sources' || layout === 'references') {
                const list = srcs.length ? srcs : arr(s.bullets).map(b => ({ title: stripMd(b), url: '' }));
                const fs2 = list.length > 8 ? 12 : 14;
                const runs = [];
                list.forEach((x, k) => {
                    runs.push({ text: `${k + 1}. `, options: { bold: true, color: T.primary, fontSize: fs2, fontFace: FONT } });
                    runs.push({ text: x.title || x.url, options: { color: T.text, fontSize: fs2, fontFace: FONT, ...(x.url ? { hyperlink: { url: x.url } } : {}) } });
                    runs.push({ text: x.url && x.title && srcHost(x.url) ? '  ' + srcHost(x.url) : '', options: { color: T.muted, fontSize: fs2 - 2, fontFace: FONT, breakLine: k < list.length - 1, paraSpaceAfter: 6 } });
                });
                slide.addText(runs, { x: M, y: top, w: W - 2 * M, h: ch, valign: 'top', margin: 0, fit: 'shrink' });
                return;
            }

            if (layout === 'two-column' || layout === 'two-columns' || layout === 'comparison' || layout === 'columns') {
                const cols = [s.left || {}, s.right || {}];
                if (!s.left && Array.isArray(s.columns)) { cols[0] = s.columns[0] || {}; cols[1] = s.columns[1] || {}; }
                const cw = (W - 2 * M - 0.4) / 2;
                cols.forEach((c, k) => {
                    const x = M + k * (cw + 0.4);
                    card(slide, x, top, cw, ch);
                    slide.addShape(S.rect, { x: x, y: top, w: cw, h: 0.08, fill: { color: k ? T.accent : T.primary } });
                    slide.addText(stripMd(c.heading || c.title || ''), { x: x + 0.3, y: top + 0.25, w: cw - 0.6, h: 0.6, fontFace: FONT, fontSize: 20, bold: true, color: k ? T.accent : T.primary, margin: 0 });
                    const items = c.bullets || c.points || c.items || (c.text ? [c.text] : []);
                    const short = arr(items).reduce((a, b2) => a + stripMd(b2).length, 0) < 220;
                    slide.addText(bulletRuns(items, short ? 20 : Math.min(19, sizeFor(items)), T.text), { x: x + 0.3, y: top + 0.95, w: cw - 0.6, h: ch - 1.15, valign: 'top', margin: 0, fit: 'shrink' });
                });
                return;
            }
            if (layout === 'stats' || layout === 'metrics' || layout === 'numbers' || layout === 'kpi') {
                const st = arr(s.stats || s.metrics || s.items).slice(0, 6);
                const twoRows = st.length > 4;
                const perRow = twoRows ? Math.ceil(st.length / 2) : Math.max(1, st.length);
                const gap = 0.35, cw = (W - 2 * M - gap * (perRow - 1)) / perRow;
                const ch2 = twoRows ? (ch - gap) / 2 : (s.text || s.bullets ? 2.9 : 3.6);
                st.forEach((x, k) => {
                    const row = twoRows ? Math.floor(k / perRow) : 0, col = twoRows ? k % perRow : k;
                    const rowN = twoRows ? (row ? st.length - perRow : perRow) : st.length;
                    const off = (W - 2 * M - (rowN * cw + gap * (rowN - 1))) / 2;
                    const cx = M + off + col * (cw + gap), cy = top + 0.1 + row * (ch2 + gap);
                    card(slide, cx, cy, cw, ch2);
                    const val = stripMd(x.value != null ? x.value : x.number);
                    const vh = twoRows ? 0.95 : 1.3;
                    slide.addText(val, { x: cx + 0.2, y: cy + (twoRows ? 0.2 : 0.3), w: cw - 0.4, h: vh, fontFace: FONT, fontSize: twoRows ? (val.length > 7 ? 28 : 38) : (val.length > 7 ? 34 : 50), bold: true, color: k % 2 ? T.accent : T.primary, align: 'center', margin: 0, fit: 'shrink' });
                    slide.addText(stripMd(x.label || x.title || ''), { x: cx + 0.2, y: cy + (twoRows ? 1.15 : 1.65), w: cw - 0.4, h: 0.5, fontFace: FONT, fontSize: 15, bold: true, color: T.text, align: 'center', margin: 0, valign: 'top', fit: 'shrink' });
                    if (x.description || x.text) slide.addText(stripMd(x.description || x.text), { x: cx + 0.2, y: cy + (twoRows ? 1.6 : 2.2), w: cw - 0.4, h: ch2 - (twoRows ? 1.7 : 2.3), fontFace: FONT, fontSize: 12, color: T.muted, align: 'center', margin: 0, valign: 'top', fit: 'shrink' });
                });
                const extra = s.text ? [s.text] : s.bullets;
                if (extra) slide.addText(bulletRuns(extra, 15, T.text), { x: M, y: top + ch2 + 0.45, w: W - 2 * M, h: bottom - (top + ch2 + 0.45), valign: 'top', margin: 0, fit: 'shrink' });
                return;
            }
            if (layout === 'chart' || layout === 'graph') {
                const c = s.chart || {};
                const typeMap = { bar: 'bar', column: 'bar', line: 'line', pie: 'pie', doughnut: 'doughnut', donut: 'doughnut', area: 'area' };
                const ct = typeMap[String(c.type || 'bar').toLowerCase()] || 'bar';
                const labels = arr(c.labels || c.categories).map(stripMd);
                let series = arr(c.series || c.datasets);
                if (!series.length && c.values) series = [{ name: s.title || '', values: c.values }];
                const data = series.map(se => ({ name: stripMd(se.name || se.label || ''), labels, values: arr(se.values || se.data).map(v => Number(String(v).replace(/[^0-9.\-]/g, '')) || 0) }));
                if (!s.bullets && !s.text && (s.takeaway || s.insight)) s.text = s.takeaway || s.insight;
                const hasSide = s.bullets || s.text;
                const cw = hasSide ? 7.9 : W - 2 * M;
                const round = ct === 'pie' || ct === 'doughnut';
                const opts = {
                    x: M, y: top, w: cw, h: ch, chartColors: round ? chartColors : chartColors.slice(0, Math.max(1, data.length)),
                    showLegend: round || data.length > 1, legendPos: 'b', legendColor: T.muted, legendFontFace: FONT, legendFontSize: 12,
                    catAxisLabelColor: T.muted, valAxisLabelColor: T.muted, catAxisLabelFontFace: FONT, valAxisLabelFontFace: FONT,
                    catAxisLabelFontSize: 12, valAxisLabelFontSize: 11, valGridLine: { color: T.dark ? lighten(T.bg, 0.15) : 'E5E7EB', size: 0.5 },
                    catGridLine: { style: 'none' }, catAxisLineShow: false, valAxisLineShow: false,
                    showValue: data.length === 1 && !round && labels.length <= 8, dataLabelColor: T.text, dataLabelFontSize: 11, dataLabelFontFace: FONT,
                    dataLabelPosition: ct === 'bar' ? 'outEnd' : undefined
                };
                if (ct === 'bar') { opts.barDir = c.horizontal ? 'bar' : 'col'; opts.barGapWidthPct = 60; }
                if (ct === 'line' || ct === 'area') { opts.lineSize = 3; opts.lineDataSymbol = 'circle'; opts.lineDataSymbolSize = 8; }
                if (round) { opts.showPercent = true; opts.showValue = false; opts.dataLabelColor = 'FFFFFF'; opts.holeSize = 55; opts.dataBorder = { pt: 1, color: T.bg }; }
                if (data.length && labels.length) slide.addChart(pptx.ChartType[ct], data, opts);
                if (hasSide) {
                    const sx = M + cw + 0.3, sw = W - 2 * M - cw - 0.3;
                    card(slide, sx, top, sw, ch);
                    slide.addShape(S.rect, { x: sx, y: top, w: sw, h: 0.08, fill: { color: T.accent }, line: { type: 'none' } });
                    if (s.bullets) slide.addText(bulletRuns(s.bullets, Math.min(15, sizeFor(s.bullets)), T.text), { x: sx + 0.25, y: top + 0.35, w: sw - 0.5, h: ch - 0.6, valign: 'top', margin: 0, fit: 'shrink' });
                    else slide.addText(stripMd(s.text), { x: sx + 0.25, y: top + 0.35, w: sw - 0.5, h: ch - 0.6, fontFace: FONT, fontSize: stripMd(s.text).length > 160 ? 16 : 20, bold: stripMd(s.text).length <= 160, color: T.text, valign: 'middle', margin: 0, fit: 'shrink' });
                }
                return;
            }
            if (layout === 'table') {
                const tb = s.table || {};
                const headers = arr(tb.headers || tb.columns).map(stripMd);
                const rows = arr(tb.rows).map(r => arr(r).map(stripMd));
                const ncol = Math.max(headers.length, ...rows.map(r => r.length), 1);
                const fs = rows.length > 9 || ncol > 6 ? 12 : rows.length > 6 ? 14 : 16;
                const num = Array.from({ length: ncol }, (_, c) => c > 0 && numericCol(rows, c));
                const body = [];
                if (headers.length) body.push(headers.map((h, c) => ({ text: h, options: { bold: true, color: T.dark ? T.bg : 'FFFFFF', fill: { color: T.primary }, fontSize: fs, align: num[c] ? 'right' : 'left' } })));
                rows.forEach((r, k) => {
                    const row = []; for (let c = 0; c < ncol; c++) row.push({ text: r[c] || '', options: { color: T.text, fill: { color: k % 2 ? T.bg : T.surface }, fontSize: fs, bold: c === 0, align: num[c] ? 'right' : 'left' } });
                    body.push(row);
                });
                const note = stripMd(s.takeaway || s.insight || tb.caption || '');
                const avail = ch - (note ? 0.75 : 0);
                const rowH = Math.max(0.36, Math.min(0.72, avail / Math.max(1, body.length)));
                slide.addTable(body, { x: M, y: top, w: W - 2 * M, fontFace: FONT, border: { type: 'solid', pt: 0.5, color: T.dark ? lighten(T.bg, 0.18) : 'E2E8F0' }, valign: 'middle', margin: [0.06, 0.14, 0.06, 0.14], autoPage: false, rowH });
                if (note) {
                    const ty = Math.min(bottom - 0.55, top + rowH * body.length + 0.2);
                    slide.addShape(S.rect, { x: M, y: ty, w: 0.07, h: 0.45, fill: { color: T.accent }, line: { type: 'none' } });
                    slide.addText(note, { x: M + 0.2, y: ty, w: W - 2 * M - 0.2, h: 0.45, fontFace: FONT, fontSize: 14, italic: !s.takeaway && !s.insight, bold: !!(s.takeaway || s.insight), color: T.dark ? T.text : T.muted, valign: 'middle', margin: 0, fit: 'shrink' });
                }
                return;
            }
            if (layout === 'timeline' || layout === 'process' || layout === 'steps' || layout === 'roadmap') {
                const tl = s.timeline && !Array.isArray(s.timeline) ? s.timeline : null;
                const steps = arr(s.steps || (tl && (tl.steps || tl.items || tl.events)) || (Array.isArray(s.timeline) ? s.timeline : null) || s.items || s.events || s.bullets).slice(0, 6);
                const n = Math.max(1, steps.length), sw = (W - 2 * M) / n, ly = top + 1.0;
                slide.addShape(S.line, { x: M + sw / 2, y: ly, w: (W - 2 * M) - sw, h: 0, line: { color: T.muted, width: 2, dashType: 'dash' } });
                steps.forEach((st, k) => {
                    const o = typeof st === 'string' ? { title: st } : st;
                    const cx = M + k * sw + sw / 2;
                    slide.addShape(S.ellipse, { x: cx - 0.38, y: ly - 0.38, w: 0.76, h: 0.76, fill: { color: k % 2 ? T.accent : T.primary }, line: { color: T.bg, width: 3 } });
                    slide.addText(String(o.label || o.date || o.year || k + 1), { x: cx - 0.6, y: ly - 0.38, w: 1.2, h: 0.76, fontFace: FONT, fontSize: String(o.label || o.date || o.year || '').length > 3 ? 10 : 16, bold: true, color: T.dark ? T.bg : 'FFFFFF', align: 'center', valign: 'middle', margin: 0 });
                    slide.addText(stripMd(o.title || o.name || ''), { x: cx - sw / 2 + 0.1, y: ly + 0.6, w: sw - 0.2, h: 0.7, fontFace: FONT, fontSize: 17, bold: true, color: T.text, align: 'center', valign: 'top', margin: 0, fit: 'shrink' });
                    if (o.text || o.description) slide.addText(stripMd(o.text || o.description), { x: cx - sw / 2 + 0.12, y: ly + 1.3, w: sw - 0.24, h: bottom - ly - 1.4, fontFace: FONT, fontSize: n > 4 ? 12 : 14, color: T.muted, align: 'center', valign: 'top', margin: 0, fit: 'shrink' });
                });
                return;
            }
            // default: bullets (optionally with image on the right)
            const items = s.bullets || s.points || s.items || (s.text ? String(s.text).split(/\n+/) : []);
            const hasImg = imgs.has(i);
            if (hasImg) addImg(slide, i, { x: W * 0.56, y: 0.07, w: W * 0.44, h: H - 0.07 });
            const tw = hasImg ? W * 0.56 - M - 0.4 : W - 2 * M;
            const lead = s.text && s.bullets ? stripMd(s.text) : '';
            const list = s.text && s.bullets ? s.bullets : items;
            const y1 = lead ? top + 0.85 : top;
            if (lead) slide.addText(lead, { x: M, y: top - 0.05, w: tw, h: 0.8, fontFace: FONT, fontSize: 17, color: T.muted, margin: 0, valign: 'top', fit: 'shrink' });
            if (!hasImg && useCards(list)) cardGrid(slide, list, { x: M, y: y1 + 0.05, w: tw, h: bottom - y1 - 0.1 });
            else {
                const sz = Math.min(hasImg ? 20 : 24, sizeFor(list) + 2);
                const few = arr(list).reduce((a, b) => a + stripMd(b).length, 0) < 260;
                slide.addText(bulletRuns(list, sz, T.text), { x: M, y: y1, w: tw, h: bottom - y1, valign: few ? 'middle' : 'top', margin: 0, fit: 'shrink', lineSpacingMultiple: 1.1 });
            }
        });

        const blob = await pptx.write({ outputType: 'blob' });
        return { blob, filename: slugFile(spec.filename || spec.title, 'pptx') };
    }

    // ================================================================ DOCX
    function collectDocImages(spec) {
        const jobs = [];
        if (spec.coverImage || spec.cover_image) jobs.push({ key: 'cover', prompt: spec.coverImage || spec.cover_image, w: 1344, h: 640 });
        spec.sections.forEach((s, i) => { const p = s.image || s.imagePrompt; if (p && typeof p === 'string') jobs.push({ key: i, prompt: p + ', high quality, no text', w: 1216, h: 832 }); });
        return jobs;
    }
    function dateLine(spec) {
        const tag = window.NexusI18n ? window.NexusI18n.LANG.tag : undefined;
        return [spec.author, spec.date || new Date().toLocaleDateString(tag, { year: 'numeric', month: 'long', day: 'numeric' })].filter(Boolean).join('  ·  ');
    }

    // Draws a clean bar / line / pie / doughnut chart on a canvas and returns a PNG data URL (used in Word reports).
    function chartPng(c, T) {
        const W = 1400, H = 720, P = { l: 110, r: 40, t: 40, b: 120 };
        const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        const g = cv.getContext('2d');
        g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
        const font = (sz, b) => `${b ? '600 ' : ''}${sz}px Calibri, Carlito, "Segoe UI", Arial, sans-serif`;
        const colors = [T.docPrimary, T.docAccent, ...EXTRA_CHART].map(h => '#' + h);
        const labels = arr(c.labels || c.categories).map(stripMd);
        let series = arr(c.series || c.datasets);
        if (!series.length && c.values) series = [{ name: '', values: c.values }];
        series = series.map(se => ({ name: stripMd(se.name || se.label || ''), values: arr(se.values || se.data).map(v => Number(String(v).replace(/[^0-9.\-]/g, '')) || 0) }));
        const type = String(c.type || 'bar').toLowerCase();
        const fmt = v => Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : Math.abs(v) >= 1e4 ? (v / 1e3).toFixed(0) + 'k' : (Math.round(v * 100) / 100).toLocaleString();
        if (type === 'pie' || type === 'doughnut' || type === 'donut') {
            const vals = (series[0] || { values: [] }).values, tot = vals.reduce((a, b) => a + Math.max(0, b), 0) || 1;
            const cx = 420, cy = H / 2, r = 290; let a0 = -Math.PI / 2;
            vals.forEach((v, i) => { const a1 = a0 + Math.max(0, v) / tot * Math.PI * 2; g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, r, a0, a1); g.closePath(); g.fillStyle = colors[i % colors.length]; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 4; g.stroke(); a0 = a1; });
            if (type !== 'pie') { g.beginPath(); g.arc(cx, cy, r * 0.55, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill(); }
            labels.forEach((l, i) => { const y = 120 + i * 58; g.fillStyle = colors[i % colors.length]; g.fillRect(820, y - 18, 26, 26); g.fillStyle = '#1f2937'; g.font = font(28); g.fillText(`${l}  —  ${Math.round(Math.max(0, vals[i] || 0) / tot * 100)}%`, 862, y + 3); });
            return cv.toDataURL('image/png');
        }
        const all = series.flatMap(x => x.values); const max = Math.max(0, ...all), min = Math.min(0, ...all);
        const step = (() => { const raw = (max - min) / 5 || 1, p = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / p; return (n > 5 ? 10 : n > 2 ? 5 : n > 1 ? 2 : 1) * p; })();
        const top = Math.ceil(max / step) * step || step, bot = Math.floor(min / step) * step;
        const ph = H - P.t - P.b, pw = W - P.l - P.r, y = v => P.t + ph * (top - v) / (top - bot);
        g.font = font(24); g.textAlign = 'right'; g.textBaseline = 'middle';
        for (let v = bot; v <= top + 1e-9; v += step) { g.strokeStyle = '#e5e7eb'; g.lineWidth = 2; g.beginPath(); g.moveTo(P.l, y(v)); g.lineTo(W - P.r, y(v)); g.stroke(); g.fillStyle = '#6b7280'; g.fillText(fmt(v), P.l - 14, y(v)); }
        const n = Math.max(1, labels.length), slot = pw / n;
        g.textAlign = 'center'; g.textBaseline = 'top'; g.fillStyle = '#374151'; g.font = font(n > 8 ? 20 : 24);
        labels.forEach((l, i) => g.fillText(l.length > 16 ? l.slice(0, 15) + '…' : l, P.l + slot * (i + 0.5), H - P.b + 14));
        if (type === 'line' || type === 'area') {
            series.forEach((se, k) => {
                g.strokeStyle = colors[k % colors.length]; g.lineWidth = 6; g.beginPath();
                se.values.forEach((v, i) => { const X = P.l + slot * (i + 0.5); i ? g.lineTo(X, y(v)) : g.moveTo(X, y(v)); }); g.stroke();
                se.values.forEach((v, i) => { const X = P.l + slot * (i + 0.5); g.beginPath(); g.arc(X, y(v), 9, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 5; g.stroke(); });
            });
        } else {
            const bw = Math.min(110, slot * 0.7 / Math.max(1, series.length));
            series.forEach((se, k) => se.values.forEach((v, i) => {
                const X = P.l + slot * (i + 0.5) - bw * series.length / 2 + k * bw;
                g.fillStyle = colors[k % colors.length]; g.fillRect(X + 3, Math.min(y(v), y(0)), bw - 6, Math.abs(y(v) - y(0)));
                if (series.length === 1 && n <= 12) { g.fillStyle = '#111827'; g.font = font(22, true); g.textBaseline = 'bottom'; g.fillText(fmt(v), X + bw / 2, Math.min(y(v), y(0)) - 6); g.textBaseline = 'top'; }
            }));
        }
        if (series.length > 1) { g.textAlign = 'left'; g.font = font(24); let lx = P.l; series.forEach((se, k) => { g.fillStyle = colors[k % colors.length]; g.fillRect(lx, H - 44, 24, 24); g.fillStyle = '#374151'; g.textBaseline = 'middle'; g.fillText(se.name, lx + 34, H - 32); lx += 60 + g.measureText(se.name).width; }); }
        return cv.toDataURL('image/png');
    }

    async function buildDocx(spec, onProgress) {
        await loadLib('docx');
        const D = window.docx;
        const T = pickTheme(spec);
        const imgs = await resolveImages(collectDocImages(spec), onProgress, 3);
        onProgress && onProgress('build');
        const rtl = !!(window.NexusI18n && window.NexusI18n.LANG.rtl);
        const CW = 9026; // content width (A4, 1" margins) in twips
        const runs = (text, extra = {}) => mdRuns(text).map(r => new D.TextRun({ text: r.text, bold: r.bold || extra.bold, italics: r.italic || extra.italics, color: extra.color, size: extra.size, font: r.code ? 'Consolas' : undefined, rightToLeft: rtl }));
        let numInstance = 0;
        const children = [];

        // cover
        children.push(new D.Paragraph({ spacing: { before: 2400 }, children: [] }));
        if (imgs.has('cover')) {
            const d = imgs.get('cover'); const sz = await imageSize(d); const w = 600, h = Math.round(w * sz.h / sz.w);
            children.push(new D.Paragraph({ spacing: { after: 360 }, children: [new D.ImageRun({ type: /png/.test(d.slice(0, 30)) ? 'png' : 'jpg', data: dataUrlToBytes(d), transformation: { width: w, height: h } })] }));
        }
        children.push(new D.Paragraph({ children: [new D.TextRun({ text: (spec.kicker || spec.category || '').toUpperCase(), color: T.docAccent, bold: true, size: 20, characterSpacing: 40 })] }));
        children.push(new D.Paragraph({ spacing: { after: 240 }, children: [new D.TextRun({ text: stripMd(spec.title), bold: true, size: 64, color: '111827', font: FONT })] }));
        if (spec.subtitle) children.push(new D.Paragraph({ spacing: { after: 360 }, children: [new D.TextRun({ text: stripMd(spec.subtitle), size: 30, color: '4B5563', font: FONT })] }));
        children.push(new D.Paragraph({ border: { bottom: { style: D.BorderStyle.SINGLE, size: 24, color: T.docPrimary, space: 8 } }, spacing: { after: 240 }, children: [] }));
        children.push(new D.Paragraph({ children: [new D.TextRun({ text: dateLine(spec), size: 22, color: '6B7280' })] }));
        if (spec.summary || spec.abstract) {
            children.push(new D.Paragraph({ spacing: { before: 600 }, shading: { type: D.ShadingType.CLEAR, fill: T.tint, color: 'auto' }, border: { left: { style: D.BorderStyle.SINGLE, size: 24, color: T.docPrimary, space: 10 } }, indent: { left: 200, right: 200 }, children: runs(spec.summary || spec.abstract, { size: 22, color: '374151' }) }));
        }
        children.push(new D.Paragraph({ children: [new D.PageBreak()] }));

        const border = { style: D.BorderStyle.SINGLE, size: 4, color: 'D1D5DB' };
        const cellBorders = { top: border, bottom: border, left: border, right: border };

        for (let i = 0; i < spec.sections.length; i++) {
            const s = spec.sections[i];
            const heading = stripMd(s.heading || s.title || '');
            const lvl = Number(s.level) === 2 || Number(s.level) === 3 ? D.HeadingLevel.HEADING_2 : D.HeadingLevel.HEADING_1;
            if (s.pageBreak || s.page_break) children.push(new D.Paragraph({ children: [new D.PageBreak()] }));
            if (heading) children.push(new D.Paragraph({ heading: lvl, children: [new D.TextRun({ text: heading })], bidirectional: rtl }));
            arr(s.paragraphs || s.text || s.content).forEach(p => children.push(new D.Paragraph({ children: runs(p), spacing: { after: 160, line: 300 }, alignment: rtl ? D.AlignmentType.RIGHT : D.AlignmentType.JUSTIFIED, bidirectional: rtl })));
            arr(s.bullets).forEach(b => children.push(new D.Paragraph({ numbering: { reference: 'nx-bullets', level: 0 }, children: runs(b), spacing: { after: 80, line: 290 }, bidirectional: rtl })));
            const numbered = arr(s.numbered || s.steps);
            if (numbered.length) { numInstance++; numbered.forEach(b => children.push(new D.Paragraph({ numbering: { reference: 'nx-numbers', level: 0, instance: numInstance }, children: runs(typeof b === 'object' ? [b.title, b.text].filter(Boolean).join(': ') : b), spacing: { after: 80, line: 290 } }))); }
            if (s.table) {
                const headers = arr(s.table.headers || s.table.columns).map(stripMd);
                const rows = arr(s.table.rows).map(r => arr(r));
                const ncol = Math.max(headers.length, ...rows.map(r => r.length), 1);
                const colW = Math.floor(CW / ncol);
                const numC = Array.from({ length: ncol }, (_, c) => { if (!c) return false; const v = rows.map(r => r[c]).filter(x => x != null && String(x).trim() !== ''); return v.length && v.filter(isNumeric).length >= v.length * 0.7; });
                const mk = (txt, head, zebra, c, bold) => new D.TableCell({
                    width: { size: colW, type: D.WidthType.DXA }, borders: cellBorders,
                    shading: head ? { fill: T.docPrimary, type: D.ShadingType.CLEAR, color: 'auto' } : zebra ? { fill: 'F8FAFC', type: D.ShadingType.CLEAR, color: 'auto' } : undefined,
                    margins: { top: 80, bottom: 80, left: 120, right: 120 },
                    children: [new D.Paragraph({ alignment: numC[c] ? D.AlignmentType.RIGHT : D.AlignmentType.LEFT, children: head ? [new D.TextRun({ text: stripMd(txt), bold: true, color: 'FFFFFF', size: 20 })] : runs(txt, { size: 20, bold }) })]
                });
                const trs = [];
                if (headers.length) trs.push(new D.TableRow({ tableHeader: true, children: Array.from({ length: ncol }, (_, c) => mk(headers[c] || '', true, false, c)) }));
                rows.forEach((r, k) => { const tot = /^(toplam|total|genel toplam|grand total|sum)\b/i.test(stripMd(str(r[0]))); trs.push(new D.TableRow({ children: Array.from({ length: ncol }, (_, c) => mk(str(r[c]), false, k % 2 === 1, c, tot)) })); });
                children.push(new D.Table({ width: { size: CW, type: D.WidthType.DXA }, columnWidths: Array(ncol).fill(colW), rows: trs }));
                if (s.table.caption) children.push(new D.Paragraph({ spacing: { before: 80, after: 200 }, children: [new D.TextRun({ text: stripMd(s.table.caption), italics: true, size: 18, color: '6B7280' })] }));
                else children.push(new D.Paragraph({ spacing: { after: 120 }, children: [] }));
            }
            if (s.chart && typeof s.chart === 'object') {
                try {
                    const d = chartPng(s.chart, T);
                    children.push(new D.Paragraph({ alignment: D.AlignmentType.CENTER, spacing: { before: 160, after: 60 }, keepNext: true, children: [new D.ImageRun({ type: 'png', data: dataUrlToBytes(d), transformation: { width: 600, height: 309 } })] }));
                    const cap = stripMd(s.chart.title || s.chart.caption || '');
                    if (cap) children.push(new D.Paragraph({ alignment: D.AlignmentType.CENTER, spacing: { after: 220 }, children: [new D.TextRun({ text: cap, italics: true, size: 18, color: '6B7280' })] }));
                } catch (e) { /* chart skipped */ }
            }
            if (s.quote) {
                const qt = typeof s.quote === 'object' ? (s.quote.quote || s.quote.text || '') : s.quote;
                const qa = (typeof s.quote === 'object' && (s.quote.author || s.quote.by)) || s.quoteAuthor || s.author;
                children.push(new D.Paragraph({ spacing: { before: 200, after: 200, line: 320 }, indent: { left: 360 }, border: { left: { style: D.BorderStyle.SINGLE, size: 24, color: T.docAccent, space: 14 } }, children: [...runs(qt, { italics: true, color: '374151', size: 24 }), ...(qa ? [new D.TextRun({ text: '  — ' + stripMd(qa), color: '6B7280', size: 20 })] : [])] }));
            }
            if (s.callout || s.note || s.tip) children.push(new D.Paragraph({ spacing: { before: 160, after: 200, line: 300 }, shading: { type: D.ShadingType.CLEAR, fill: T.tint, color: 'auto' }, border: { left: { style: D.BorderStyle.SINGLE, size: 24, color: T.docPrimary, space: 10 } }, indent: { left: 200, right: 200 }, children: runs(s.callout || s.note || s.tip, { size: 21, color: '1F2937' }) }));
            if (imgs.has(i)) {
                const d = imgs.get(i); const sz = await imageSize(d); const w = 560, h = Math.round(w * sz.h / sz.w);
                children.push(new D.Paragraph({ alignment: D.AlignmentType.CENTER, spacing: { before: 160, after: 80 }, children: [new D.ImageRun({ type: /png/.test(d.slice(0, 30)) ? 'png' : 'jpg', data: dataUrlToBytes(d), transformation: { width: w, height: h } })] }));
                if (s.caption) children.push(new D.Paragraph({ alignment: D.AlignmentType.CENTER, spacing: { after: 200 }, children: [new D.TextRun({ text: stripMd(s.caption), italics: true, size: 18, color: '6B7280' })] }));
            }
        }

        const srcs = sourcesOf(spec);
        if (srcs.length) {
            children.push(new D.Paragraph({ heading: D.HeadingLevel.HEADING_1, children: [new D.TextRun({ text: window.NexusI18n && window.NexusI18n.LANG.base === 'tr' ? 'Kaynaklar' : 'Sources' })] }));
            const srcInst = ++numInstance;
            srcs.forEach(x => children.push(new D.Paragraph({ numbering: { reference: 'nx-numbers', level: 0, instance: srcInst }, spacing: { after: 80 }, children: x.url ? [new D.ExternalHyperlink({ link: x.url, children: [new D.TextRun({ text: x.title || x.url, style: 'Hyperlink', color: T.docPrimary, underline: {} })] }), ...(x.title && srcHost(x.url) ? [new D.TextRun({ text: '  ' + srcHost(x.url), size: 18, color: '9CA3AF' })] : [])] : [new D.TextRun({ text: x.title })] })));
        }
        const doc = new D.Document({
            creator: spec.author || 'Nexus AI', title: spec.title, description: spec.subtitle || '',
            styles: {
                default: { document: { run: { font: FONT, size: 22, color: '1F2937' } } },
                paragraphStyles: [
                    { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 34, bold: true, color: T.docPrimary, font: FONT }, paragraph: { spacing: { before: 420, after: 160 }, outlineLevel: 0, keepNext: true } },
                    { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 27, bold: true, color: '111827', font: FONT }, paragraph: { spacing: { before: 300, after: 120 }, outlineLevel: 1, keepNext: true } }
                ]
            },
            numbering: {
                config: [
                    { reference: 'nx-bullets', levels: [{ level: 0, format: D.LevelFormat.BULLET, text: '■', alignment: D.AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 300 } }, run: { color: T.docPrimary, size: 16 } } }] },
                    { reference: 'nx-numbers', levels: [{ level: 0, format: D.LevelFormat.DECIMAL, text: '%1.', alignment: D.AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 340 } }, run: { color: T.docPrimary, bold: true } } }] }
                ]
            },
            sections: [{
                properties: { titlePage: true, page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, right: 1440, bottom: 1440, left: 1440, header: 600, footer: 600 } } },
                headers: {
                    first: new D.Header({ children: [new D.Paragraph({ children: [] })] }),
                    default: new D.Header({ children: [new D.Paragraph({ alignment: D.AlignmentType.RIGHT, border: { bottom: { style: D.BorderStyle.SINGLE, size: 4, color: 'E5E7EB', space: 4 } }, children: [new D.TextRun({ text: stripMd(spec.title).slice(0, 90), size: 16, color: '9CA3AF' })] })] })
                },
                footers: {
                    first: new D.Footer({ children: [new D.Paragraph({ children: [] })] }),
                    default: new D.Footer({ children: [new D.Paragraph({ alignment: D.AlignmentType.CENTER, children: [new D.TextRun({ children: [D.PageNumber.CURRENT], size: 18, color: '6B7280' }), new D.TextRun({ text: ' / ', size: 18, color: '9CA3AF' }), new D.TextRun({ children: [D.PageNumber.TOTAL_PAGES], size: 18, color: '9CA3AF' })] })] })
                },
                children
            }]
        });
        const blob = await D.Packer.toBlob(doc);
        return { blob, filename: slugFile(spec.filename || spec.title, 'docx') };
    }

    // ================================================================= PDF
    const PDF_OK = /^[\u0000-ɏͰ-ϿЀ-ԯḀ-ỿ -⁯₠-⃏℀-↏←-⇿∀-⋿─-◿\s]*$/;
    function specText(spec) { try { return JSON.stringify(spec); } catch (e) { return ''; } }

    async function buildPdf(spec, onProgress) {
        const imgs = await resolveImages(collectDocImages(spec), onProgress, 3);
        onProgress && onProgress('build');
        const plain = specText(spec).replace(EMOJI_RE, '');
        if (!PDF_OK.test(plain.replace(/\\u[0-9a-fA-F]{4}/g, ''))) return buildPdfHtml(spec, imgs);
        try {
            await loadLib('pdfmake'); await loadLib('pdfmakeFonts');
        } catch (e) { return buildPdfHtml(spec, imgs); }
        const T = pickTheme(spec);
        const P = '#' + T.docPrimary, A = '#' + T.docAccent;
        const clean = s => str(s).replace(EMOJI_RE, '');
        const rich = s => mdRuns(clean(s)).map(r => ({ text: r.text, bold: !!r.bold, italics: !!r.italic, font: 'Roboto' }));
        const content = [];
        // cover
        content.push({ text: (spec.kicker || spec.category || '').toUpperCase(), color: '#FFFFFF', bold: true, fontSize: 10, characterSpacing: 2, margin: [0, 40, 0, 8] });
        content.push({ text: clean(stripMd(spec.title)), fontSize: 30, bold: true, color: '#FFFFFF', lineHeight: 1.1, margin: [0, 0, 0, 12] });
        if (spec.subtitle) content.push({ text: clean(stripMd(spec.subtitle)), fontSize: 14, color: '#FFFFFF', opacity: 0.85, margin: [0, 0, 0, 0] });
        content.push({ text: dateLine(spec), fontSize: 10, color: '#6B7280', absolutePosition: { x: 56, y: 370 } });
        if (imgs.has('cover')) content.push({ image: imgs.get('cover'), fit: [483, 300], absolutePosition: { x: 56, y: 410 } });
        else if (spec.summary || spec.abstract) content.push({ absolutePosition: { x: 56, y: 410 }, table: { widths: [483], body: [[{ text: rich(spec.summary || spec.abstract), margin: [12, 10, 12, 10], color: '#374151' }]] }, layout: { hLineWidth: () => 0, vLineWidth: i => (i === 0 ? 3 : 0), vLineColor: () => P, fillColor: () => '#' + T.tint } });
        content.push({ text: '', pageBreak: 'after' });
        if (spec.summary && imgs.has('cover')) content.push({ table: { widths: ['*'], body: [[{ text: rich(spec.summary), margin: [12, 10, 12, 10] }]] }, layout: { hLineWidth: () => 0, vLineWidth: i => (i === 0 ? 3 : 0), vLineColor: () => P, fillColor: () => '#' + T.tint }, margin: [0, 0, 0, 14] });

        spec.sections.forEach((s, i) => {
            const heading = clean(stripMd(s.heading || s.title || ''));
            const h2 = Number(s.level) >= 2;
            if (heading) content.push({ text: heading, style: h2 ? 'h2' : 'h1', pageBreak: (s.pageBreak || s.page_break) ? 'before' : undefined, headlineLevel: 1 });
            arr(s.paragraphs || s.text || s.content).forEach(p => content.push({ text: rich(p), style: 'p' }));
            const b = arr(s.bullets); if (b.length) content.push({ ul: b.map(x => ({ text: rich(x) })), style: 'list', markerColor: P });
            const n = arr(s.numbered || s.steps); if (n.length) content.push({ ol: n.map(x => ({ text: rich(typeof x === 'object' ? [x.title, x.text].filter(Boolean).join(': ') : x) })), style: 'list', markerColor: P });
            if (s.table) {
                const headers = arr(s.table.headers || s.table.columns).map(x => clean(stripMd(x)));
                const rows = arr(s.table.rows).map(r => arr(r));
                const ncol = Math.max(headers.length, ...rows.map(r => r.length), 1);
                const body = [];
                if (headers.length) body.push(Array.from({ length: ncol }, (_, c) => ({ text: headers[c] || '', bold: true, color: '#FFFFFF', fontSize: 9.5 })));
                const numC = Array.from({ length: ncol }, (_, c) => { if (!c) return false; const v = rows.map(r => r[c]).filter(x => x != null && String(x).trim() !== ''); return v.length && v.filter(isNumeric).length >= v.length * 0.7; });
                if (headers.length) body[0].forEach((h, c) => { if (numC[c]) h.alignment = 'right'; });
                rows.forEach(r => { const tot = /^(toplam|total|genel toplam|grand total|sum)\b/i.test(stripMd(String(r[0] ?? ''))); body.push(Array.from({ length: ncol }, (_, c) => ({ text: rich(r[c]), fontSize: 9.5, bold: tot, alignment: numC[c] ? 'right' : 'left' }))); });
                content.push({ table: { headerRows: headers.length ? 1 : 0, widths: Array(ncol).fill('*'), body, dontBreakRows: true }, layout: { fillColor: r => (r === 0 && headers.length ? P : (r % 2 === 0 ? '#F8FAFC' : null)), hLineColor: () => '#E5E7EB', vLineColor: () => '#E5E7EB', hLineWidth: () => 0.5, vLineWidth: () => 0.5, paddingLeft: () => 6, paddingRight: () => 6, paddingTop: () => 4, paddingBottom: () => 4 }, margin: [0, 4, 0, s.table.caption ? 4 : 12] });
                if (s.table.caption) content.push({ text: clean(s.table.caption), italics: true, fontSize: 8.5, color: '#6B7280', margin: [0, 0, 0, 12] });
            }
            if (s.chart && typeof s.chart === 'object') {
                try {
                    content.push({ image: chartPng(s.chart, T), width: 483, alignment: 'center', margin: [0, 6, 0, 4] });
                    const cap = stripMd(s.chart.title || s.chart.caption || '');
                    if (cap) content.push({ text: clean(cap), alignment: 'center', italics: true, fontSize: 8.5, color: '#6B7280', margin: [0, 0, 0, 12] });
                } catch (e) { /* chart skipped */ }
            }
            const qt = s.quote && typeof s.quote === 'object' ? (s.quote.quote || s.quote.text || '') : s.quote;
            const qa = (s.quote && typeof s.quote === 'object' && (s.quote.author || s.quote.by)) || s.quoteAuthor || s.author;
            if (qt) content.push({ table: { widths: ['*'], body: [[{ stack: [{ text: rich(qt), italics: true, fontSize: 12, color: '#374151' }, ...(qa ? [{ text: '— ' + clean(qa), fontSize: 9.5, color: '#6B7280', margin: [0, 4, 0, 0] }] : [])], margin: [12, 8, 8, 8] }]] }, layout: { hLineWidth: () => 0, vLineWidth: i => (i === 0 ? 3 : 0), vLineColor: () => A, fillColor: () => '#FAFAFB' }, margin: [0, 6, 0, 12] });
            if (s.callout || s.note || s.tip) content.push({ table: { widths: ['*'], body: [[{ text: rich(s.callout || s.note || s.tip), margin: [12, 8, 10, 8], color: '#1F2937' }]] }, layout: { hLineWidth: () => 0, vLineWidth: i => (i === 0 ? 3 : 0), vLineColor: () => P, fillColor: () => '#' + T.tint }, margin: [0, 6, 0, 12] });
            if (imgs.has(i)) {
                content.push({ image: imgs.get(i), fit: [483, 300], alignment: 'center', margin: [0, 6, 0, s.caption ? 4 : 12] });
                if (s.caption) content.push({ text: clean(s.caption), alignment: 'center', italics: true, fontSize: 8.5, color: '#6B7280', margin: [0, 0, 0, 12] });
            }
        });

        const srcList = sourcesOf(spec);
        if (srcList.length) {
            content.push({ text: window.NexusI18n && window.NexusI18n.LANG.base === 'tr' ? 'Kaynaklar' : 'Sources', style: 'h1' });
            content.push({ ol: srcList.map(x => x.url ? { text: [{ text: clean(x.title || x.url), link: x.url, color: P, decoration: 'underline' }, ...(x.title && srcHost(x.url) ? [{ text: '  ' + srcHost(x.url), fontSize: 8.5, color: '#9CA3AF' }] : [])] } : { text: clean(x.title) }), style: 'list', markerColor: P });
        }
        const titleShort = clean(stripMd(spec.title)).slice(0, 80);
        const dd = {
            pageSize: 'A4', pageMargins: [56, 70, 56, 60],
            info: { title: spec.title, author: spec.author || 'Nexus AI', creator: 'Nexus AI' },
            background: (page) => (page === 1 ? { canvas: [{ type: 'rect', x: 0, y: 0, w: 595.28, h: 330, color: P }, { type: 'rect', x: 56, y: 312, w: 70, h: 5, color: A }] } : null),
            header: (page) => (page === 1 ? null : { columns: [{ text: titleShort, fontSize: 8, color: '#9CA3AF' }, { text: 'Nexus AI', alignment: 'right', fontSize: 8, color: '#9CA3AF' }], margin: [56, 30, 56, 0] }),
            footer: (page, count) => (page === 1 ? null : { text: `${page} / ${count}`, alignment: 'center', fontSize: 8.5, color: '#6B7280', margin: [0, 24, 0, 0] }),
            content,
            styles: {
                h1: { fontSize: 18, bold: true, color: P, margin: [0, 16, 0, 8] },
                h2: { fontSize: 13.5, bold: true, color: '#111827', margin: [0, 12, 0, 6] },
                p: { fontSize: 10.5, lineHeight: 1.4, margin: [0, 0, 0, 8], alignment: 'justify' },
                list: { fontSize: 10.5, lineHeight: 1.35, margin: [8, 0, 0, 10] }
            },
            defaultStyle: { font: 'Roboto', fontSize: 10.5, color: '#1F2937' },
            pageBreakBefore: (cur, following) => cur.headlineLevel === 1 && following.length === 0
        };
        const blob = await new Promise((res, rej) => { try { window.pdfMake.createPdf(dd).getBlob(res); } catch (e) { rej(e); } });
        return { blob, filename: slugFile(spec.filename || spec.title, 'pdf') };
    }

    function esc(s) { return str(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
    function inlineHtml(s) { return mdRuns(s).map(r => r.bold ? `<b>${esc(r.text)}</b>` : r.italic ? `<i>${esc(r.text)}</i>` : r.code ? `<code>${esc(r.text)}</code>` : esc(r.text)).join(''); }
    function docHtml(spec, imgs) {
        const T = pickTheme(spec); const P = '#' + T.docPrimary, A = '#' + T.docAccent;
        const dir = window.NexusI18n && window.NexusI18n.LANG.rtl ? 'rtl' : 'ltr';
        let h = `<div dir="${dir}" style="font-family:'Segoe UI','Noto Sans','PingFang SC','Hiragino Sans','Microsoft YaHei',Arial,sans-serif;color:#1f2937;font-size:12.5px;line-height:1.6;width:700px;background:#fff">`;
        h += `<div style="background:${P};color:#fff;padding:70px 48px 48px;border-bottom:6px solid ${A}"><div style="font-size:30px;font-weight:700;line-height:1.2">${esc(stripMd(spec.title))}</div>${spec.subtitle ? `<div style="font-size:15px;opacity:.85;margin-top:10px">${esc(stripMd(spec.subtitle))}</div>` : ''}<div style="font-size:11px;opacity:.75;margin-top:18px">${esc(dateLine(spec))}</div></div>`;
        h += '<div style="padding:24px 48px 40px">';
        if (spec.summary) h += `<div style="background:#${T.tint};border-inline-start:4px solid ${P};padding:10px 14px;margin:8px 0 16px">${inlineHtml(spec.summary)}</div>`;
        if (imgs && imgs.has('cover')) h += `<img src="${imgs.get('cover')}" style="width:100%;border-radius:6px;margin:6px 0 14px">`;
        spec.sections.forEach((s, i) => {
            const hd = stripMd(s.heading || s.title || '');
            if (hd) h += Number(s.level) >= 2 ? `<h3 style="font-size:15px;margin:16px 0 6px;color:#111827;page-break-after:avoid">${esc(hd)}</h3>` : `<h2 style="font-size:19px;margin:22px 0 8px;color:${P};page-break-after:avoid">${esc(hd)}</h2>`;
            arr(s.paragraphs || s.text || s.content).forEach(p => { h += `<p style="margin:0 0 9px;text-align:justify">${inlineHtml(p)}</p>`; });
            if (arr(s.bullets).length) h += '<ul style="margin:0 0 10px">' + arr(s.bullets).map(b => `<li>${inlineHtml(b)}</li>`).join('') + '</ul>';
            const n = arr(s.numbered || s.steps); if (n.length) h += '<ol style="margin:0 0 10px">' + n.map(b => `<li>${inlineHtml(typeof b === 'object' ? [b.title, b.text].filter(Boolean).join(': ') : b)}</li>`).join('') + '</ol>';
            if (s.table) {
                const hs = arr(s.table.headers || s.table.columns), rs = arr(s.table.rows);
                h += '<table style="width:100%;border-collapse:collapse;margin:6px 0 14px;font-size:11.5px;page-break-inside:avoid">';
                if (hs.length) h += '<tr>' + hs.map(x => `<th style="background:${P};color:#fff;padding:6px 8px;border:1px solid #e5e7eb;text-align:start">${esc(stripMd(x))}</th>`).join('') + '</tr>';
                rs.forEach((r, k) => { h += `<tr style="background:${k % 2 ? '#f8fafc' : '#fff'}">` + arr(r).map(c => `<td style="padding:6px 8px;border:1px solid #e5e7eb">${inlineHtml(c)}</td>`).join('') + '</tr>'; });
                h += '</table>';
            }
            if (s.quote) h += `<blockquote style="margin:10px 0 14px;padding:8px 14px;border-inline-start:4px solid ${A};background:#fafafb;font-style:italic">${inlineHtml(s.quote)}${s.quoteAuthor || s.author ? `<div style="font-style:normal;color:#6b7280;font-size:11px;margin-top:4px">— ${esc(s.quoteAuthor || s.author)}</div>` : ''}</blockquote>`;
            if (s.callout || s.note || s.tip) h += `<div style="margin:10px 0 14px;padding:10px 14px;border-inline-start:4px solid ${P};background:#${T.tint}">${inlineHtml(s.callout || s.note || s.tip)}</div>`;
            if (imgs && imgs.has(i)) h += `<div style="text-align:center;margin:8px 0 14px;page-break-inside:avoid"><img src="${imgs.get(i)}" style="max-width:100%;max-height:360px;border-radius:6px">${s.caption ? `<div style="font-size:10.5px;color:#6b7280;font-style:italic;margin-top:4px">${esc(s.caption)}</div>` : ''}</div>`;
        });
        return h + '</div></div>';
    }
    async function buildPdfHtml(spec, imgs) {
        const html = docHtml(spec, imgs);
        try {
            await loadLib('html2pdf');
            const host = document.createElement('div');
            host.style.cssText = 'position:fixed;left:-10000px;top:0;';
            host.innerHTML = html; document.body.appendChild(host);
            try {
                const blob = await window.html2pdf().set({ margin: [0, 0, 10, 0], image: { type: 'jpeg', quality: 0.95 }, html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff' }, jsPDF: { unit: 'mm', format: 'a4' }, pagebreak: { mode: ['css', 'legacy'] } }).from(host.firstChild).outputPdf('blob');
                return { blob, filename: slugFile(spec.filename || spec.title, 'pdf') };
            } finally { host.remove(); }
        } catch (e) {
            // last resort: the browser's own "Save as PDF"
            const w = window.open('', '_blank');
            if (!w) throw e;
            w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(spec.title)}</title><style>@page{size:A4;margin:0}body{margin:0}</style></head><body>${html}<script>setTimeout(()=>print(),400)<\/script></body></html>`);
            w.document.close();
            return { blob: null, filename: '' };
        }
    }

    // ================================================================ XLSX
    const CURRENCY = { USD: '$', EUR: '€', TRY: '₺', TL: '₺', GBP: '£', JPY: '¥', CNY: '¥', RUB: '₽', INR: '₹', KRW: '₩', BRL: 'R$', AZN: '₼', CHF: 'CHF ', SAR: 'SAR ', AED: 'AED ' };
    function toNumber(v) {
        if (typeof v === 'number') return v;
        if (v == null || v === '') return null;
        let s = String(v).trim().replace(/[\s ]/g, '').replace(/[^\d.,\-%]/g, '');
        if (!s || !/\d/.test(s)) return null;
        const pct = s.endsWith('%'); s = s.replace('%', '');
        const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
        if (lc > -1 && ld > -1) s = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
        else if (lc > -1) s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
        else if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, '');
        const n = Number(s);
        if (!isFinite(n)) return null;
        return pct ? n / 100 : n;
    }
    function colLetter(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
    function dateFmt() {
        const tag = (window.NexusI18n ? window.NexusI18n.LANG.tag : 'en').toLowerCase();
        if (tag === 'en-us') return 'mm/dd/yyyy';
        if (/^(tr|de|ru|pl|cs|fi|nb|da|az|uk)/.test(tag)) return 'dd.mm.yyyy';
        if (/^(zh|ja|ko)/.test(tag)) return 'yyyy-mm-dd';
        return 'dd/mm/yyyy';
    }
    function prepareSheets(spec) {
        return spec.sheets.map((sh, si) => {
            let cols = arr(sh.columns).map(c => (typeof c === 'string' ? { header: c } : c));
            const rows = arr(sh.rows || sh.data).map(r => (Array.isArray(r) ? r : (r && typeof r === 'object' ? cols.map(c => r[c.key || c.header]) : [r])));
            const ncol = Math.max(cols.length, ...rows.map(r => r.length), 1);
            for (let c = cols.length; c < ncol; c++) cols.push({ header: colLetter(c + 1) });
            cols = cols.map((c, ci) => {
                let type = String(c.type || '').toLowerCase();
                if (!type) {
                    const vals = rows.map(r => r[ci]).filter(v => v != null && v !== '');
                    const nums = vals.filter(v => typeof v === 'number' || (typeof v === 'string' && /^[\s\-+]?[\d.,\s]+%?$/.test(v)));
                    type = vals.length && nums.length === vals.length ? (vals.some(v => String(v).includes('%')) ? 'percent' : 'number') : 'text';
                }
                if (['money', 'price', 'amount'].includes(type)) type = 'currency';
                if (['int', 'integer', 'float', 'decimal'].includes(type)) type = 'number';
                return { ...c, header: stripMd(c.header || c.name || c.title || ''), type };
            });
            const name = (stripMd(sh.name || sh.title || ('Sheet' + (si + 1))).replace(/[\\/?*[\]:]/g, ' ').trim() || 'Sheet' + (si + 1)).slice(0, 31);
            return { name, title: stripMd(sh.title || (si === 0 ? spec.title : sh.name) || ''), subtitle: stripMd(sh.description || sh.subtitle || (si === 0 ? spec.subtitle : '') || ''), cols, rows, totals: sh.totals !== false && sh.totals !== undefined ? sh.totals : null, currency: sh.currency || spec.currency, totalsLabel: sh.totalsLabel || sh.totalLabel || spec.totalsLabel };
        });
    }
    async function buildXlsx(spec) {
        const sheets = prepareSheets(spec);
        try { await loadLib('exceljs'); } catch (e) { return buildXlsxBasic(spec, sheets); }
        const T = pickTheme(spec);
        const P = T.docPrimary;
        const wb = new window.ExcelJS.Workbook();
        wb.creator = 'Nexus AI'; wb.created = new Date();
        wb.calcProperties.fullCalcOnLoad = true;
        const used = new Set();
        sheets.forEach(sh => {
            let nm = sh.name; let k = 2; while (used.has(nm.toLowerCase())) nm = sh.name.slice(0, 28) + ' ' + k++; used.add(nm.toLowerCase());
            const ncol = sh.cols.length;
            const HR = sh.subtitle ? 4 : 3; // header row
            const ws = wb.addWorksheet(nm, { views: [{ state: 'frozen', ySplit: HR, rightToLeft: !!(window.NexusI18n && window.NexusI18n.LANG.rtl) }], properties: { tabColor: { argb: 'FF' + P } }, pageSetup: { orientation: ncol > 6 ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } });
            ws.mergeCells(1, 1, 1, Math.max(ncol, 2));
            const tc = ws.getCell(1, 1); tc.value = sh.title || nm; tc.font = { name: FONT, size: 16, bold: true, color: { argb: 'FF' + P } }; tc.alignment = { vertical: 'middle' };
            ws.getRow(1).height = 30;
            if (sh.subtitle) { ws.mergeCells(2, 1, 2, Math.max(ncol, 2)); const c2 = ws.getCell(2, 1); c2.value = sh.subtitle; c2.font = { name: FONT, size: 10, italic: true, color: { argb: 'FF6B7280' } }; }
            const cur = CURRENCY[String(sh.currency || '').toUpperCase()] || (sh.currency && String(sh.currency).length <= 3 ? sh.currency : null);
            const fmt = c => {
                const sym = CURRENCY[String(c.currency || '').toUpperCase()] || cur || '';
                switch (c.type) {
                    case 'currency': return sym === '₺' || sym === '₽' || sym === '₼' ? `#,##0.00 "${sym}"` : `"${sym || '$'}"#,##0.00`;
                    case 'percent': return '0.0%';
                    case 'date': return dateFmt();
                    case 'number': return c.decimals === 0 ? '#,##0' : '#,##0.##';
                    default: return undefined;
                }
            };
            // header
            const hr = ws.getRow(HR);
            sh.cols.forEach((c, ci) => {
                const cell = hr.getCell(ci + 1);
                cell.value = c.header;
                cell.font = { name: FONT, bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + P } };
                cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
                cell.border = { top: { style: 'thin', color: { argb: 'FF' + P } }, bottom: { style: 'thin', color: { argb: 'FF' + P } }, left: { style: 'thin', color: { argb: 'FFFFFFFF' } }, right: { style: 'thin', color: { argb: 'FFFFFFFF' } } };
            });
            hr.height = 24;
            const widths = sh.cols.map(c => Math.max(10, String(c.header).length + 4));
            sh.rows.forEach((r, ri) => {
                const rn = HR + 1 + ri; const row = ws.getRow(rn);
                sh.cols.forEach((c, ci) => {
                    const cell = row.getCell(ci + 1);
                    let v = r[ci];
                    if (c.formula && (v == null || v === '')) v = c.formula;
                    if (typeof v === 'string' && v.trim().startsWith('=')) {
                        cell.value = { formula: v.trim().slice(1).replace(/\{r\}/gi, rn).replace(/\{row\}/gi, rn) };
                    } else if (c.type === 'number' || c.type === 'currency' || c.type === 'percent') {
                        let n = toNumber(v);
                        if (c.type === 'percent' && n != null && typeof v === 'number' && Math.abs(n) > 1) n = n / 100;
                        cell.value = n == null ? (v == null ? null : str(v)) : n;
                    } else if (c.type === 'date') {
                        const d = v ? new Date(v) : null;
                        cell.value = d && !isNaN(d) ? d : (v == null ? null : str(v));
                    } else cell.value = v == null ? null : stripMd(v);
                    const f = fmt(c); if (f) cell.numFmt = f;
                    cell.font = { name: FONT, size: 11, color: { argb: 'FF1F2937' } };
                    cell.alignment = { vertical: 'middle', horizontal: ['number', 'currency', 'percent'].includes(c.type) ? 'right' : c.type === 'date' ? 'center' : 'left', wrapText: c.type === 'text' && String(cell.value || '').length > 50 };
                    cell.border = { bottom: { style: 'thin', color: { argb: 'FFE5E7EB' } } };
                    if (ri % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
                    const len = typeof cell.value === 'number' ? String(Math.round(cell.value * 100) / 100).length + 4 : String(cell.value && cell.value.formula ? '00000000000' : cell.value || '').length + 2;
                    widths[ci] = Math.max(widths[ci], Math.min(len, 60));
                });
                row.height = 20;
            });
            const last = HR + sh.rows.length;
            if (sh.rows.length) ws.autoFilter = { from: { row: HR, column: 1 }, to: { row: last, column: ncol } };
            const wantTotals = sh.totals === true || (sh.totals == null && sh.cols.some(c => c.type === 'currency'));
            if (wantTotals && sh.rows.length > 1) {
                const tr = ws.getRow(last + 1);
                const label = sh.totalsLabel || (window.NexusI18n && window.NexusI18n.LANG.base === 'tr' ? 'TOPLAM' : 'TOTAL');
                sh.cols.forEach((c, ci) => {
                    const cell = tr.getCell(ci + 1);
                    const L = colLetter(ci + 1);
                    if (ci === 0 && !['number', 'currency', 'percent'].includes(c.type)) cell.value = label;
                    else if (c.type === 'number' || c.type === 'currency') cell.value = { formula: `SUBTOTAL(109,${L}${HR + 1}:${L}${last})` };
                    else if (c.type === 'percent') cell.value = { formula: `AVERAGE(${L}${HR + 1}:${L}${last})` };
                    const f = fmt(c); if (f) cell.numFmt = f;
                    cell.font = { name: FONT, bold: true, size: 11, color: { argb: 'FF' + P } };
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + T.tint } };
                    cell.border = { top: { style: 'medium', color: { argb: 'FF' + P } } };
                    cell.alignment = { horizontal: ['number', 'currency', 'percent'].includes(c.type) ? 'right' : 'left', vertical: 'middle' };
                });
                tr.height = 22;
            }
            sh.cols.forEach((c, ci) => { ws.getColumn(ci + 1).width = Number(c.width) || clamp(widths[ci], 8, 60); });
        });
        const buf = await wb.xlsx.writeBuffer();
        return { blob: new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename: slugFile(spec.filename || spec.title, 'xlsx') };
    }
    async function buildXlsxBasic(spec, sheets) {
        await loadLib('xlsx');
        const X = window.XLSX; const wb = X.utils.book_new();
        sheets.forEach(sh => {
            const aoa = [sh.cols.map(c => c.header), ...sh.rows.map(r => sh.cols.map((c, ci) => (['number', 'currency', 'percent'].includes(c.type) ? (toNumber(r[ci]) ?? r[ci]) : r[ci])))];
            const ws = X.utils.aoa_to_sheet(aoa); ws['!cols'] = sh.cols.map(c => ({ wch: Math.max(12, String(c.header).length + 4) }));
            X.utils.book_append_sheet(wb, ws, sh.name);
        });
        const out = X.write(wb, { bookType: 'xlsx', type: 'array' });
        return { blob: new Blob([out], { type: 'application/octet-stream' }), filename: slugFile(spec.title, 'xlsx') };
    }

    // ===================================================== markdown → spec
    function markdownToSpec(md, type, fallbackTitle) {
        const tokens = (window.marked && window.marked.lexer) ? window.marked.lexer(String(md || '')) : [];
        const sections = []; let cur = null; let title = '';
        const push = () => { if (cur && (cur.heading || cur.paragraphs.length || cur.bullets.length || cur.numbered.length || cur.table || cur.quote)) sections.push(cur); };
        const fresh = (heading, level) => ({ heading, level, paragraphs: [], bullets: [], numbered: [], table: null, quote: '' });
        cur = fresh('', 1);
        const text = t => String(t || '').replace(/<[^>]+>/g, '');
        tokens.forEach(tk => {
            if (tk.type === 'heading') {
                if (!title && tk.depth === 1) { title = text(tk.text); return; }
                push(); cur = fresh(text(tk.text), tk.depth <= 2 ? 1 : 2);
            } else if (tk.type === 'paragraph' || tk.type === 'text') cur.paragraphs.push(text(tk.text));
            else if (tk.type === 'list') (tk.ordered ? cur.numbered : cur.bullets).push(...tk.items.map(i => text(i.text).replace(/\n/g, ' ')));
            else if (tk.type === 'table') { if (cur.table) { push(); cur = fresh('', 2); } cur.table = { headers: tk.header.map(h => text(h.text)), rows: tk.rows.map(r => r.map(c => text(c.text))) }; }
            else if (tk.type === 'blockquote') cur.quote = text(tk.text);
            else if (tk.type === 'code') cur.paragraphs.push(tk.text);
        });
        push();
        if (!title) {
            const first = sections.find(s => s.heading);
            title = fallbackTitle || (first ? first.heading : 'Nexus AI');
        }
        if (type === 'xlsx') {
            const tables = sections.filter(s => s.table);
            return normalizeSpec({ type: 'xlsx', title, sheets: tables.map((s, i) => ({ name: s.heading || 'Sheet' + (i + 1), title: s.heading || title, columns: s.table.headers, rows: s.table.rows })) });
        }
        return normalizeSpec({ type, title, sections });
    }

    // ============================================================ previews
    function previewHtml(spec) {
        const T = pickTheme(spec);
        if (spec.type === 'pptx') {
            const slides = spec.slides.slice(0, 14).map((s, i) => {
                const layout = String(s.layout || (i === 0 ? 'title' : 'bullets')).toLowerCase();
                const cover = ['title', 'cover', 'closing', 'section', 'end', 'thanks'].includes(layout);
                const bg = cover ? (T.dark ? (layout === 'section' ? T.surface : T.bg) : T.primary) : T.bg;
                const fg = cover && !T.dark ? 'FFFFFF' : T.text;
                const lines = cover ? '' : Array.from({ length: layout === 'chart' || layout === 'stats' ? 0 : 3 }, (_, k) => `<div class="ms-line" style="background:#${T.muted};width:${85 - k * 18}%"></div>`).join('');
                const extra = layout === 'chart' ? `<div style="display:flex;align-items:flex-end;gap:4px;height:38%;margin-top:6px">${[50, 80, 65, 95, 70].map((h, k) => `<div style="flex:1;height:${h}%;background:#${k % 2 ? T.accent : T.primary};border-radius:2px 2px 0 0"></div>`).join('')}</div>` :
                    layout === 'stats' ? `<div style="display:flex;gap:4px;margin-top:8px">${arr(s.stats).slice(0, 3).map((x, k) => `<div style="flex:1;background:#${T.surface};border-radius:3px;padding:4px 2px;text-align:center;font-size:9px;font-weight:700;color:#${k % 2 ? T.accent : T.primary}">${esc(stripMd(x.value || '')).slice(0, 7)}</div>`).join('')}</div>` : '';
                return `<div class="mini-slide${cover ? ' cover' : ''}" style="background:#${bg};color:#${fg}"><div class="ms-bar" style="background:#${T.accent}"></div><div class="ms-title">${esc(stripMd(s.title || s.quote || ''))}</div>${lines}${extra}<div class="ms-num">${i + 1}</div></div>`;
            }).join('');
            return `<div class="slide-strip">${slides}</div>`;
        }
        if (spec.type === 'xlsx') {
            const sh = prepareSheets(spec);
            return '<div class="doc-outline">' + sh.map(s => `<div>▦ <b>${esc(s.name)}</b> — ${esc(s.cols.map(c => c.header).join(' · ')).slice(0, 120)} <span style="opacity:.6">(${s.rows.length})</span></div>`).join('') + '</div>';
        }
        const items = spec.sections.filter(s => s.heading || s.title).slice(0, 14);
        return items.length ? '<div class="doc-outline">' + items.map(s => `<div class="${Number(s.level) >= 2 ? 'lv2' : ''}">${Number(s.level) >= 2 ? '–' : '§'} ${esc(stripMd(s.heading || s.title))}</div>`).join('') + '</div>' : '';
    }
    function describe(spec, t) {
        const T = pickTheme(spec);
        const themeName = T.key.charAt(0).toUpperCase() + T.key.slice(1);
        if (spec.type === 'pptx') return `${t('slidesN', spec.slides.length)} · ${t('theme')}: ${themeName}`;
        if (spec.type === 'xlsx') { const rows = spec.sheets.reduce((a, s) => a + arr(s.rows).length, 0); return `${t('sheetsN', spec.sheets.length)} · ${t('rowsN', rows)}`; }
        return `${t('sectionsN', spec.sections.length)} · ${t('theme')}: ${themeName}`;
    }

    // ================================================================ API
    async function build(spec, type, onProgress) {
        const s = Object.assign({}, spec, { type: type || spec.type });
        if (s.type === 'pptx') return buildPptx(spec.slides && spec.slides.length ? s : sectionsToSlides(sheetsToSections(s)), onProgress);
        if (s.type === 'docx') return buildDocx(normalizeSpec(slidesToSections(sheetsToSections(s))), onProgress);
        if (s.type === 'pdf') return buildPdf(normalizeSpec(slidesToSections(sheetsToSections(s))), onProgress);
        if (s.type === 'xlsx') return buildXlsx(s, onProgress);
        if (s.type === 'csv') return buildCsv(s);
        throw new Error('Unknown type ' + s.type);
    }
    // Which other formats a document can be exported to.
    function exportTargets(spec) {
        if (spec.type === 'xlsx') return ['pdf', 'docx', 'csv'];
        if (spec.type === 'pptx') return ['pdf', 'docx'];
        if (spec.type === 'docx') return ['pdf', 'pptx'];
        if (spec.type === 'pdf') return ['docx', 'pptx'];
        return [];
    }
    // --- spreadsheet helpers: evaluate simple row formulas (=C{r}*D{r}) for exports
    function colIndex(letters) { let n = 0; for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }
    function evalRowFormula(formula, row) {
        try {
            let expr = String(formula).trim().replace(/^=/, '');
            expr = expr.replace(/\b(SUM|AVERAGE|MIN|MAX)\(([A-Z]+)\{r(?:ow)?\}:([A-Z]+)\{r(?:ow)?\}\)/gi, (m, fn, a, b) => {
                const vals = []; for (let i = colIndex(a); i <= colIndex(b); i++) vals.push(toNumber(row[i]) || 0);
                const F = fn.toUpperCase();
                const v = F === 'SUM' ? vals.reduce((x, y) => x + y, 0) : F === 'AVERAGE' ? vals.reduce((x, y) => x + y, 0) / (vals.length || 1) : F === 'MIN' ? Math.min(...vals) : Math.max(...vals);
                return '(' + v + ')';
            });
            expr = expr.replace(/\$?([A-Z]{1,2})\$?\{r(?:ow)?\}/gi, (m, l) => '(' + (toNumber(row[colIndex(l)]) || 0) + ')');
            expr = expr.replace(/;/g, ',').replace(/<>/g, '!=').replace(/([^<>!=])=(?!=)/g, '$1==');
            // only numbers, operators and a few whitelisted functions may remain
            if (!/^[\d.\s+\-*/(),<>=!]+$/.test(expr.replace(/\b(IF|ROUND|ABS|MIN|MAX)\(/gi, '('))) return null;
            expr = expr.replace(/\b(IF|ROUND|ABS|MIN|MAX)\(/gi, (m, f) => f.toUpperCase() + '(');
            const v = Function('IF', 'ROUND', 'ABS', 'MIN', 'MAX', '"use strict";return (' + expr + ')')(
                (c, a, b) => (c ? a : b), (x, d) => { const k = Math.pow(10, d || 0); return Math.round(x * k) / k; }, Math.abs, Math.min, Math.max);
            if (typeof v === 'boolean') return v ? 1 : 0;
            return isFinite(v) ? v : null;
        } catch (e) { return null; }
    }
    function sheetValues(sh) {
        return sh.rows.map(r => {
            const row = sh.cols.map((c, ci) => r[ci]);
            sh.cols.forEach((c, ci) => {
                const v = row[ci];
                const f = typeof v === 'string' && v.trim().startsWith('=') ? v : (c.formula && (v == null || v === '') ? c.formula : null);
                if (f) row[ci] = evalRowFormula(f, row);
            });
            return row;
        });
    }
    function formatCell(v, c, currency) {
        if (v == null || v === '') return '';
        const n = toNumber(v);
        const loc = (window.NexusI18n && window.NexusI18n.LANG.tag) || 'en';
        if (c.type === 'percent' && n != null) return (Math.abs(n) > 1 && typeof v === 'number' ? n : n * 100).toLocaleString(loc, { maximumFractionDigits: 1 }) + '%';
        if (c.type === 'currency' && n != null) { const sym = CURRENCY[String(c.currency || currency || '').toUpperCase()] || ''; return n.toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (sym ? ' ' + sym.trim() : ''); }
        if (c.type === 'number' && n != null) return n.toLocaleString(loc, { maximumFractionDigits: 2 });
        if (c.type === 'date') { const d = new Date(v); return isNaN(d) ? str(v) : d.toLocaleDateString(loc); }
        return stripMd(v);
    }
    // spreadsheet → document sections (one table per sheet, with totals)
    function sheetsToSections(spec) {
        if (!spec.sheets || (spec.sections && spec.sections.length) || (spec.slides && spec.slides.length)) return spec;
        const sheets = prepareSheets(spec);
        const sections = sheets.map(sh => {
            const values = sheetValues(sh);
            const rows = values.map(r => sh.cols.map((c, ci) => formatCell(r[ci], c, sh.currency)));
            if (sh.totals) {
                const tr = sh.cols.map((c, ci) => {
                    if (!['number', 'currency'].includes(c.type)) return '';
                    const sum = values.reduce((a, r) => a + (toNumber(r[ci]) || 0), 0);
                    return formatCell(sum, c, sh.currency);
                });
                tr[0] = tr[0] || sh.totalsLabel || 'Σ';
                rows.push(tr.map((x, i) => (i === 0 || x ? '**' + x + '**' : '')));
            }
            return { heading: sh.title || sh.name, level: 1, paragraphs: sh.subtitle ? [sh.subtitle] : [], table: { headers: sh.cols.map(c => c.header), rows } };
        });
        return Object.assign({}, spec, { sections, sheets: undefined });
    }
    // document sections → slides (for "export as PowerPoint")
    function sentences(text, max) {
        return stripMd(text).split(/(?<=[.!?。！？])\s+/).map(x => x.trim()).filter(x => x.length > 2).slice(0, max).map(x => (x.length > 170 ? x.slice(0, 167).replace(/\s+\S*$/, '') + '…' : x));
    }
    function sectionsToSlides(spec) {
        const sp = normalizeSpec(Object.assign({}, spec, { type: 'docx' }));
        const slides = [{ layout: 'title', title: sp.title, subtitle: sp.subtitle || (sp.summary ? sentences(sp.summary, 1)[0] : '') }];
        arr(sp.sections).forEach(sec => {
            const title = stripMd(sec.heading || sec.title || '') || sp.title;
            const notes = arr(sec.paragraphs).map(stripMd).join('\n\n').slice(0, 2500);
            const bullets = [...arr(sec.bullets), ...arr(sec.numbered)].map(stripMd).filter(Boolean);
            const pts = bullets.length ? bullets.slice(0, 6) : arr(sec.paragraphs).flatMap(p => sentences(p, 2)).slice(0, 5);
            if (pts.length) slides.push({ layout: 'bullets', title, bullets: pts, notes, image: sec.image });
            if (sec.table && arr(sec.table.headers).length) {
                const t = sec.table;
                slides.push({ layout: 'table', title: pts.length ? (t.caption || title) : title, table: { headers: arr(t.headers).map(stripMd), rows: arr(t.rows).slice(0, 10).map(r => arr(r).map(stripMd)) } });
            }
            if (sec.quote) slides.push({ layout: 'quote', quote: stripMd(sec.quote), author: stripMd(sec.quoteAuthor || '') });
            if (!pts.length && !sec.table && !sec.quote && title) slides.push({ layout: 'section', title, subtitle: notes.slice(0, 140) });
        });
        slides.push({ layout: 'closing', title: sp.title, subtitle: '' });
        return Object.assign({}, spec, { type: 'pptx', slides: slides.slice(0, 40), sections: undefined });
    }
    // spreadsheet → CSV (UTF-8 with BOM so Excel opens accents correctly)
    function buildCsv(spec) {
        const sheets = prepareSheets(normalizeSpec(Object.assign({}, spec, { type: 'xlsx' })));
        const sep = /^(tr|de|fr|es|it|pt|ru|nl|pl)/.test((window.NexusI18n && window.NexusI18n.LANG.base) || 'en') ? ';' : ',';
        const q = v => { const x = v == null ? '' : String(v); return /[",;\n\r]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
        const parts = sheets.map(sh => {
            const lines = [sh.cols.map(c => q(c.header)).join(sep), ...sheetValues(sh).map(r => r.map(v => q(typeof v === 'number' ? (sep === ';' ? String(Math.round(v * 1e6) / 1e6).replace('.', ',') : Math.round(v * 1e6) / 1e6) : stripMd(v))).join(sep))];
            return (sheets.length > 1 ? q(sh.name) + '\n' : '') + lines.join('\n');
        });
        return { blob: new Blob(['\ufeff' + parts.join('\n\n')], { type: 'text/csv;charset=utf-8' }), filename: slugFile(spec.title, 'csv') };
    }
    // allow exporting a deck as Word/PDF
    function slidesToSections(spec) {
        if (spec.sections && spec.sections.length) return spec;
        if (!spec.slides) return spec;
        const sections = spec.slides.filter((s, i) => i > 0 || !['title', 'cover'].includes(String(s.layout || '').toLowerCase())).map(s => ({
            heading: stripMd(s.title || ''),
            paragraphs: [s.text, s.subtitle, s.notes].filter(Boolean),
            bullets: [...arr(s.bullets), ...arr(s.left && s.left.bullets), ...arr(s.right && s.right.bullets), ...arr(s.stats).map(x => `**${x.value}** ${x.label || ''}`), ...arr(s.steps).map(x => typeof x === 'string' ? x : `**${x.title || ''}** ${x.text || ''}`)],
            table: s.table || (s.chart ? { headers: ['', ...arr(s.chart.series).map(x => x.name || '')], rows: arr(s.chart.labels).map((l, k) => [l, ...arr(s.chart.series).map(x => arr(x.values)[k])]) } : null),
            quote: s.quote, quoteAuthor: s.author
        }));
        return Object.assign({}, spec, { sections });
    }
    function download(blob, filename) {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

    window.NexusCreate = { exportTargets, generateImage, parseLenient, normalizeSpec, build, download, previewHtml, describe, markdownToSpec, imageUrl, proxyImageUrl, randSeed, fetchBlob, THEMES, loadLib, _internal: { mdRuns, toNumber, prepareSheets, docHtml } };
})();
