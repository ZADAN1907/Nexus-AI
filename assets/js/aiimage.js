// Nexus AI — free, unlimited, on-device AI image generation (SD-Turbo on WebGPU via onnxruntime-web).
// Runs entirely on the visitor's GPU: no server, no API key, no quota. Models (~2.4 GB) are downloaded
// once from Hugging Face and kept in the browser's Cache Storage.
const ORT_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.bundle.min.mjs';
const TF_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/+esm';
const BASE = 'https://huggingface.co/schmuell/sd-turbo-ort-web/resolve/main/';
const CACHE = 'nexus-sdturbo-v1';
const MODELS = [
    ['text_encoder', 'text_encoder/model.onnx', 1700, { freeDimensionOverrides: { batch_size: 1 } }],
    ['unet', 'unet/model.onnx', 640, { freeDimensionOverrides: { batch_size: 1, num_channels: 4, sequence_length: 77 } }],
    ['vae_decoder', 'vae_decoder/model.onnx', 95, { freeDimensionOverrides: { batch_size: 1, num_channels_latent: 4 } }]
];
const TOTAL_MB = MODELS.reduce((a, m) => a + m[2], 0);

let loading = null;
let queue = Promise.resolve();

export async function supported() {
    try {
        if (!navigator.gpu) return false;
        const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        return !!a && a.limits.maxBufferSize >= 512 * 1024 * 1024;
    } catch (e) { return false; }
}

export async function isDownloaded() {
    try {
        const c = await caches.open(CACHE);
        for (const m of MODELS) if (!(await c.match(BASE + m[1]))) return false;
        return true;
    } catch (e) { return false; }
}

async function fetchCached(url, onBytes) {
    let cache = null;
    try { cache = await caches.open(CACHE); const hit = await cache.match(url); if (hit) { const b = await hit.arrayBuffer(); onBytes(b.byteLength, true); return b; } } catch (e) { }
    const res = await fetch(url);
    if (!res.ok) throw new Error('model download failed: HTTP ' + res.status);
    const total = parseInt(res.headers.get('content-length'), 10) || 0;
    const reader = res.body.getReader();
    const parts = []; let got = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value); got += value.byteLength; onBytes(got, false, total);
    }
    const buf = new Uint8Array(got); let o = 0;
    for (const p of parts) { buf.set(p, o); o += p.byteLength; }
    try { if (cache) await cache.put(url, new Response(buf, { headers: { 'Content-Type': 'application/octet-stream' } })); } catch (e) { /* quota: works, just not cached */ }
    return buf.buffer;
}

export function load(onProgress = () => {}) {
    if (loading) return loading;
    loading = (async () => {
        if (!(await supported())) throw new Error('WebGPU is not available on this device');
        const ortMod = await import(ORT_URL);
        const ort = ortMod.default || ortMod;
        const tf = await import(TF_URL);
        tf.env.allowLocalModels = false;
        const tok = await tf.AutoTokenizer.from_pretrained('Xenova/clip-vit-base-patch16');
        tok.pad_token_id = 0;
        const opt = {
            executionProviders: ['webgpu'], enableMemPattern: false, enableCpuMemArena: false,
            extra: { session: { disable_prepacking: '1', use_device_allocator_for_initializers: '1', use_ort_model_bytes_directly: '1', use_ort_model_bytes_for_initializers: '1' } }
        };
        const sessions = {};
        let doneMB = 0;
        for (const [key, path, mb, extra] of MODELS) {
            const buf = await fetchCached(BASE + path, (bytes, cached, total) => {
                const pct = Math.min(99, Math.round((doneMB + bytes / 1048576) / TOTAL_MB * 100));
                onProgress(cached ? `🧠 AI model yükleniyor… ${pct}%` : `⬇️ AI görsel modeli indiriliyor (bir kez, ~2.4 GB)… ${pct}%`);
            });
            doneMB += mb;
            onProgress(`🧠 AI model hazırlanıyor (${key})…`);
            sessions[key] = await ort.InferenceSession.create(buf, { ...opt, ...extra, ...(key === 'text_encoder' ? { preferredOutputLocation: { last_hidden_state: 'gpu-buffer' } } : {}) });
        }
        return { ort, tok, sessions };
    })();
    loading.catch(() => { loading = null; });
    return loading;
}

function rng(seed) {
    let t = seed >>> 0;
    return () => { t += 0x6D2B79F5; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };
}

// Generate one image. width/height are rounded to multiples of 64 (SD-Turbo works best around 512).
// Returns PNG bytes (ArrayBuffer).
export function generate({ prompt, width = 512, height = 512, seed } = {}, onProgress = () => {}) {
    const job = queue.then(() => run());
    queue = job.catch(() => {});
    return job;
    async function run() {
        const { ort, tok, sessions } = await load(onProgress);
        onProgress('🎨 AI görsel oluşturuluyor…');
        const w = Math.max(256, Math.min(768, Math.round(width / 64) * 64));
        const h = Math.max(256, Math.min(768, Math.round(height / 64) * 64));
        const { input_ids } = await tok(String(prompt || '').slice(0, 600), { padding: 'max_length', max_length: 77, truncation: true, return_tensor: false });
        const ids = Int32Array.from(input_ids);
        const enc = await sessions.text_encoder.run({ input_ids: new ort.Tensor('int32', ids, [1, ids.length]) });
        const hidden = enc.last_hidden_state;
        const shape = [1, 4, h / 8, w / 8];
        const n = shape.reduce((a, b) => a * b, 1);
        const sigma = 14.6146, vaeScale = 0.18215;
        const rand = rng(seed == null ? (Math.random() * 2 ** 31) | 0 : seed);
        const lat = new Float32Array(n);
        for (let i = 0; i < n; i++) lat[i] = Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand()) * sigma;
        const div = Math.sqrt(sigma * sigma + 1);
        const scaled = lat.map(v => v / div);
        const out = await sessions.unet.run({ sample: new ort.Tensor('float32', scaled, shape), timestep: new ort.Tensor('int64', [BigInt(999)], [1]), encoder_hidden_states: hidden });
        const eps = (out.out_sample || Object.values(out)[0]).data;
        try { hidden.dispose && hidden.dispose(); } catch (e) { }
        const den = new Float32Array(n);
        for (let i = 0; i < n; i++) den[i] = (lat[i] - sigma * eps[i]) / vaeScale;
        const vae = await sessions.vae_decoder.run({ latent_sample: new ort.Tensor('float32', den, shape) });
        const s = (vae.sample || Object.values(vae)[0]);
        const d = s.data; const [, , H, W] = s.dims;
        const px = new Uint8ClampedArray(W * H * 4);
        for (let i = 0, p = 0; i < W * H; i++) {
            px[p++] = Math.max(0, Math.min(255, Math.round((d[i] / 2 + 0.5) * 255)));
            px[p++] = Math.max(0, Math.min(255, Math.round((d[W * H + i] / 2 + 0.5) * 255)));
            px[p++] = Math.max(0, Math.min(255, Math.round((d[2 * W * H + i] / 2 + 0.5) * 255)));
            px[p++] = 255;
        }
        const cv = new OffscreenCanvas(W, H);
        cv.getContext('2d').putImageData(new ImageData(px, W, H), 0, 0);
        const blob = await cv.convertToBlob({ type: 'image/png' });
        return await blob.arrayBuffer();
    }
}
