// /api/_lib/guard.js — shared protection for every API route.
// (Files/folders starting with "_" are not deployed as endpoints by Vercel.)
//
//  • Rate limiting per IP with several windows (per minute / hour / day).
//    - Uses Upstash Redis (free) when UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
//      (or Vercel KV's KV_REST_API_URL + KV_REST_API_TOKEN) are set → one shared
//      counter across all serverless instances.
//    - Otherwise falls back to an in-memory counter per instance.
//  • Origin check: browsers on other websites cannot use this API as a free proxy.
//    Extra allowed origins: ALLOWED_ORIGINS="https://a.com,https://b.com".
//  • Method + body-size checks, optional BLOCKED_IPS="1.2.3.4,5.6.7.8".

const memory = new Map();

export function clientIp(req) {
  const h = req.headers || {};
  const raw = h['x-vercel-forwarded-for'] || h['x-real-ip'] || h['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
  return String(raw).split(',')[0].trim().slice(0, 64) || 'unknown';
}

function hostOf(value) {
  try { return new URL(value).host.toLowerCase(); } catch (_) { return ''; }
}

function originAllowed(req) {
  const h = req.headers || {};
  const source = h.origin || h.referer || '';
  if (!source) return true; // non-browser clients: still rate limited
  const host = hostOf(source);
  if (!host) return false;
  const own = String(h['x-forwarded-host'] || h.host || '').toLowerCase();
  if (host === own) return true;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return true;
  const extra = String(process.env.ALLOWED_ORIGINS || '').split(',').map(s => hostOf(s.trim()) || s.trim().toLowerCase()).filter(Boolean);
  return extra.includes(host);
}

function redisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

async function hitRedis(cfg, keys) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 900);
  try {
    const commands = [];
    for (const k of keys) { commands.push(['INCR', k.key]); commands.push(['EXPIRE', k.key, String(k.ttl)]); }
    const r = await fetch(cfg.url + '/pipeline', {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
      signal: controller.signal
    });
    if (!r.ok) return null;
    const data = await r.json();
    return keys.map((_, i) => Number(data?.[i * 2]?.result) || 0);
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function hitMemory(keys) {
  const now = Date.now();
  if (memory.size > 20000) {
    for (const [k, v] of memory) if (v.reset <= now) memory.delete(k);
    if (memory.size > 20000) memory.clear();
  }
  return keys.map(k => {
    let e = memory.get(k.key);
    if (!e || e.reset <= now) { e = { count: 0, reset: now + k.ttl * 1000 }; memory.set(k.key, e); }
    e.count++;
    return e.count;
  });
}

function deny(res, status, message, extra = {}) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json({ error: { message, ...extra } });
  return false;
}

/**
 * Returns true when the request may continue; otherwise it has already answered.
 * opts: { name, methods: ['POST'], limits: [[count, seconds], …], maxBytes }
 */
export async function guard(req, res, opts) {
  const { name, methods = ['POST'], limits = [], maxBytes = 0 } = opts;

  if (req.method === 'OPTIONS') { res.status(204).end(); return false; }
  if (!methods.includes(req.method)) return deny(res, 405, `Only ${methods.join(', ')} is supported.`);

  const ip = clientIp(req);
  const blocked = String(process.env.BLOCKED_IPS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (blocked.includes(ip)) return deny(res, 403, 'Access denied.');

  if (!originAllowed(req)) return deny(res, 403, 'This API can only be used from the Nexus AI website.');

  const len = parseInt(req.headers?.['content-length'] || '0', 10);
  if (maxBytes && len > maxBytes) return deny(res, 413, 'Request is too large.');

  if (limits.length) {
    const now = Math.floor(Date.now() / 1000);
    const keys = limits.map(([count, sec]) => ({ key: `rl:${name}:${ip}:${sec}:${Math.floor(now / sec)}`, ttl: sec, count, sec }));
    const cfg = redisConfig();
    const counts = (cfg && await hitRedis(cfg, keys)) || hitMemory(keys);
    let worst = null;
    keys.forEach((k, i) => {
      const remaining = k.count - counts[i];
      if (remaining < 0) {
        const retry = k.sec - (now % k.sec);
        if (!worst || retry > worst.retry) worst = { retry, k };
      }
    });
    const first = keys[0];
    res.setHeader('X-RateLimit-Limit', String(first.count));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, first.count - counts[0])));
    if (worst) {
      res.setHeader('Retry-After', String(worst.retry));
      return deny(res, 429, `Too many requests. Please wait ${worst.retry} seconds.`, { retryAfter: worst.retry, rateLimited: true });
    }
  }
  return true;
}

// Is this hostname safe to fetch from the server? (blocks SSRF to internal networks)
export function isPublicHttpUrl(value) {
  let u;
  try { u = new URL(value); } catch (_) { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  if (u.username || u.password) return false;
  if (u.port && !['80', '443', ''].includes(u.port)) return false;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h.includes('.') || /^(localhost|.*\.local|.*\.internal|.*\.localhost|metadata\.google\.internal)$/.test(h)) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224) return false;
  }
  if (h.includes(':')) return false; // raw IPv6 literals
  return true;
}
