// /api/vision.js
// Image understanding. The frontend sends a Gemini-shaped request
// ({ contents: [{ parts: [{ inline_data }, { text }] }], language }) and expects
// a Gemini-shaped answer ({ candidates: [{ content: { parts: [{ text }] } }] }).
// The request is translated to Groq's OpenAI-compatible multimodal format.
// Set GROQ_VISION_MODEL in Vercel to override the model list below.

import { guard } from './_lib/guard.js';

export default async function handler(req, res) {
  if (!(await guard(req, res, { name: 'vision', limits: [[8, 60], [80, 3600], [300, 86400]], maxBytes: 9000000 }))) return;

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    res.status(500).json({
      error: { message: 'GROQ_API_KEY ortam değişkeni ayarlanmamış. Vercel > Project Settings > Environment Variables kısmından ekleyin.' }
    });
    return;
  }

  const body = req.body;
  const parts = body?.contents?.[0]?.parts;
  if (!Array.isArray(parts)) {
    res.status(400).json({ error: { message: 'Geçersiz istek gövdesi (contents[0].parts bekleniyordu).' } });
    return;
  }

  const imagePart = parts.find(p => p?.inline_data?.data);
  const textPart = parts.find(p => typeof p?.text === 'string');

  if (!imagePart) {
    res.status(400).json({ error: { message: 'Görsel verisi bulunamadı (inline_data.data bekleniyordu).' } });
    return;
  }

  const mimeType = /^image\/(png|jpe?g|webp|gif)$/i.test(imagePart.inline_data.mime_type || '') ? imagePart.inline_data.mime_type : 'image/jpeg';
  const base64 = String(imagePart.inline_data.data);
  if (base64.length > 8000000 || !/^[A-Za-z0-9+/=\s]+$/.test(base64.slice(0, 2000))) {
    res.status(413).json({ error: { message: 'Image is too large or invalid.' } });
    return;
  }
  const language = typeof body.language === 'string' ? body.language.slice(0, 40) : 'English';
  const promptText = (textPart?.text ? String(textPart.text).slice(0, 4000) : null) || `Analyse this image in detail. Write the answer in ${language}.`;

  // Vision-capable Groq models, tried in order (Groq retires models often).
  const VISION_MODELS = [...new Set([
    process.env.GROQ_VISION_MODEL,
    'qwen/qwen3.8-27b',
    'qwen/qwen3.6-27b',
    'meta-llama/llama-4-maverick-17b-128e-instruct',
    'meta-llama/llama-4-scout-17b-16e-instruct'
  ].filter(Boolean))];

  const groqBody = {
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: promptText },
          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } }
        ]
      }
    ],
    temperature: 0.4,
    max_completion_tokens: 2048
  };

  let lastErr = null;

  for (const model of VISION_MODELS) {
    let groqRes;
    try {
      groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({ ...groqBody, model, ...(/qwen/.test(model) ? { reasoning_format: 'hidden' } : {}) })
      });
    } catch (e) {
      lastErr = "Groq API'ye ulaşılamadı: " + (e?.message || 'ağ hatası');
      continue;
    }

    if (!groqRes.ok) {
      let detail = '';
      try { detail = (await groqRes.json())?.error?.message || ''; } catch (_) {}
      lastErr = `Groq görsel analizi başarısız (${model}, HTTP ${groqRes.status})${detail ? ': ' + detail : ''}`;
      // Model kaldırılmış/geçersizse ya da aşırı yüklüyse sıradaki modele geç.
      if ([400, 404, 429, 503].includes(groqRes.status)) continue;
      break;
    }

    const data = await groqRes.json().catch(() => null);
    const text = String(data?.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    if (!text) {
      lastErr = `Groq boş yanıt döndürdü (${model}).`;
      continue;
    }

    // Frontend'in beklediği Gemini-şekilli cevap.
    res.status(200).json({
      candidates: [
        { content: { parts: [{ text }] } }
      ]
    });
    return;
  }

  res.status(502).json({
    error: { message: lastErr || 'Görsel analiz edilemedi.' }
  });
}
