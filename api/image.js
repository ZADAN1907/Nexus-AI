// /api/image — OPTIONAL cloud fallback for AI images, only for devices without WebGPU (most phones).
// Images are normally made on the visitor's own GPU (free, unlimited). This endpoint is used only when that
// is impossible, and only if the site owner has added a Cloudflare account:
//   CF_ACCOUNT_ID, CF_API_TOKEN (Workers AI permission) in Vercel → Environment Variables.
// Model: FLUX.1 [schnell] (Apache-2.0) on Cloudflare Workers AI.
// Cost/limits (Cloudflare, 2026): 10,000 free "neurons" per day for the WHOLE account, shared by all visitors;
// one 1024x1024 image with 4 steps ≈ 58 neurons → roughly 170 images per day. When the daily allocation is used up
// Cloudflare returns an error until 00:00 UTC (no charges on the free plan). Per-visitor limits below keep one
// visitor from using up the shared allocation.
import { guard } from './_lib/guard.js';

const MODEL = '@cf/black-forest-labs/flux-1-schnell';

export default async function handler(req, res) {
  const account = process.env.CF_ACCOUNT_ID, token = process.env.CF_API_TOKEN;
  if (req.method === 'GET') {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.status(200).json({ enabled: !!(account && token), provider: 'Cloudflare Workers AI', model: MODEL, limit: '10,000 neurons/day shared (≈170 images)' });
    return;
  }
  if (!(await guard(req, res, { name: 'image', limits: [[3, 60], [15, 3600], [30, 86400]], maxBytes: 4000 }))) return;
  if (!account || !token) { res.status(501).json({ error: { message: 'Cloud image fallback is not configured (CF_ACCOUNT_ID / CF_API_TOKEN).' } }); return; }
  const prompt = String((req.body && req.body.prompt) || '').trim().slice(0, 2000);
  if (!prompt) { res.status(400).json({ error: { message: 'prompt is required' } }); return; }
  const seed = Number.isFinite(+req.body.seed) ? Math.abs(Math.floor(+req.body.seed)) % 2147483647 : Math.floor(Math.random() * 2147483647);
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 45000);
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/ai/run/${MODEL}`, {
      method: 'POST', signal: ctl.signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, steps: 4, seed })
    }).finally(() => clearTimeout(timer));
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.result || !j.result.image) {
      const msg = (j.errors && j.errors[0] && j.errors[0].message) || ('HTTP ' + r.status);
      const quota = /quota|limit|neuron|429|capacity/i.test(msg) || r.status === 429;
      res.status(quota ? 429 : 502).json({ error: { message: quota ? 'The free daily cloud image allowance is used up. It resets at 00:00 UTC.' : 'Cloud image failed: ' + msg } });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ image: j.result.image, mime: 'image/jpeg', model: MODEL });
  } catch (e) {
    res.status(504).json({ error: { message: 'Cloud image timed out.' } });
  }
}
