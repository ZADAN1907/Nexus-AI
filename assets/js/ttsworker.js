// Nexus AI — natural, multilingual text-to-speech that runs on the visitor's own device (no server, no key, no quota).
//   • Piper (VITS, MIT voices from rhasspy/piper-voices) — 20+ languages, one natural voice per language/gender.
//   • Kokoro-82M (Apache-2.0) — very natural English voices, used when the device has WebGPU.
// Phonemes come from espeak-ng compiled to WebAssembly (piper_phonemize). Voice files are downloaded once
// and kept in Cache Storage. Runs in its own worker so the page never freezes.
const ORT_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.wasm.min.mjs';
const ORT_WASM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const PHON_URL = 'https://cdn.jsdelivr.net/npm/@mintplex-labs/piper-tts-web@1.0.4/dist/piper-o91UDS6e.js';
const PHON_WASM = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';
const VOICE_BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/';
const KOKORO_URL = 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm';
const KOKORO_MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const CACHE = 'nexus-tts-v1';

let ortP = null, phonP = null, kokoroP = null;
const voices = new Map();          // path -> Promise<{ session, cfg }>
const MAX_VOICES = 2;              // keep at most two Piper voices in memory

function progress(id, text) { self.postMessage({ id, progress: text }); }

async function fetchCached(url, onPct) {
    let cache = null;
    try { cache = await caches.open(CACHE); const hit = await cache.match(url); if (hit) return await hit.arrayBuffer(); } catch (e) { }
    const res = await fetch(url);
    if (!res.ok) throw new Error('download failed (' + res.status + '): ' + url.split('/').pop());
    const total = parseInt(res.headers.get('content-length'), 10) || 0;
    const reader = res.body.getReader();
    const parts = []; let got = 0, last = -1;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value); got += value.byteLength;
        const pct = total ? Math.round(got / total * 100) : -1;
        if (onPct && pct !== last && pct % 5 === 0) { last = pct; onPct(pct); }
    }
    const buf = new Uint8Array(got); let o = 0;
    for (const p of parts) { buf.set(p, o); o += p.byteLength; }
    try { if (cache) await cache.put(url, new Response(buf)); } catch (e) { /* storage full: still works */ }
    return buf.buffer;
}

function ort() {
    return ortP || (ortP = import(ORT_URL).then(m => {
        const o = m.default || m;
        o.env.wasm.wasmPaths = ORT_WASM;
        o.env.logLevel = 'error';
        o.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
        return o;
    }));
}

// espeak-ng (WASM): the wasm + data are fetched once and reused for every sentence
function phonemizer() {
    return phonP || (phonP = (async () => {
        const [{ createPiperPhonemize }, wasm, data] = await Promise.all([
            import(PHON_URL), fetchCached(PHON_WASM + '.wasm'), fetchCached(PHON_WASM + '.data')
        ]);
        return { createPiperPhonemize, wasm, data };
    })());
}
async function phonemize(text, voice) {
    const { createPiperPhonemize, wasm, data } = await phonemizer();
    return new Promise((resolve, reject) => {
        let done = false;
        createPiperPhonemize({
            wasmBinary: wasm,
            getPreloadedPackage: () => data.slice(0),
            print: d => { if (done) return; done = true; try { resolve(JSON.parse(d)); } catch (e) { reject(e); } },
            printErr: () => { },
            locateFile: u => u.endsWith('.wasm') ? PHON_WASM + '.wasm' : u.endsWith('.data') ? PHON_WASM + '.data' : u
        }).then(m => {
            m.callMain(['-l', voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
            setTimeout(() => { if (!done) { done = true; reject(new Error('phonemizer gave no output')); } }, 15000);
        }, reject);
    });
}

function piperVoice(path, id) {
    if (voices.has(path)) { const v = voices.get(path); voices.delete(path); voices.set(path, v); return v; }
    const p = (async () => {
        const o = await ort();
        const cfg = JSON.parse(new TextDecoder().decode(await fetchCached(VOICE_BASE + path + '.onnx.json')));
        const buf = await fetchCached(VOICE_BASE + path + '.onnx', pct => progress(id, 'voice ' + pct + '%'));
        progress(id, 'voice ready');
        const session = await o.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all', logSeverityLevel: 3 });
        return { session, cfg };
    })();
    voices.set(path, p);
    p.catch(() => voices.delete(path));
    while (voices.size > MAX_VOICES) {
        const [old, vp] = voices.entries().next().value;
        voices.delete(old);
        vp.then(v => { try { v.session.release(); } catch (e) { } }).catch(() => { });
    }
    return p;
}

const STYLES = {
    neutral: [1, 1, 1],
    calm: [0.85, 1.08, 0.75],      // noise_scale, length_scale, noise_w multipliers
    lively: [1.15, 0.95, 1.15],
    expressive: [1.25, 1, 1.3]
};

async function piperSpeak({ path, text, speed = 1, style = 'neutral', speaker }, id) {
    const o = await ort();
    const { session, cfg } = await piperVoice(path, id);
    const ph = await phonemize(text, (cfg.espeak && cfg.espeak.voice) || 'en-us');
    const map = cfg.phoneme_id_map;
    const ids = [...(map['^'] || [1]), ...(map['_'] || [0])];
    for (const p of ph.phonemes || []) if (map[p]) ids.push(...map[p], ...(map['_'] || [0]));
    ids.push(...(map['$'] || [2]));
    const inf = cfg.inference || {};
    const st = STYLES[style] || STYLES.neutral;
    const feeds = {
        input: new o.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
        input_lengths: new o.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
        scales: new o.Tensor('float32', Float32Array.from([
            (inf.noise_scale ?? 0.667) * st[0],
            (inf.length_scale ?? 1) * st[1] / Math.max(0.5, Math.min(2, speed)),
            (inf.noise_w ?? 0.8) * st[2]
        ]), [3])
    };
    const spk = cfg.speaker_id_map || {};
    if (Object.keys(spk).length) feeds.sid = new o.Tensor('int64', BigInt64Array.from([BigInt(speaker != null && spk[speaker] != null ? spk[speaker] : (typeof speaker === 'number' ? speaker : 0))]), [1]);
    const out = await session.run(feeds);
    const pcm = (out.output || Object.values(out)[0]).data;
    return { pcm: Float32Array.from(pcm), sr: cfg.audio.sample_rate };
}

function kokoro(id) {
    return kokoroP || (kokoroP = (async () => {
        const { KokoroTTS } = await import(KOKORO_URL);
        const gpu = !!(self.navigator && navigator.gpu && await navigator.gpu.requestAdapter().catch(() => null));
        progress(id, 'voice loading');
        return KokoroTTS.from_pretrained(KOKORO_MODEL, gpu ? { dtype: 'fp32', device: 'webgpu' } : { dtype: 'q8', device: 'wasm' });
    })());
}
kokoroP = null;

async function kokoroSpeak({ voice, text, speed = 1 }, id) {
    const tts = await kokoro(id);
    const a = await tts.generate(text, { voice, speed: Math.max(0.5, Math.min(2, speed)) });
    return { pcm: Float32Array.from(a.audio), sr: a.sampling_rate };
}

let queue = Promise.resolve();
self.onmessage = e => {
    const { id, op, args } = e.data || {};
    const job = queue.then(async () => {
        try {
            if (op === 'piper') { const r = await piperSpeak(args, id); self.postMessage({ id, result: r }, [r.pcm.buffer]); return; }
            if (op === 'kokoro') { const r = await kokoroSpeak(args, id); self.postMessage({ id, result: r }, [r.pcm.buffer]); return; }
            if (op === 'gpu') { self.postMessage({ id, result: !!(navigator.gpu && await navigator.gpu.requestAdapter().catch(() => null)) }); return; }
            throw new Error('unknown op ' + op);
        } catch (err) {
            if (op === 'kokoro') kokoroP = null;
            self.postMessage({ id, error: String((err && err.message) || err) });
        }
    });
    queue = job.catch(() => { });
};
