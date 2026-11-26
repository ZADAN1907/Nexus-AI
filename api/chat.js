// /api/chat.js
// Proxy to Groq's OpenAI-compatible /chat/completions endpoint.
// The API key stays on the server (Vercel environment variable GROQ_API_KEY).
//
// Request body: { model, messages, temperature, max_tokens, stream (default true),
//                 reasoning: 'low'|'medium'|'high', json: boolean }
// Streaming responses are passed through as Server-Sent Events.
// Non-streaming responses return { content }.
// Protected by rate limiting + origin check (see _lib/guard.js).

import { guard } from './_lib/guard.js';

const LIMITS = [[20, 60], [300, 3600], [1500, 86400]];
const MAX_MESSAGES = 80;
const MAX_TOTAL_CHARS = 26000;   // Groq free tier: 8K tokens per minute per model → keep each request ≈ 7K tokens

const DEFAULT_MODEL = 'openai/gpt-oss-120b';
const FALLBACK_CHAIN = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];
const MODEL_RE = /^[a-zA-Z0-9._\-/:]{2,100}$/;
const BLOCKED_RE = /whisper|tts|guard|safeguard|playai|orpheus|distil-whisper/i;

function buildBody(model, input, withExtras) {
  const body = {
    model,
    messages: input.messages,
    temperature: typeof input.temperature === 'number' ? Math.max(0, Math.min(2, input.temperature)) : 0.7,
    max_completion_tokens: Math.max(16, Math.min(24000, parseInt(input.max_tokens, 10) || 8192)),
    stream: input.stream !== false
  };
  if (withExtras) {
    const effort = ['low', 'medium', 'high'].includes(input.reasoning) ? input.reasoning : 'low';
    if (/gpt-oss/.test(model)) {
      body.reasoning_effort = effort;
      body.include_reasoning = false;
    } else if (/qwen/.test(model)) {
      body.reasoning_format = 'hidden';
    }
    if (input.json) body.response_format = { type: 'json_object' };
  }
  return body;
}

async function callGroq(apiKey, body, signal) {
  return fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal
  });
}

// Keep a request inside a character budget: drop the oldest non-system messages first,
// then shorten the longest messages in the middle (system prompt and newest message are kept).
function fitBudget(messages, maxChars) {
  const msgs = messages.map(m => ({ ...m }));
  let total = msgs.reduce((a, m) => a + m.content.length, 0);
  let lastUser = -1;
  msgs.forEach((m, i) => { if (m.role === 'user') lastUser = i; });
  while (total > maxChars) {
    const i = msgs.findIndex(m => m.role !== 'system');
    if (i === -1 || i >= lastUser) break;   // never drop the newest user turn or what follows it
    lastUser--;
    total -= msgs[i].content.length;
    msgs.splice(i, 1);
  }
  for (let guard = 0; total > maxChars && guard < 30; guard++) {
    let k = 0;
    msgs.forEach((m, i) => { if (m.content.length > msgs[k].content.length) k = i; });
    const c = msgs[k].content;
    const keep = Math.max(1000, c.length - (total - maxChars) - 64);
    if (keep >= c.length - 40) break;
    const head = Math.floor(keep * 0.65);
    const nc = c.slice(0, head) + '\n…[shortened]…\n' + c.slice(c.length - (keep - head));
    total -= c.length - nc.length;
    msgs[k].content = nc;
  }
  return msgs;
}

function friendlyError(status, detail) {
  let msg = '';
  try { msg = JSON.parse(detail)?.error?.message || ''; } catch (_) { msg = String(detail || '').slice(0, 300); }
  if (status === 429) return 'Rate limit reached on the AI provider — please wait a few seconds and try again. ' + (msg ? `(${msg.slice(0, 160)})` : '');
  if (status === 413) return 'The conversation is too long for this model — start a new chat or attach smaller files.';
  if (status === 401) return 'Invalid GROQ_API_KEY on the server.';
  return msg || `AI provider error (HTTP ${status})`;
}

export default async function handler(req, res) {
  if (!(await guard(req, res, { name: 'chat', limits: LIMITS, maxBytes: 1200000 }))) return;
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    res.status(500).json({ error: { message: 'GROQ_API_KEY is not set. Add it in Vercel → Project Settings → Environment Variables.' } });
    return;
  }

  const input = req.body || {};
  if (!Array.isArray(input.messages) || !input.messages.length) {
    res.status(400).json({ error: { message: '"messages" must be a non-empty array.' } });
    return;
  }
  input.messages = input.messages
    .filter(m => m && ['system', 'user', 'assistant'].includes(m.role) && typeof m.content === 'string')
    .slice(-MAX_MESSAGES)
    .map(m => ({ role: m.role, content: m.content.slice(0, 120000) }));
  input.messages = fitBudget(input.messages, MAX_TOTAL_CHARS);
  if (!input.messages.some(m => m.role === 'user')) {
    res.status(400).json({ error: { message: 'A user message is required.' } });
    return;
  }

  const requested = typeof input.model === 'string' && MODEL_RE.test(input.model) && !BLOCKED_RE.test(input.model) ? input.model : DEFAULT_MODEL;
  const chain = [requested, ...FALLBACK_CHAIN.filter(m => m !== requested)];

  const abort = new AbortController();
  req.on?.('close', () => { if (!res.writableEnded) abort.abort(); });

  let groqRes = null;
  let lastStatus = 502;
  let lastDetail = '';
  let shrinks = 0;
  outer:
  for (const model of chain) {
    // first try with reasoning/json extras, then without (older models reject unknown params)
    let extras = true;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        groqRes = await callGroq(apiKey, buildBody(model, input, extras), abort.signal);
      } catch (e) {
        lastStatus = 502; lastDetail = 'Could not reach Groq: ' + (e?.message || 'network error');
        groqRes = null;
        if (!extras) break;
        extras = false;
        continue;
      }
      if (groqRes.ok) break outer;
      lastStatus = groqRes.status;
      try { lastDetail = await groqRes.text(); } catch (_) { lastDetail = ''; }
      groqRes = null;
      if (lastStatus === 400 && extras && /reasoning|response_format|include_reasoning|json/i.test(lastDetail)) { extras = false; continue; } // retry without extras
      if (lastStatus === 413 && shrinks < 2) {
        // too many tokens for one request: shrink the conversation and retry the same model
        shrinks++;
        const total = input.messages.reduce((a, m) => a + m.content.length, 0);
        const m = /Limit (\d+), Requested (\d+)/.exec(lastDetail);
        const ratio = m ? Math.min(0.85, (parseInt(m[1], 10) / parseInt(m[2], 10)) * 0.8) : 0.6;
        input.messages = fitBudget(input.messages, Math.max(5000, Math.floor(total * ratio)));
        input.max_tokens = Math.min(parseInt(input.max_tokens, 10) || 8192, 6000);
        continue;
      }
      break;
    }
    // try the next model only when this one is unavailable / overloaded / unknown
    if (![404, 400, 429, 503, 498, 500].includes(lastStatus) || (lastStatus === 400 && !/model/i.test(lastDetail))) break;
  }

  if (!groqRes) {
    res.status(lastStatus || 502).json({ error: { message: friendlyError(lastStatus, lastDetail) } });
    return;
  }

  if (input.stream === false) {
    const data = await groqRes.json().catch(() => null);
    res.status(200).json({ content: data?.choices?.[0]?.message?.content || '' });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  const reader = groqRes.body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(decoder.decode(value, { stream: true }));
    }
  } catch (e) {
    // client disconnected or upstream aborted
  } finally {
    res.end();
  }
}
