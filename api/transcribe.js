// /api/transcribe.js
// Speech → text for voice chat. The browser records a short clip (webm/ogg/mp4) and sends
// { audio: <base64>, mime, lang }. It is transcribed with Groq's free Whisper models
// (the same GROQ_API_KEY as chat). Set GROQ_STT_MODEL in Vercel to override the model.

import { guard } from './_lib/guard.js';

// Whisper sometimes "hears" these phrases in silence or noise (from subtitled videos it was trained on).
const HALLUCINATIONS = /^(altyazı|alt yazı|abone ol|izlediğiniz için teşekkür|teşekkürler\.?$|thank you\.?$|thanks for watching|thank you for watching|please subscribe|subtitles by|untertitel|sous-titres|amara\.org|\.+$|you$)/i;

// A short sample of everyday speech in the language steers Whisper toward natural spelling and punctuation.
const PROMPTS = { tr: 'Merhaba, nasılsın? Teşekkür ederim, sağ ol. Bugün ne yapalım?', en: 'Hello, how are you? Thanks a lot.' };

export default async function handler(req, res) {
  if (!(await guard(req, res, { name: 'transcribe', limits: [[20, 60], [300, 3600], [1500, 86400]], maxBytes: 4000000 }))) return;

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    res.status(500).json({ error: { message: 'GROQ_API_KEY is not set. Add it in Vercel → Project Settings → Environment Variables.' } });
    return;
  }

  const body = req.body || {};
  const b64 = typeof body.audio === 'string' ? body.audio : '';
  if (!b64 || b64.length > 3900000 || !/^[A-Za-z0-9+/=]+$/.test(b64.slice(0, 4000))) {
    res.status(400).json({ error: { message: 'No audio, or the clip is too long.' } });
    return;
  }
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 1200) { res.status(200).json({ text: '' }); return; }

  const mime = /^audio\/[a-z0-9.+-]+/i.test(body.mime || '') ? String(body.mime).split(';')[0] : 'audio/webm';
  const ext = mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac') ? 'm4a' : mime.includes('ogg') ? 'ogg' : mime.includes('wav') ? 'wav' : mime.includes('mpeg') ? 'mp3' : 'webm';
  const lang = /^[a-z]{2}$/.test(body.lang || '') ? body.lang : '';

  const models = [...new Set([process.env.GROQ_STT_MODEL, 'whisper-large-v3', 'whisper-large-v3-turbo'].filter(Boolean))];
  let lastErr = '';
  for (const model of models) {
    try {
      const fd = new FormData();
      fd.append('file', new Blob([buf], { type: mime }), 'speech.' + ext);
      fd.append('model', model);
      fd.append('response_format', 'json');
      fd.append('temperature', '0');
      if (lang) fd.append('language', lang);
      if (PROMPTS[lang]) fd.append('prompt', PROMPTS[lang]);
      const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: fd
      });
      if (!r.ok) {
        lastErr = `${r.status} ${(await r.text()).slice(0, 300)}`;
        if (r.status === 401) break;
        continue;
      }
      const data = await r.json();
      let text = String(data.text || '').replace(/\s+/g, ' ').trim();
      if (HALLUCINATIONS.test(text)) text = '';
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ text, model });
      return;
    } catch (e) {
      lastErr = String(e && e.message || e).slice(0, 200);
    }
  }
  res.status(502).json({ error: { message: 'Speech recognition failed: ' + lastErr } });
}
