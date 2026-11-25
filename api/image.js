// /api/image.js
// Free image generation proxy (no API key needed). The browser normally loads
// images straight from Pollinations.ai; this endpoint is the fallback when the
// direct request is blocked (CORS, ad-blockers, network filters) and is also
// used to embed generated images into PPTX / DOCX / PDF files.
//
// Optional: set POLLINATIONS_TOKEN in Vercel to lift the anonymous rate limit.
//
// GET /api/image?prompt=...&w=1024&h=1024&seed=123&model=flux

const ALLOWED_MODELS = new Set(['flux', 'turbo', 'kontext', 'gptimage', 'seedream']);

export default async function handler(req, res) {
  const q = req.query || {};
  const prompt = String(q.prompt || '').trim().slice(0, 900);
  if (!prompt) { res.status(400).json({ error: 'prompt is required' }); return; }
  const w = Math.max(256, Math.min(1536, parseInt(q.w, 10) || 1024));
  const h = Math.max(256, Math.min(1536, parseInt(q.h, 10) || 1024));
  const seed = Math.abs(parseInt(q.seed, 10) || Math.floor(Math.random() * 2147483000));
  const model = ALLOWED_MODELS.has(String(q.model)) ? String(q.model) : 'flux';

  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${w}&height=${h}&seed=${seed}&model=${model}&nologo=true&private=true&safe=true&referrer=nexus-ai`;
  const headers = { 'User-Agent': 'NexusAI/2.0 (+https://github.com)' };
  if (process.env.POLLINATIONS_TOKEN) headers.Authorization = `Bearer ${process.env.POLLINATIONS_TOKEN}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 50000);
  try {
    const r = await fetch(url, { headers, signal: controller.signal });
    if (r.status === 402 || r.status === 429) {
      // Anonymous tier: ~1 image / 45 s per IP. Tell the browser how long to wait.
      let wait = parseFloat(r.headers.get('retry-after'));
      try { const j = await r.json(); const m = /retry after (\d+)\s*s/i.exec(j?.error?.message || ''); if (m) wait = Math.max(wait || 0, +m[1]); } catch (_) {}
      wait = Math.max(2, Math.min(60, isFinite(wait) ? wait : 20));
      res.setHeader('Retry-After', String(Math.ceil(wait)));
      res.setHeader('Cache-Control', 'no-store');
      res.status(429).json({ error: { message: `Free image limit reached, retry after ${Math.ceil(wait)}s` } });
      return;
    }
    const type = r.headers.get('content-type') || '';
    if (!r.ok || !type.startsWith('image/')) {
      res.status(r.ok ? 502 : r.status).json({ error: 'image generation failed', status: r.status });
      return;
    }
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (process.env.POLLINATIONS_TOKEN) res.setHeader('X-Nexus-Unlimited', '1');
    res.status(200).send(buf);
  } catch (e) {
    res.status(504).json({ error: 'image generation timed out' });
  } finally {
    clearTimeout(timer);
  }
}
