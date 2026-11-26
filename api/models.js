// /api/models.js
// Returns the chat models currently available on the Groq account, so the
// model picker never offers a model that Groq has retired.
import { guard } from './_lib/guard.js';

const HIDE = /whisper|tts|guard|safeguard|playai|orpheus|prompt-guard|compound|allam/i;

export default async function handler(req, res) {
  if (!(await guard(req, res, { name: 'models', methods: ['GET'], limits: [[20, 60], [200, 3600]] }))) return;
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) { res.status(500).json({ error: { message: 'GROQ_API_KEY is not set.' }, models: [] }); return; }
  try {
    const r = await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${apiKey}` } });
    if (!r.ok) { res.status(r.status).json({ models: [] }); return; }
    const data = await r.json();
    const models = (data?.data || [])
      .filter(m => m && m.id && m.active !== false && !HIDE.test(m.id))
      .map(m => ({ id: m.id, owner: m.owned_by || '', context: m.context_window || null }))
      .sort((a, b) => a.id.localeCompare(b.id));
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400');
    res.status(200).json({ models });
  } catch (e) {
    res.status(502).json({ models: [], error: { message: e?.message || 'network error' } });
  }
}
