/* Nexus AI — Python in the browser: run results under code blocks + a real Python terminal. */
(function () {
    'use strict';
    const I18N = window.NexusI18n;
    const t = (k, ...a) => I18N.t(k, ...a);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const WORKER_URL = 'assets/js/pyworker.js?v=5.2';

    // ------------------------------------------------------------ anti-spam (sliding window, survives reloads)
    const RATE_KEY = 'nexus_rate';
    const memRate = {};
    function rateStore() { try { return JSON.parse(localStorage.getItem(RATE_KEY) || '{}'); } catch (e) { return memRate; } }
    function rateSave(st) { try { localStorage.setItem(RATE_KEY, JSON.stringify(st)); } catch (e) { Object.assign(memRate, st); } }
    const NexusRate = {
        // seconds to wait before `key` may be used again (0 = allowed)
        check(key, max, windowSec) {
            const now = Date.now();
            const list = (rateStore()[key] || []).filter(ts => now - ts < windowSec * 1000);
            return list.length < max ? 0 : Math.max(1, Math.ceil((list[0] + windowSec * 1000 - now) / 1000));
        },
        hit(key, windowSec) {
            const st = rateStore(); const now = Date.now();
            st[key] = (st[key] || []).filter(ts => now - ts < (windowSec || 3600) * 1000).concat(now).slice(-200);
            rateSave(st);
        },
        take(key, max, windowSec) { const w = this.check(key, max, windowSec); if (!w) this.hit(key, windowSec); return w; }
    };
    window.NexusRate = NexusRate;

    // ------------------------------------------------------------ worker
    let worker = null;
    let readyPromise = null;
    let isReady = false;
    let version = '';
    let seq = 0;
    const jobs = new Map();
    const statusListeners = new Set();
    let queue = Promise.resolve();
    let generation = 0;

    // ------------------------------------------------------------ video encoding (page side)
    // Python sends RGBA frames; the page encodes them with WebCodecs (hardware) and muxes MP4 with Mediabunny.
    const MEDIABUNNY_URL = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.1/+esm';
    let mbPromise = null;
    const encoders = new Map();
    let encSeq = 0;
    function loadMb() { if (!mbPromise) { mbPromise = import(MEDIABUNNY_URL); mbPromise.catch(() => { mbPromise = null; }); } return mbPromise; }

    async function pickAudioCodec(format, numberOfChannels, sampleRate) {
        if (typeof AudioEncoder === 'undefined') return null;
        const supported = format.getSupportedAudioCodecs ? format.getSupportedAudioCodecs() : ['aac'];
        for (const [c, codec] of [['aac', 'mp4a.40.2'], ['opus', 'opus']]) {
            if (!supported.includes(c)) continue;
            try {
                const r = await AudioEncoder.isConfigSupported({ codec, sampleRate, numberOfChannels, bitrate: 128000 });
                if (r && r.supported) return c;
            } catch (e) { }
        }
        return null;
    }

    // On-device AI images (SD-Turbo on WebGPU) — free and unlimited. The model runs in its own worker
    // (no page freezes) and the worker is closed after a few idle minutes, which frees all its RAM/VRAM.
    const AIWORKER_URL = new URL('assets/js/aiworker.js?v=5.4', location.href).href;
    const AI_IDLE_MS = 3 * 60 * 1000;
    let aiW = null, aiSeq = 0, aiIdle = 0;
    const aiJobs = new Map();
    function aiWorker() {
        if (!aiW) {
            aiW = new Worker(AIWORKER_URL, { type: 'module', name: 'nexus-ai-image' });
            aiW.onmessage = e => {
                const { id, progress, result, error } = e.data || {};
                const j = aiJobs.get(id); if (!j) return;
                if (progress != null) { j.progress && j.progress(progress); return; }
                aiJobs.delete(id);
                error ? j.reject(new Error(error)) : j.resolve(result);
                scheduleAiIdle();
            };
            aiW.onerror = e => { const err = new Error('AI worker: ' + (e.message || 'failed')); aiJobs.forEach(j => j.reject(err)); aiJobs.clear(); try { aiW.terminate(); } catch (x) { } aiW = null; };
        }
        clearTimeout(aiIdle);
        return aiW;
    }
    function scheduleAiIdle() {
        clearTimeout(aiIdle);
        aiIdle = setTimeout(() => { if (aiW && !aiJobs.size) { aiW.terminate(); aiW = null; } }, AI_IDLE_MS);
    }
    function aiCall(op, args, progress) {
        return new Promise((resolve, reject) => {
            const id = ++aiSeq;
            aiJobs.set(id, { resolve, reject, progress });
            aiWorker().postMessage({ id, op, args });
        });
    }
    const aiAllowed = () => { try { return (JSON.parse(localStorage.getItem('nexusAgentPerms')) || {}).ai !== false; } catch (e) { return true; } };
    const mstat = (id, st, info) => { try { window.NexusModels && window.NexusModels.setStatus(id, st, info); } catch (e) { } };
    const log = (tool, text, st) => { try { window.NexusLog && window.NexusLog.add(tool, text, st); } catch (e) { } };

    // Small vision models (depth / background removal) in their own worker. A failed WebGPU run can leave the
    // GPU context unusable, so on failure the worker is restarted once on WASM (CPU).
    const VISION_URL = new URL('assets/js/visionworker.js?v=5.4', location.href).href;
    let visW = null, visCpu = false, visSeq = 0, visIdle = 0;
    const visJobs = new Map();
    function visWorker() {
        if (!visW) {
            visW = new Worker(VISION_URL, { type: 'module', name: 'nexus-vision' });
            visW.onmessage = e => {
                const { id, progress, result, error } = e.data || {};
                const j = visJobs.get(id); if (!j) return;
                if (progress != null) { j.progress && j.progress(progress); return; }
                visJobs.delete(id); error ? j.reject(new Error(error)) : j.resolve(result);
                clearTimeout(visIdle); visIdle = setTimeout(() => { if (visW && !visJobs.size) { visW.terminate(); visW = null; } }, AI_IDLE_MS);
            };
            visW.onerror = e => { visJobs.forEach(j => j.reject(new Error('vision worker: ' + (e.message || 'failed')))); visJobs.clear(); try { visW.terminate(); } catch (x) { } visW = null; };
        }
        return visW;
    }
    function visionOnce(op, bytes, progress) {
        return new Promise((resolve, reject) => { const id = ++visSeq; visJobs.set(id, { resolve, reject, progress }); visWorker().postMessage({ id, op, args: { bytes: bytes.slice(0), cpu: visCpu } }); });
    }
    async function visionCall(op, bytes, progress) {
        try { return await visionOnce(op, bytes, progress); }
        catch (e) {
            if (visCpu) throw e;
            visCpu = true; try { visW && visW.terminate(); } catch (x) { } visW = null;
            return visionOnce(op, bytes, progress);
        }
    }

    let cloudP = null;
    const cloudImageEnabled = () => cloudP || (cloudP = fetch('/api/image').then(r => r.ok ? r.json() : {}).then(j => {
        const on = !!j.enabled;
        if (window.NexusModels) { window.NexusModels.register({ id: 'image.cloud', kind: 'image', name: 'FLUX.1 schnell (bulut yedeği)', caps: ['text2img'], runtime: 'server', provider: 'Cloudflare', size: '—', license: 'Apache-2.0', repo: 'https://huggingface.co/black-forest-labs/FLUX.1-schnell', cost: 'Paylaşılan ücretsiz kota: günde 10.000 nöron (≈170 görsel), sadece WebGPU olmayan cihazlar için', priority: 40 }); window.NexusModels.setStatus('image.cloud', on ? 'idle' : 'unavailable', on ? '' : 'yapılandırılmamış'); }
        return on;
    }).catch(() => false));
    // Phones, tablets and low-memory computers never download the 2.4 GB on-device image model (it runs out of
    // memory and the page crashes); they use the free Pollinations service instead.
    const isLightDevice = () => {
        const ua = navigator.userAgent || '';
        const mobile = (navigator.userAgentData && navigator.userAgentData.mobile) || /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
        const lowMem = navigator.deviceMemory && navigator.deviceMemory < 6;
        let forced = false; try { forced = localStorage.getItem('nexusForceLight') === '1'; } catch (e) { }
        return !!(mobile || lowMem || forced);
    };
    window.NexusLightDevice = isLightDevice;
    let aiSupported = null;
    const aiCanRun = () => aiSupported || (aiSupported = (async () => {
        if (isLightDevice()) return false;
        try { if (!navigator.gpu) return false; const a = await navigator.gpu.requestAdapter(); return !!a && a.limits.maxBufferSize >= 512 * 1024 * 1024; } catch (e) { return false; }
    })());

    // Free cloud images (Pollinations, no key): the request goes from the visitor's own browser, so the anonymous
    // limit (Nov 2026: one picture per 45 s per IP) is per visitor, not shared by everyone. Requests are spaced,
    // the wait survives a page reload, and a "free limit" answer is retried after the time the service names.
    const POLL_GAP_MS = 46000;
    let pollLast = 0, pollChain = Promise.resolve();
    try { pollLast = +localStorage.getItem('nexusPollLast') || 0; } catch (e) { }
    const pollMark = t => { pollLast = t; try { localStorage.setItem('nexusPollLast', String(t)); } catch (e) { } };
    function pollinations(prompt, width, height, seed, progress) {
        const job = pollChain.then(async () => {
            const sc = Math.min(1, 1024 / Math.max(width, height)) * Math.max(1, 1024 / Math.max(width, height));
            const W = Math.round(width * sc / 16) * 16, H = Math.round(height * sc / 16) * 16;
            const extra = Math.round(H * 0.07 / 16) * 16 || 16;     // a strip at the bottom holds the service's mark; cut off below
            const sd = seed == null ? Math.floor(Math.random() * 1e9) : seed;
            const url = 'https://image.pollinations.ai/prompt/' + encodeURIComponent(String(prompt).slice(0, 900)) + `?width=${W}&height=${H + extra}&seed=${sd}&nologo=true&model=flux`;
            for (let attempt = 0; attempt < 5; attempt++) {
                let wait = pollLast + POLL_GAP_MS - Date.now();
                while (wait > 0) { progress && progress('Sırada… ' + Math.ceil(wait / 1000) + ' sn'); await new Promise(r => setTimeout(r, Math.min(1000, wait))); wait = pollLast + POLL_GAP_MS - Date.now(); }
                pollMark(Date.now());
                progress && progress('AI görsel oluşturuluyor…');
                const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 90000);
                let r;
                try { r = await fetch(url, { signal: ctl.signal }); } catch (e) { clearTimeout(tm); if (attempt === 4) throw new Error('cloud image timed out'); pollMark(Date.now() - POLL_GAP_MS + 3000); continue; }
                clearTimeout(tm);
                if (r.status === 402 || r.status === 429) {   // free limit: wait exactly as long as the service asks
                    const txt = await r.text().catch(() => '');
                    const m = /retry after (\d+)\s*s/i.exec(txt);
                    pollMark(Date.now() - POLL_GAP_MS + (m ? (+m[1] + 2) * 1000 : POLL_GAP_MS));
                    continue;
                }
                if (r.status >= 500) { pollMark(Date.now() - POLL_GAP_MS + 5000); continue; }
                if (!r.ok) throw new Error('cloud image HTTP ' + r.status);
                const blob = await r.blob();
                if (!/^image\//.test(blob.type || 'image/')) throw new Error('cloud image: not an image');
                const bmp = await createImageBitmap(blob);
                const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = Math.max(1, Math.round(bmp.height * H / (H + extra)));
                cv.getContext('2d').drawImage(bmp, 0, 0); bmp.close && bmp.close();
                const out = await new Promise(res => cv.toBlob(res, 'image/jpeg', 0.93));
                return out.arrayBuffer();
            }
            throw new Error('cloud image is busy, try again in a minute');
        });
        pollChain = job.catch(() => { });
        return job;
    }
    if (window.NexusModels) window.NexusModels.register({ id: 'image.pollinations', kind: 'image', name: 'Pollinations FLUX (telefon / zayıf cihaz)', caps: ['text2img'], runtime: 'server', provider: 'Pollinations', size: '—', license: 'Hizmet koşulları', repo: 'https://pollinations.ai', cost: 'Ücretsiz, anahtarsız; ziyaretçi başına 45 sn\'de 1 görsel', priority: 30 });

    const RPC = {
        async ai_supported() { return aiAllowed() && aiCanRun(); },
        async ai_image({ prompt, width, height, seed, init, strength }, progress) {
            if (!aiAllowed()) throw new Error('AI_IMAGE_UNSUPPORTED: on-device AI models are disabled by the user (WebGPU off)');
            if (!(await aiCanRun())) {
                mstat('image.sd-turbo', 'unavailable', isLightDevice() ? 'telefon / zayıf cihaz' : 'WebGPU yok');
                if (init) {
                    // phones / no WebGPU: "look at" the reference with the vision model, then draw the new picture from
                    // the request + that description (free cloud FLUX) — keeps product, colours and style close.
                    progress && progress(LANGTR() ? 'Referans görsel inceleniyor…' : 'Studying the reference image…');
                    const desc = await describeReference(init).catch(() => '');
                    if (desc) prompt = `${prompt}. Match the reference image closely: ${desc}`.slice(0, 1400);
                }
                try {
                    mstat('image.pollinations', 'running');
                    const buf = await pollinations(prompt, width, height, seed, t => { mstat('image.pollinations', 'running', t); progress && progress(t); });
                    mstat('image.pollinations', 'ready'); log('ai_image', 'Bulut görsel (Pollinations): ' + prompt, 'ok');
                    return { result: buf, transfer: [buf] };
                } catch (e) { mstat('image.pollinations', 'error', e.message); if (!(await cloudImageEnabled())) throw new Error('AI_IMAGE_CLOUD_FAILED: ' + e.message); }
                if (await cloudImageEnabled()) {
                    mstat('image.cloud', 'running');
                    progress && progress('AI görsel (bulut) oluşturuluyor…');
                    try {
                        const r = await fetch('/api/image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, seed }) });
                        const j = await r.json().catch(() => ({}));
                        if (!r.ok || !j.image) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status));
                        const bin = atob(j.image); const u8 = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k++) u8[k] = bin.charCodeAt(k);
                        mstat('image.cloud', 'ready'); log('ai_image', 'Bulut görsel: ' + prompt, 'ok');
                        return { result: u8.buffer, transfer: [u8.buffer] };
                    } catch (e) { mstat('image.cloud', 'error', e.message); throw new Error('AI_IMAGE_UNSUPPORTED: no WebGPU, cloud fallback failed: ' + e.message); }
                }
                throw new Error('AI_IMAGE_UNSUPPORTED: no WebGPU');
            }
            mstat('image.sd-turbo', 'running', init ? 'düzenleme' : 'üretim');
            try {
                const bytes = await aiCall('generate', { prompt, width, height, seed, init: init || null, strength }, t => { mstat('image.sd-turbo', 'running', t); progress && progress(t); });
                mstat('image.sd-turbo', 'ready'); log('ai_image', (init ? 'Düzenleme: ' : 'Görsel: ') + prompt, 'ok');
                return { result: bytes, transfer: [bytes] };
            } catch (e) { mstat('image.sd-turbo', 'error', e.message); log('ai_image', prompt + ' → ' + e.message, 'error'); throw e; }
        },
        async vision({ op, bytes }, progress) {
            if (!aiAllowed()) throw new Error('on-device AI models are disabled by the user');
            const mid = op === 'depth' ? 'image.depth' : 'image.rmbg';
            mstat(mid, 'running');
            try {
                const r = await visionCall(op, bytes, t => { mstat(mid, 'loading', t); progress && progress((op === 'depth' ? 'Derinlik modeli ' : 'Arka plan modeli ') + t); });
                mstat(mid, 'ready', r.device); log(op, op === 'depth' ? 'Derinlik haritası' : 'Arka plan silme', 'ok');
                return { result: r.png, transfer: [r.png] };
            } catch (e) { mstat(mid, 'error', e.message); throw e; }
        },
        async tts({ text, lang, gender, speed, style }, progress) {
            if (!aiAllowed()) throw new Error('on-device AI models are disabled by the user');
            if (!window.NexusTTS) throw new Error('speech engine not loaded');
            progress && progress('Seslendirme hazırlanıyor');
            const r = await window.NexusTTS.synth(text, Object.assign({ fallbackLang: document.documentElement.lang }, lang ? { lang } : {}, gender ? { gender } : {}, speed ? { speed } : {}, style ? { style } : {}));
            log('speech', 'Seslendirme (' + r.lang + ', ' + r.voice + ', ' + r.seconds.toFixed(1) + ' sn)', 'ok');
            return { result: { wav: r.wav, voice: r.voice, lang: r.lang, seconds: r.seconds }, transfer: [r.wav] };
        },
        async video_open({ id: wantId, w, h, fps, name, channels, sampleRate }) {
            if (typeof VideoEncoder === 'undefined') return -1;
            const M = await loadMb();
            const pick = async Fmt => {
                const format = new Fmt();
                const codec = await M.getFirstEncodableVideoCodec(format.getSupportedVideoCodecs(), { width: w, height: h });
                return codec ? { format, codec } : null;
            };
            let ext = 'mp4';
            let p = await pick(M.Mp4OutputFormat);
            if (!p && M.WebMOutputFormat) { p = await pick(M.WebMOutputFormat); ext = 'webm'; }
            if (!p) return -1;
            const canvas = document.createElement('canvas');
            canvas.width = w; canvas.height = h;
            const ctx = canvas.getContext('2d');
            const output = new M.Output({ format: p.format, target: new M.BufferTarget() });
            const quality = M.Quality ? new M.Quality('high') : M.QUALITY_HIGH;
            const source = new M.CanvasSource(canvas, { codec: p.codec, quality });
            output.addVideoTrack(source, { frameRate: fps });
            let audioSrc = null, abuf = null;
            if (channels && channels.length && sampleRate) {
                const acodec = await pickAudioCodec(p.format, Math.min(2, channels.length), sampleRate);
                if (acodec && M.AudioBufferSource) {
                    try {
                        const n = Math.min(2, channels.length);
                        abuf = new AudioBuffer({ length: channels[0].length, numberOfChannels: n, sampleRate });
                        for (let i = 0; i < n; i++) abuf.copyToChannel(channels[i], i);
                        audioSrc = new M.AudioBufferSource({ codec: acodec, quality });
                        output.addAudioTrack(audioSrc);
                    } catch (e) { audioSrc = null; }
                }
            }
            await output.start();
            if (audioSrc) await audioSrc.add(abuf);
            const id = wantId || ++encSeq;
            const base = String(name || 'video').split('/').pop().replace(/\.[a-z0-9]+$/i, '').replace(/[^\w.\- çğıöşüÇĞİÖŞÜ]+/g, '_') || 'video';
            encoders.set(id, { output, source, ctx, w, h, fps, n: 0, name: base + '.' + ext, audio: !!audioSrc });
            return id;
        },
        async video_frame({ id, buf }) {
            const e = encoders.get(id);
            if (!e) throw new Error('video is closed');
            e.ctx.putImageData(new ImageData(new Uint8ClampedArray(buf), e.w, e.h), 0, 0);
            await e.source.add(e.n / e.fps, 1 / e.fps, e.n % (e.fps * 2) === 0 ? { keyFrame: true } : undefined);
            e.n++;
            return true;
        },
        async video_close({ id }) {
            const e = encoders.get(id);
            if (!e) return null;
            encoders.delete(id);
            await e.output.finalize();
            const bytes = e.output.target.buffer;
            return { result: { name: e.name, bytes, audio: e.audio }, transfer: [bytes] };
        }
    };

    // Same image engine the chat uses, for slides and Word reports: SD-Turbo on capable computers, free cloud FLUX on phones.
    const LANGTR = () => !!(window.NexusI18n && window.NexusI18n.LANG && window.NexusI18n.LANG.base === 'tr');
    async function describeReference(bytes) {
        const blob = new Blob([bytes instanceof ArrayBuffer ? bytes : (bytes.buffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes)]);
        const bmp = await createImageBitmap(blob);
        const k = Math.min(1, 768 / Math.max(bmp.width, bmp.height));
        const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
        cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
        const b64 = cv.toDataURL('image/jpeg', 0.85).split(',')[1];
        const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 30000);
        try {
            const r = await fetch('/api/vision', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language: 'English', contents: [{ parts: [{ inline_data: { mime_type: 'image/jpeg', data: b64 } }, { text: 'Describe this reference image for an AI image generator, in English, 50-90 words, no intro: the main subject with its exact shape, materials, colours and distinctive details (logos/labels described, not quoted), the art or photo style, lighting, camera angle, composition and background.' }] }] }) });
            const j = await r.json();
            const txt = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts && j.candidates[0].content.parts[0] && j.candidates[0].content.parts[0].text;
            return String(txt || '').replace(/\s+/g, ' ').trim().slice(0, 700);
        } finally { clearTimeout(timer); }
    }
    window.NexusAIImage = {
        enabled: () => aiAllowed(),
        light: isLightDevice,
        async generate(prompt, w, h, seed, progress) {
            let W = w, H = h;
            if (await aiCanRun()) { const s = Math.min(1, 768 / Math.max(w, h)); W = Math.max(256, Math.round(w * s / 64) * 64); H = Math.max(256, Math.round(h * s / 64) * 64); }
            const r = await RPC.ai_image({ prompt, width: W, height: H, seed: seed == null ? null : seed, init: null }, progress);
            return r.result;
        }
    };

    let rpcChain = Promise.resolve();
    // video frames must stay in order; AI image jobs are queued inside the generator itself
    function handleRpc(msg) {
        if (msg.method === 'ai_image' || msg.method === 'ai_supported' || msg.method === 'vision' || msg.method === 'tts') return runRpc(msg);
        rpcChain = rpcChain.then(() => runRpc(msg)); return rpcChain;
    }
    async function runRpc(msg) {
        const target = worker;
        try {
            const fn = RPC[msg.method];
            if (!fn) throw new Error('unknown rpc ' + msg.method);
            const progress = text => { const j = msg.id != null ? jobs.get(msg.id) : null; if (j && j.onStatus) j.onStatus(text); };
            let res = await fn(msg.args || {}, progress);
            let transfer = [];
            if (res && res.transfer) { transfer = res.transfer; res = res.result; }
            if (target && target === worker) target.postMessage({ type: 'rpcResult', rid: msg.rid, result: res }, transfer);
        } catch (e) {
            if (target && target === worker) target.postMessage({ type: 'rpcResult', rid: msg.rid, error: String(e && e.message || e) });
        }
    }

    function broadcast(text) { statusListeners.forEach(fn => { try { fn(text); } catch (e) { } }); }

    function boot() {
        if (worker) return readyPromise;
        worker = new Worker(WORKER_URL);
        readyPromise = new Promise((resolve, reject) => {
            worker.onmessage = ev => onMessage(ev.data, resolve, reject);
            worker.onerror = e => { reject(new Error(e.message || 'Python worker error')); };
        });
        readyPromise.catch(() => { });
        worker.postMessage({ type: 'init' });
        return readyPromise;
    }

    function onMessage(msg, resolveReady, rejectReady) {
        const job = msg.id != null ? jobs.get(msg.id) : null;
        switch (msg.type) {
            case 'ready': isReady = true; version = msg.version; broadcast(''); resolveReady(); break;
            case 'fatal': rejectReady(new Error(msg.error)); broadcast(t('pyFailed')); break;
            case 'status': if (job && job.onStatus) job.onStatus(msg.text); else broadcast(msg.text); break;
            case 'stdout': case 'stderr': if (job && job.onOut) job.onOut(msg.text, msg.type === 'stderr'); break;
            case 'done': if (job) { jobs.delete(msg.id); job.resolve({ files: msg.files || [], repr: msg.repr, ms: msg.ms }); } break;
            case 'error': if (job) { jobs.delete(msg.id); job.reject(Object.assign(new Error(msg.error), { python: true, ms: msg.ms })); } break;
            case 'complete': if (job) { jobs.delete(msg.id); job.resolve(msg.ok); } break;
            case 'rpc': handleRpc(msg); break;
        }
    }

    function send(payload, handlers = {}) {
        const id = ++seq;
        return new Promise((resolve, reject) => {
            jobs.set(id, Object.assign({ resolve, reject }, handlers));
            worker.postMessage(Object.assign({ id }, payload));
        });
    }

    // runs are queued: one Python program at a time
    function run(code, opts = {}) {
        const gen = generation;
        const p = queue.then(async () => {
            if (gen !== generation) throw Object.assign(new Error(t('pyStopped')), { stopped: true });
            boot();
            if (!isReady && opts.onStatus) opts.onStatus(t('pyLoading'));
            await readyPromise;
            return send({ type: 'run', code, mode: opts.mode || 'chat', sid: opts.sid, lang: opts.lang || 'python' }, { onOut: opts.onOut, onStatus: opts.onStatus });
        });
        queue = p.catch(() => { });
        return p;
    }

    // Put the user's attached files into a chat session's working folder.
    async function putFiles(sid, list) {
        if (!list || !list.length) return;
        boot();
        await readyPromise;
        const files = [];
        for (const f of list) { try { files.push({ name: f.name, data: await f.arrayBuffer() }); } catch (e) { } }
        return send({ type: 'put', sid, files });
    }

    async function isComplete(code) {
        boot();
        await readyPromise;
        return send({ type: 'complete', code });
    }

    async function pip(packages, opts = {}) {
        boot();
        await readyPromise;
        return send({ type: 'pip', packages }, opts);
    }

    // Stop = terminate the worker (the only reliable way to interrupt WebAssembly), then start fresh lazily.
    function stop() {
        if (!worker) return;
        worker.terminate();
        worker = null; readyPromise = null; isReady = false; generation++;
        jobs.forEach(j => j.reject(Object.assign(new Error(t('pyStopped')), { stopped: true })));
        jobs.clear();
        encoders.clear();
        queue = Promise.resolve();
        broadcast('');
    }

    // ------------------------------------------------------------ media rendering
    function fileUrl(f) { if (!f.url) f.url = URL.createObjectURL(new Blob([f.data], { type: f.mime })); return f.url; }
    function downloadFile(f) {
        const a = document.createElement('a');
        a.href = fileUrl(f); a.download = f.name.split('/').pop();
        document.body.appendChild(a); a.click(); a.remove();
    }
    function sizeStr(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }

    // full-screen image viewer
    function lightbox(f) {
        const I = (n, z) => (window.ico ? window.ico(n, z) : '');
        const lb = document.createElement('div');
        lb.className = 'pm-lightbox';
        lb.innerHTML = `<img src="${fileUrl(f)}" alt=""><div class="pm-lb-tools"><button type="button" class="pm-btn" data-act="dl" title="${esc(t('download'))}">${I('download', 18)}</button><button type="button" class="pm-btn" data-act="close" title="${esc(t('close'))}">${I('x', 18)}</button></div>`;
        const close = () => { lb.remove(); document.removeEventListener('keydown', onKey); };
        const onKey = e => { if (e.key === 'Escape') close(); };
        lb.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b && b.dataset.act === 'dl') { downloadFile(f); return; } if (!e.target.closest('img')) close(); else if (b) close(); });
        lb.querySelector('[data-act="close"]').addEventListener('click', close);
        document.addEventListener('keydown', onKey);
        document.body.appendChild(lb);
    }

    function renderFiles(box, files) {
        files.forEach(f => {
            const kind = f.mime.split('/')[0];
            const item = document.createElement('div');
            const name = esc(f.name.split('/').pop());
            if (kind === 'image' || kind === 'video') {
                // ChatGPT-style preview: the picture/video itself, big and rounded, with tools on hover
                item.className = 'py-media-item pm-' + kind;
                const I = (n, z) => (window.ico ? window.ico(n, z) : '');
                const media = kind === 'image' ? `<img src="${fileUrl(f)}" alt="${name}" title="${name}" loading="lazy">`
                    : `<video src="${fileUrl(f)}" controls playsinline loop preload="metadata"></video>`;
                item.innerHTML = `<div class="pm-frame">${media}<div class="pm-tools">${kind === 'image' ? `<button type="button" class="pm-btn" data-act="zoom" title="${esc(t('open'))}">${I('expand', 16)}</button>` : ''}<button type="button" class="pm-btn" data-act="dl" title="${esc(t('download'))} · ${name}">${I('download', 16)}</button></div></div>`;
                if (kind === 'image') item.querySelector('img').addEventListener('click', () => lightbox(f));
                else {
                    // show a real frame instead of the (black) fade-in first frame
                    const v = item.querySelector('video');
                    v.addEventListener('loadedmetadata', () => { if (!v.played.length && isFinite(v.duration)) v.currentTime = Math.min(1.5, v.duration / 3); }, { once: true });
                }
            } else if (kind === 'audio') {
                item.className = 'py-media-item audio';
                item.innerHTML = `<audio src="${fileUrl(f)}" controls preload="metadata"></audio><div class="py-media-bar"><span>${name} · ${sizeStr(f.data.byteLength)}</span><span><button type="button" class="py-btn" data-act="dl">${(window.ico ? window.ico('download', 13) : '')} ${esc(t('download'))}</button></span></div>`;
            } else {
                item.className = 'py-file';
                item.innerHTML = `<span>${(window.ico ? window.ico('doc', 14) : '')} ${name} <small>${sizeStr(f.data.byteLength)}</small></span><button type="button" class="py-btn" data-act="dl">${(window.ico ? window.ico('download', 13) : '')} ${esc(t('download'))}</button>`;
            }
            item.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); b.dataset.act === 'dl' ? downloadFile(f) : b.dataset.act === 'zoom' ? lightbox(f) : window.open(fileUrl(f), '_blank', 'noopener'); }));
            box.appendChild(item);
        });
    }

    // ------------------------------------------------------------ run box under a code block
    function renderRun(pre, code, opts = {}) {
        let box = pre.nextElementSibling && pre.nextElementSibling.classList.contains('py-run') ? pre.nextElementSibling : null;
        if (!box) { box = document.createElement('div'); box.className = 'py-run'; pre.after(box); }
        box.innerHTML = `<div class="py-run-head"><span class="py-state"><span class="spinner"></span> <span class="py-state-text">${esc(t('pyQueued'))}</span></span><span class="py-run-actions"><button type="button" class="py-btn" data-act="stop">■ ${esc(t('stop'))}</button></span></div><pre class="py-out" hidden></pre><div class="py-media"></div>`;
        const stateText = box.querySelector('.py-state-text');
        const wait = NexusRate.take('pyrun', 15, 60);
        if (wait) {
            box.querySelector('.py-state').innerHTML = `${(window.ico ? window.ico('x', 13) : '')} <span class="py-state-text">${esc(t('slowDown', wait))}</span>`;
            box.classList.add('failed');
            const act = box.querySelector('.py-run-actions');
            act.innerHTML = `<button type="button" class="py-btn" data-act="rerun">${(window.ico ? window.ico('refresh', 12) : '')} ${esc(t('runAgain'))}</button>`;
            act.querySelector('[data-act="rerun"]').onclick = () => renderRun(pre, code, opts);
            return Promise.resolve(null);
        }
        const out = box.querySelector('.py-out');
        const mediaBox = box.querySelector('.py-media');
        const actions = box.querySelector('.py-run-actions');
        let lines = 0;
        const onOut = (text, err) => {
            if (lines > 4000) return;
            out.hidden = false;
            const span = document.createElement('span'); if (err) span.className = 'err';
            span.textContent = text; out.appendChild(span);
            lines += (text.match(/\n/g) || []).length;
            out.scrollTop = out.scrollHeight;
        };
        box.querySelector('[data-act="stop"]').onclick = () => stop();
        const t0 = Date.now();
        const p = run(code, { mode: 'chat', onOut, onStatus: s => { stateText.textContent = s; } });
        const finish = (ok, label) => {
            box.querySelector('.py-state').innerHTML = `${ok ? (window.ico ? window.ico('check', 13) : '') : (window.ico ? window.ico('x', 13) : '')} <span class="py-state-text">${esc(label)}</span>`;
            box.classList.toggle('failed', !ok);
            actions.innerHTML = `<button type="button" class="py-btn" data-act="rerun">${(window.ico ? window.ico('refresh', 12) : '')} ${esc(t('runAgain'))}</button>`;
            actions.querySelector('[data-act="rerun"]').onclick = () => renderRun(pre, code, opts);
        };
        p.then(res => {
            renderFiles(mediaBox, res.files);
            const sec = ((res.ms || Date.now() - t0) / 1000).toFixed(1);
            finish(true, t('pyDone', sec, res.files.length));
            if (opts.onDone) opts.onDone(res);
        }).catch(err => {
            if (!err.stopped) onOut(err.message + '\n', true);
            finish(false, err.stopped ? t('pyStopped') : t('pyError'));
            if (opts.onError) opts.onError(err);
        });
        return p;
    }

    // ------------------------------------------------------------ terminal
    let term = null;
    const HISTORY_KEY = 'nexus_py_history';
    function loadHistory() { try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]').slice(-200); } catch (e) { return []; } }
    function saveHistory(h) { try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(-200))); } catch (e) { } }

    function buildTerminal() {
        const el = document.createElement('div');
        el.id = 'pyTerminal'; el.className = 'py-term';
        el.innerHTML = `
            <div class="py-term-resize" title="↕"></div>
            <div class="py-term-head">
                <span class="py-term-title">${(window.ico ? window.ico('terminal', 14) : '')} ${esc(t('terminal'))} <small class="py-term-status"></small></span>
                <span class="py-term-tools">
                    <button type="button" class="py-btn" data-act="stop" title="Ctrl+C">${(window.ico ? window.ico('stop', 12) : '')}</button>
                    <button type="button" class="py-btn" data-act="clear" title="Ctrl+L">${esc(t('clear'))}</button>
                    <button type="button" class="py-btn" data-act="restart">${esc(t('restart'))}</button>
                    <button type="button" class="py-btn" data-act="close" title="Esc">${(window.ico ? window.ico('x', 13) : '')}</button>
                </span>
            </div>
            <div class="py-term-body">
                <div class="py-term-log"></div>
                <div class="py-term-line"><span class="py-term-prompt">&gt;&gt;&gt;</span><textarea rows="1" spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="Python"></textarea></div>
            </div>`;
        document.body.appendChild(el);
        const log = el.querySelector('.py-term-log');
        const input = el.querySelector('textarea');
        const prompt = el.querySelector('.py-term-prompt');
        const body = el.querySelector('.py-term-body');
        const statusEl = el.querySelector('.py-term-status');
        const history = loadHistory();
        let hIndex = history.length;
        let busy = false;

        const scroll = () => { body.scrollTop = body.scrollHeight; };
        const print = (text, cls) => { const s = document.createElement('div'); s.className = 'py-term-text' + (cls ? ' ' + cls : ''); s.textContent = text; log.appendChild(s); scroll(); return s; };
        const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 220) + 'px'; prompt.textContent = input.value.includes('\n') ? '...' : '>>>'; };
        const setStatus = s => { statusEl.textContent = s || (isReady ? `Python · Pyodide ${version}` : ''); };
        statusListeners.add(setStatus);

        print(t('terminalWelcome'), 'muted');

        async function execute(src) {
            const code = src.replace(/\s+$/, '');
            if (!code.trim()) return;
            history.push(code); if (history.length > 200) history.shift(); saveHistory(history); hIndex = history.length;
            const echo = print('', 'cmd');
            echo.textContent = code.split('\n').map((l, i) => (i ? '... ' : '>>> ') + l).join('\n');
            input.value = ''; autosize();
            const trimmed = code.trim();
            const pipMatch = trimmed.match(/^[!%]?pip3?\s+install\s+(.+)$/i);
            if (/^(clear|cls)$/i.test(trimmed)) { log.innerHTML = ''; return; }
            if (/^(exit|quit|exit\(\)|quit\(\))$/i.test(trimmed)) { close(); return; }
            if (/^restart$/i.test(trimmed)) { stop(); print(t('pyRestarted'), 'muted'); return; }
            if (/^help$/i.test(trimmed)) { print(t('terminalHelp'), 'muted'); return; }
            const wait = NexusRate.take('term', 60, 60);
            if (wait) { print(t('slowDown', wait), 'err'); return; }
            busy = true; el.classList.add('busy');
            const live = { node: null };
            const onOut = (text, err) => {
                if (!live.node || live.err !== err) { live.node = print('', err ? 'err' : ''); live.err = err; }
                live.node.textContent += text; scroll();
            };
            try {
                if (pipMatch) {
                    const pkgs = pipMatch[1].split(/\s+/).filter(x => x && !x.startsWith('-'));
                    await pip(pkgs, { onOut, onStatus: setStatus });
                } else {
                    if (!isReady) setStatus(t('pyLoading'));
                    const res = await run(code, { mode: 'term', onOut, onStatus: setStatus });
                    if (res.repr != null && res.repr !== 'None') print(res.repr, 'repr');
                    if (res.files.length) { const box = document.createElement('div'); box.className = 'py-media in-term'; renderFiles(box, res.files); log.appendChild(box); scroll(); }
                }
            } catch (err) {
                print(err.stopped ? 'KeyboardInterrupt — ' + t('pyStopped') : err.message, 'err');
            } finally {
                busy = false; el.classList.remove('busy'); setStatus(''); input.focus();
            }
        }

        input.addEventListener('input', autosize);
        input.addEventListener('keydown', async e => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (busy) return;
                const src = input.value;
                if (e.ctrlKey || e.metaKey) return execute(src);
                const lastLine = src.split('\n').pop();
                // continuation like the real Python REPL: blank line ends a block
                if (src.includes('\n') && lastLine.trim() !== '') {
                    const indent = (lastLine.match(/^\s*/) || [''])[0] + (/:\s*$/.test(lastLine) ? '    ' : '');
                    input.value = src + '\n' + indent; autosize(); return;
                }
                if (/^\s*[!%]?pip|^\s*(clear|cls|help|restart|exit|quit)\s*$/i.test(src)) return execute(src);
                let complete = true;
                if (/:\s*$/.test(lastLine) || /[([{,\\]\s*$/.test(src)) complete = false;
                else if (!src.includes('\n')) { try { complete = await isComplete(src); } catch (err) { complete = true; } }
                if (complete) execute(src);
                else { input.value = src + '\n' + (/:\s*$/.test(lastLine) ? (lastLine.match(/^\s*/)[0] + '    ') : ''); autosize(); }
            } else if (e.key === 'Tab') {
                e.preventDefault();
                const s = input.selectionStart; input.setRangeText('    ', s, input.selectionEnd, 'end'); autosize();
            } else if (e.key === 'ArrowUp' && !input.value.slice(0, input.selectionStart).includes('\n')) {
                if (hIndex > 0) { e.preventDefault(); hIndex--; input.value = history[hIndex] || ''; autosize(); }
            } else if (e.key === 'ArrowDown' && !input.value.slice(input.selectionEnd).includes('\n')) {
                if (hIndex < history.length) { e.preventDefault(); hIndex++; input.value = history[hIndex] || ''; autosize(); }
            } else if (e.key === 'c' && e.ctrlKey && !input.value.slice(input.selectionStart, input.selectionEnd)) {
                e.preventDefault();
                if (busy) stop(); else { print('>>> ' + input.value + '^C', 'cmd'); input.value = ''; autosize(); }
            } else if (e.key === 'l' && e.ctrlKey) {
                e.preventDefault(); log.innerHTML = '';
            } else if (e.key === 'Escape') {
                close();
            }
        });
        body.addEventListener('mouseup', () => { if (!window.getSelection().toString()) input.focus(); });

        el.querySelector('[data-act="stop"]').onclick = () => { if (busy) stop(); };
        el.querySelector('[data-act="clear"]').onclick = () => { log.innerHTML = ''; input.focus(); };
        el.querySelector('[data-act="restart"]').onclick = () => { stop(); log.innerHTML = ''; print(t('pyRestarted'), 'muted'); input.focus(); };
        el.querySelector('[data-act="close"]').onclick = () => close();

        // drag to resize
        const handle = el.querySelector('.py-term-resize');
        handle.addEventListener('pointerdown', e => {
            e.preventDefault();
            const startY = e.clientY, startH = el.offsetHeight;
            const move = ev => { el.style.height = Math.max(160, Math.min(window.innerHeight - 60, startH + (startY - ev.clientY))) + 'px'; };
            const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
            window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
        });

        return { el, input, print, execute, focus: () => input.focus() };
    }

    function open(code) {
        if (!term) term = buildTerminal();
        term.el.classList.add('open');
        document.body.classList.add('py-term-open');
        boot(); // warm up Python while the user types
        if (code) { term.input.value = code; term.input.dispatchEvent(new Event('input')); }
        setTimeout(() => term.focus(), 50);
    }
    function close() {
        if (!term) return;
        term.el.classList.remove('open');
        document.body.classList.remove('py-term-open');
    }
    function toggle() { if (term && term.el.classList.contains('open')) close(); else open(); }

    window.NexusPy = {
        boot, run, stop, renderRun, renderFiles, putFiles,
        runSession: (code, sid, opts = {}) => run(code, Object.assign({}, opts, { mode: 'session', sid })),
        openTerminal: open, closeTerminal: close, toggleTerminal: toggle,
        get ready() { return isReady; }
    };
})();
