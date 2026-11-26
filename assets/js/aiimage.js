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
const ENCODER = ['vae_encoder', 'vae_encoder/model.onnx', 66, { freeDimensionOverrides: { batch_size: 1, num_channels: 3 } }];
let encoderP = null;

let loading = null;
let queue = Promise.resolve();

export async function supported() {
    try {
        if (!navigator.gpu) return false;
        const a = await navigator.gpu.requestAdapter();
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
        try { ort.env.logLevel = 'error'; } catch (e) { }
        const tf = await import(TF_URL);
        tf.env.allowLocalModels = false;
        const tok = await tf.AutoTokenizer.from_pretrained('Xenova/clip-vit-base-patch16');
        tok.pad_token_id = 0;
        const opt = {
            executionProviders: ['webgpu'], logSeverityLevel: 3, enableMemPattern: false, enableCpuMemArena: false,
            extra: { session: { disable_prepacking: '1', use_device_allocator_for_initializers: '1', use_ort_model_bytes_directly: '1', use_ort_model_bytes_for_initializers: '1' } }
        };
        const sessions = {};
        let doneMB = 0;
        for (const [key, path, mb, extra] of MODELS) {
            const buf = await fetchCached(BASE + path, (bytes, cached, total) => {
                const pct = Math.min(99, Math.round((doneMB + bytes / 1048576) / TOTAL_MB * 100));
                onProgress(cached ? `AI model yükleniyor… ${pct}%` : `AI görsel modeli indiriliyor (bir kez, ~2.4 GB)… ${pct}%`);
            });
            doneMB += mb;
            onProgress(`AI model hazırlanıyor (${key})…`);
            sessions[key] = await ort.InferenceSession.create(buf, { ...opt, ...extra, ...(key === 'text_encoder' ? { preferredOutputLocation: { last_hidden_state: 'gpu-buffer' } } : {}) });
        }
        return { ort, tok, sessions, opt };
    })();
    loading.catch(() => { loading = null; });
    return loading;
}

// VAE encoder: only needed for image-to-image / editing / AI upscale, so it is downloaded on first use
function encoder(onProgress) {
    if (encoderP) return encoderP;
    encoderP = (async () => {
        const { ort, opt } = await load(onProgress);
        const buf = await fetchCached(BASE + ENCODER[1], (bytes, cached, total) => {
            if (!cached) onProgress(`Düzenleme modeli indiriliyor (bir kez, ~66 MB)… ${total ? Math.round(bytes / total * 100) : 0}%`);
        });
        return ort.InferenceSession.create(buf, { ...opt, ...ENCODER[3] });
    })();
    encoderP.catch(() => { encoderP = null; });
    return encoderP;
}

// sigma of the Euler scheduler for a training timestep (scaled-linear betas, as in SD 2.x / SD-Turbo)
const ALPHAS = (() => {
    const a = new Float64Array(1000); let prod = 1;
    for (let i = 0; i < 1000; i++) { const b = Math.pow(Math.sqrt(0.00085) + (Math.sqrt(0.012) - Math.sqrt(0.00085)) * i / 999, 2); prod *= 1 - b; a[i] = prod; }
    return a;
})();
const sigmaAt = t => Math.sqrt((1 - ALPHAS[t]) / ALPHAS[t]);

// the VAE encoder of this export takes / returns float16
const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
function toHalf(v) {
    f32[0] = v; const x = u32[0];
    const sign = (x >>> 16) & 0x8000; let e = ((x >>> 23) & 0xff) - 127 + 15; let m = x & 0x7fffff;
    if (e <= 0) { if (e < -10) return sign; m = (m | 0x800000) >> (1 - e); return sign | ((m + 0x1000) >> 13); }
    if (e >= 31) return sign | 0x7c00;
    return sign | (e << 10) | ((m + 0x1000) >> 13);
}
function fromHalf(h) {
    const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
    if (e === 0) return s * m * 5.960464477539063e-8;
    if (e === 31) return m ? NaN : s * Infinity;
    return s * (1 + m / 1024) * Math.pow(2, e - 15);
}
function tensorIn(ort, session, name, data, dims) {
    let type = 'float32';
    try { const meta = session.inputMetadata && (Array.isArray(session.inputMetadata) ? session.inputMetadata.find(m => m.name === name) : session.inputMetadata[name]); if (meta && /16/.test(String(meta.type))) type = 'float16'; } catch (e) { }
    if (type === 'float16') { const h = new Uint16Array(data.length); for (let i = 0; i < data.length; i++) h[i] = toHalf(data[i]); return new ort.Tensor('float16', h, dims); }
    return new ort.Tensor('float32', data, dims);
}
function tensorOut(t) {
    const d = t.data;
    if (t.type === 'float16') { if (typeof Float16Array !== 'undefined' && d instanceof Float16Array) return Float32Array.from(d); const o = new Float32Array(d.length); for (let i = 0; i < d.length; i++) o[i] = fromHalf(d[i]); return o; }
    return d;
}

async function imageToTensor(bytes, w, h) {
    const bmp = await createImageBitmap(new Blob([bytes]));
    const cv = new OffscreenCanvas(w, h);
    const c = cv.getContext('2d');
    // cover-crop to w x h
    const s = Math.max(w / bmp.width, h / bmp.height);
    const dw = bmp.width * s, dh = bmp.height * s;
    c.drawImage(bmp, (w - dw) / 2, (h - dh) / 2, dw, dh);
    bmp.close && bmp.close();
    const px = c.getImageData(0, 0, w, h).data;
    const out = new Float32Array(3 * w * h);
    for (let i = 0; i < w * h; i++) {
        out[i] = px[i * 4] / 127.5 - 1;
        out[w * h + i] = px[i * 4 + 1] / 127.5 - 1;
        out[2 * w * h + i] = px[i * 4 + 2] / 127.5 - 1;
    }
    return out;
}

function rng(seed) {
    let t = seed >>> 0;
    return () => { t += 0x6D2B79F5; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };
}

// Generate one image. width/height are rounded to multiples of 64 (SD-Turbo works best around 512).
// With `init` (PNG/JPEG bytes) it edits that picture instead (image-to-image): strength 0 = keep, 1 = redraw.
// Returns PNG bytes (ArrayBuffer).
export function generate({ prompt, width = 512, height = 512, seed, init = null, strength = 0.55 } = {}, onProgress = () => {}) {
    const job = queue.then(() => run());
    queue = job.catch(() => {});
    return job;
    async function run() {
        const { ort, tok, sessions } = await load(onProgress);
        const enc0 = init ? await encoder(onProgress) : null;
        onProgress(init ? 'AI görsel düzenleniyor…' : 'AI görsel oluşturuluyor…');
        const w = Math.max(256, Math.min(768, Math.round(width / 64) * 64));
        const h = Math.max(256, Math.min(768, Math.round(height / 64) * 64));
        const { input_ids } = await tok(String(prompt || '').slice(0, 600), { padding: 'max_length', max_length: 77, truncation: true, return_tensor: false });
        const ids = Int32Array.from(input_ids);
        const enc = await sessions.text_encoder.run({ input_ids: new ort.Tensor('int32', ids, [1, ids.length]) });
        const hidden = enc.last_hidden_state;
        const shape = [1, 4, h / 8, w / 8];
        const n = shape.reduce((a, b) => a * b, 1);
        const vaeScale = 0.18215;
        const rand = rng(seed == null ? (Math.random() * 2 ** 31) | 0 : seed);
        const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand());
        let t = 999, sigma = 14.6146;
        const lat = new Float32Array(n);
        if (enc0) {
            const st = Math.max(0.05, Math.min(1, Number(strength) || 0.55));
            t = Math.max(1, Math.min(999, Math.round(999 * st)));
            sigma = t === 999 ? 14.6146 : sigmaAt(t);
            const pix = await imageToTensor(init, w, h);
            let eo;
            try { eo = await enc0.run({ sample: tensorIn(ort, enc0, 'sample', pix, [1, 3, h, w]) }); }
            catch (err) {   // metadata not available in this ORT build: retry with the other precision
                if (!/data type/i.test(String(err && err.message))) throw err;
                const hpix = new Uint16Array(pix.length); for (let i = 0; i < pix.length; i++) hpix[i] = toHalf(pix[i]);
                eo = await enc0.run({ sample: new ort.Tensor('float16', hpix, [1, 3, h, w]) });
            }
            const z = tensorOut(eo.latent_sample || Object.values(eo)[0]);
            for (let i = 0; i < n; i++) lat[i] = z[i] * vaeScale + gauss() * sigma;
        } else {
            for (let i = 0; i < n; i++) lat[i] = gauss() * sigma;
        }
        const div = Math.sqrt(sigma * sigma + 1);
        const scaled = lat.map(v => v / div);
        const out = await sessions.unet.run({ sample: new ort.Tensor('float32', scaled, shape), timestep: new ort.Tensor('int64', [BigInt(t)], [1]), encoder_hidden_states: hidden });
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
