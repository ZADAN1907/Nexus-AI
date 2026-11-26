/* Nexus AI — central model registry.
   Every AI model the site can use is described here once: what it does, which languages it speaks, where it runs,
   its size, licence and cost. Engines report their live status (idle → loading → ready / running / error), the
   settings panel shows it, and pick() returns the best available candidates for a task, in fallback order.
   Engines (tts.js, python.js, app.js) load their models lazily and only once; this file never loads a model itself. */
(function () {
    'use strict';
    const PREF_KEY = 'nexusModelPrefs';
    const defs = new Map();
    const state = new Map();
    const listeners = new Set();

    const MODELS = [
        // ------------------------------------------------------------------ language (server, Groq free tier)
        { id: 'llm.gpt-oss-120b', kind: 'llm', name: 'GPT-OSS 120B', caps: ['chat', 'code', 'reasoning', 'tools', 'research'], runtime: 'server', provider: 'Groq', license: 'Apache-2.0', repo: 'https://huggingface.co/openai/gpt-oss-120b', cost: 'Groq ücretsiz katman (dakika başına token sınırı var)', priority: 10 },
        { id: 'llm.gpt-oss-20b', kind: 'llm', name: 'GPT-OSS 20B', caps: ['chat', 'fast'], runtime: 'server', provider: 'Groq', license: 'Apache-2.0', repo: 'https://huggingface.co/openai/gpt-oss-20b', cost: 'Groq ücretsiz katman', priority: 20 },
        { id: 'llm.qwen-vision', kind: 'llm', name: 'Qwen (görsel analiz)', caps: ['vision', 'chat'], runtime: 'server', provider: 'Groq', license: 'Apache-2.0', repo: 'https://huggingface.co/Qwen', cost: 'Groq ücretsiz katman', priority: 30 },
        // ------------------------------------------------------------------ speech (on device)
        { id: 'tts.kokoro', kind: 'tts', name: 'Kokoro 82M', caps: ['tts', 'natural'], langs: ['en'], runtime: 'webgpu', size: '≈330 MB (bir kez)', license: 'Apache-2.0', repo: 'https://github.com/hexgrad/kokoro', cost: 'Ücretsiz, sınırsız (cihazda)', priority: 10 },
        { id: 'tts.piper', kind: 'tts', name: 'Piper (VITS)', caps: ['tts'], langs: ['tr', 'en', 'de', 'fr', 'es', 'it', 'pt', 'ru', 'ar', 'zh', 'ko', 'nl', 'pl', 'uk', 'hi', 'fa', 'vi'], runtime: 'wasm', size: '≈60–115 MB / ses (bir kez)', license: 'MIT (sesler), espeak-ng GPL-3', repo: 'https://github.com/rhasspy/piper', cost: 'Ücretsiz, sınırsız (cihazda)', priority: 20 },
        { id: 'tts.system', kind: 'tts', name: 'Tarayıcı sesi', caps: ['tts'], langs: ['*'], runtime: 'system', size: '—', license: 'İşletim sistemi', cost: 'Ücretsiz', priority: 90 },
        // ------------------------------------------------------------------ images (on device)
        { id: 'image.sd-turbo', kind: 'image', name: 'SD-Turbo', caps: ['text2img', 'img2img', 'edit', 'photo', 'art', 'anime'], runtime: 'webgpu', size: '≈2.5 GB (bir kez)', license: 'Stability AI Community', repo: 'https://huggingface.co/stabilityai/sd-turbo', cost: 'Ücretsiz, sınırsız (cihazda); yıllık geliri 1 milyon $ üzeri ticari kullanım için lisans gerekir', priority: 10 },
        { id: 'image.depth', kind: 'image', name: 'Depth Anything V2 Small', caps: ['depth', 'img2video'], runtime: 'webgpu', size: '≈50 MB (bir kez)', license: 'Apache-2.0', repo: 'https://github.com/DepthAnything/Depth-Anything-V2', cost: 'Ücretsiz, sınırsız (cihazda)', priority: 10 },
        { id: 'image.rmbg', kind: 'image', name: 'MODNet (arka plan silme)', caps: ['rmbg'], runtime: 'webgpu', size: '≈25 MB (bir kez)', license: 'Apache-2.0', repo: 'https://github.com/ZHKKKe/MODNet', cost: 'Ücretsiz, sınırsız (cihazda)', priority: 10 },
        { id: 'image.design', kind: 'image', name: 'Nexus tasarım kiti (Python)', caps: ['text2img', 'graphics', 'text'], runtime: 'wasm', size: '—', license: 'MIT', cost: 'Ücretsiz', priority: 80 },
        // ------------------------------------------------------------------ video (on device)
        { id: 'video.cinematic', kind: 'video', name: 'AI sahneler + sinematik kurgu', caps: ['text2video', 'img2video'], runtime: 'webgpu', size: '—', license: 'MIT', cost: 'Ücretsiz, sınırsız (cihazda)', priority: 10 },
        { id: 'video.parallax', kind: 'video', name: '2.5D derinlik hareketi', caps: ['img2video', 'motion'], runtime: 'webgpu', size: '≈50 MB', license: 'Apache-2.0', cost: 'Ücretsiz, sınırsız (cihazda)', priority: 20 },
        { id: 'video.animate', kind: 'video', name: 'Hareketli grafik (Python)', caps: ['text2video', 'motion-graphics'], runtime: 'wasm', size: '—', license: 'MIT', cost: 'Ücretsiz', priority: 80 }
    ];

    function prefs() { try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch (e) { return {}; } }
    function setPref(kind, id) { const p = prefs(); if (id) p[kind] = id; else delete p[kind]; try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch (e) { } emit(); }

    function register(def) { defs.set(def.id, Object.assign({ priority: 50, langs: ['*'], caps: [] }, def)); if (!state.has(def.id)) state.set(def.id, { state: 'idle' }); emit(); }
    function setStatus(id, s, info) {
        if (!defs.has(id)) return;
        const prev = state.get(id) || {};
        const next = { state: s, info: info == null ? '' : String(info), at: Date.now(), runs: (prev.runs || 0) + (s === 'ready' && prev.state === 'running' ? 1 : 0), errors: (prev.errors || 0) + (s === 'error' ? 1 : 0) };
        if (s === 'running') next.started = Date.now(); else if (prev.started && s === 'ready') next.lastMs = Date.now() - prev.started;
        if (s !== 'running' && prev.lastMs && next.lastMs == null) next.lastMs = prev.lastMs;
        state.set(id, next);
        emit();
    }
    function emit() { listeners.forEach(fn => { try { fn(); } catch (e) { } }); }

    // best candidates for a task, in fallback order (user's choice first, then by priority; broken ones last)
    function pick(kind, need = {}) {
        const pref = prefs()[kind];
        return [...defs.values()]
            .filter(d => d.kind === kind && (!need.cap || d.caps.includes(need.cap)) && (!need.lang || d.langs.includes('*') || d.langs.includes(need.lang)))
            .sort((a, b) => (b.id === pref) - (a.id === pref) || ((state.get(a.id) || {}).state === 'unavailable') - ((state.get(b.id) || {}).state === 'unavailable') || a.priority - b.priority);
    }

    const LABEL = { idle: 'beklemede', loading: 'yükleniyor', ready: 'hazır', running: 'çalışıyor', error: 'hata', unavailable: 'bu cihazda yok' };
    const KIND = { llm: 'Dil modelleri', tts: 'Ses', image: 'Görsel', video: 'Video' };
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    function renderPanel(el) {
        if (!el) return;
        const groups = {};
        defs.forEach(d => (groups[d.kind] = groups[d.kind] || []).push(d));
        el.innerHTML = Object.keys(KIND).filter(k => groups[k]).map(k => `<div class="mdl-group"><div class="mdl-kind">${KIND[k]}</div>` + groups[k].sort((a, b) => a.priority - b.priority).map(d => {
            const s = state.get(d.id) || { state: 'idle' };
            return `<div class="mdl-row" title="${esc(d.cost)}"><span class="mdl-dot st-${s.state}"></span><div class="mdl-main"><div class="mdl-name">${esc(d.name)} <span class="mdl-rt">${esc(d.runtime === 'server' ? d.provider : d.runtime === 'system' ? 'sistem' : 'cihazda · ' + d.runtime)}</span></div>` +
                `<div class="mdl-meta">${esc(LABEL[s.state] || s.state)}${s.info ? ' · ' + esc(s.info) : ''}${s.lastMs ? ' · ' + (s.lastMs / 1000).toFixed(1) + ' sn' : ''} · ${esc(d.size || '')} · ${d.repo ? `<a href="${esc(d.repo)}" target="_blank" rel="noopener">${esc(d.license)}</a>` : esc(d.license)}</div></div></div>`;
        }).join('') + '</div>').join('');
    }

    MODELS.forEach(register);
    window.NexusModels = {
        register, setStatus, pick, prefs, setPref, renderPanel,
        status: id => Object.assign({}, state.get(id) || { state: 'idle' }),
        list: kind => [...defs.values()].filter(d => !kind || d.kind === kind),
        on: fn => { listeners.add(fn); return () => listeners.delete(fn); }
    };

    // ------------------------------------------------------------------ action log (agent transparency)
    const LOG_KEY = 'nexusActionLog';
    function readLog() { try { const a = JSON.parse(localStorage.getItem(LOG_KEY)); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
    window.NexusLog = {
        add(tool, summary, status) {
            const a = readLog();
            a.push({ t: Date.now(), tool: String(tool).slice(0, 24), s: String(summary || '').replace(/\s+/g, ' ').slice(0, 160), st: status || 'ok' });
            try { localStorage.setItem(LOG_KEY, JSON.stringify(a.slice(-200))); } catch (e) { }
        },
        list: readLog,
        clear() { try { localStorage.removeItem(LOG_KEY); } catch (e) { } }
    };
})();
