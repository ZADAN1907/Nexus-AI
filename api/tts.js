// /api/tts.js
// Natural neural voices for "read aloud" and voice chat, through Microsoft Azure AI Speech (official API).
// Free tier (F0): 500,000 characters per month. POST { text, voice, rate } → audio/mpeg (MP3, 24 kHz).
// Needs two Vercel environment variables:  AZURE_SPEECH_KEY  and  AZURE_SPEECH_REGION  (e.g. westeurope).
// Without them this answers 503 and the browser uses Nexus' on-device voices (Piper / Kokoro) instead.

import { guard } from './_lib/guard.js';

const escXml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export default async function handler(req, res) {
  if (!(await guard(req, res, { name: 'tts', limits: [[60, 60], [900, 3600], [5000, 86400]], maxBytes: 20000 }))) return;
  const key = process.env.AZURE_SPEECH_KEY;
  const region = String(process.env.AZURE_SPEECH_REGION || '').trim().toLowerCase();
  if (!key || !/^[a-z0-9]+$/.test(region)) {
    res.status(503).json({ error: { message: 'not configured', code: 'no_key' } });
    return;
  }
  const body = req.body || {};
  const text = String(body.text || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
  const voice = /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z]+Neural$/.test(body.voice || '') ? body.voice : 'tr-TR-EmelNeural';
  const rate = Math.max(-50, Math.min(100, Math.round(Number(body.rate) || 0)));
  if (!text) { res.status(400).json({ error: { message: 'No text.' } }); return; }
  const locale = voice.split('-').slice(0, 2).join('-');
  const ssml = `<speak version='1.0' xml:lang='${locale}'><voice name='${voice}'><prosody rate='${rate >= 0 ? '+' : ''}${rate}%'>${escXml(text)}</prosody></voice></speak>`;
  try {
    const r = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': key,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'nexus-ai'
      },
      body: ssml
    });
    if (!r.ok) {
      const msg = r.status === 401 ? 'Invalid AZURE_SPEECH_KEY / region.' : r.status === 429 ? 'Monthly free voice quota used up.' : `Azure ${r.status}`;
      res.status(r.status === 429 ? 429 : 502).json({ error: { message: msg, code: r.status === 401 ? 'bad_key' : 'azure' } });
      return;
    }
    const mp3 = Buffer.from(await r.arrayBuffer());
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(mp3);
  } catch (e) {
    res.status(502).json({ error: { message: 'Voice service unavailable: ' + String(e && e.message || e).slice(0, 200) } });
  }
}
