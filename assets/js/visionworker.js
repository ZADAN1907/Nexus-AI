// Nexus AI — small on-device vision models (Transformers.js), in their own worker:
//   depth  → Depth Anything V2 Small (Apache-2.0): depth map for 2.5D camera motion (image → video)
//   rmbg   → MODNet (Apache-2.0): background removal → transparent PNG
// WebGPU when available, WASM otherwise. If a WebGPU run fails, the page restarts this worker on WASM.
const TF_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/+esm';
const MODELS = {
    depth: { task: 'depth-estimation', id: 'onnx-community/depth-anything-v2-small', gpu: 'fp16', cpu: 'q8' },
    rmbg: { task: 'background-removal', id: 'Xenova/modnet', gpu: 'fp32', cpu: 'q8' }
};
let tfP = null;
const pipes = {};
let device = null;

async function tf() {
    if (!tfP) tfP = import(TF_URL).then(m => { m.env.allowLocalModels = false; try { if (m.env.backends && m.env.backends.onnx) m.env.backends.onnx.logLevel = 'error'; } catch (e) { } return m; });
    return tfP;
}
async function pipe(kind, forceCpu, onProgress) {
    if (pipes[kind]) return pipes[kind];
    const T = await tf();
    if (device == null) device = !forceCpu && self.navigator && navigator.gpu && await navigator.gpu.requestAdapter().catch(() => null) ? 'webgpu' : 'wasm';
    const m = MODELS[kind];
    pipes[kind] = T.pipeline(m.task, m.id, {
        device, dtype: device === 'webgpu' ? m.gpu : m.cpu,
        progress_callback: p => { if (p && p.status === 'progress' && p.total > 1e6) onProgress(Math.round(p.progress) + '%'); }
    });
    pipes[kind].catch(() => { delete pipes[kind]; });
    return pipes[kind];
}

async function toPng(raw) {
    const cv = new OffscreenCanvas(raw.width, raw.height);
    const ctx = cv.getContext('2d');
    const n = raw.width * raw.height, ch = raw.channels, d = raw.data;
    const px = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
        if (ch === 1) { px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = d[i]; px[i * 4 + 3] = 255; }
        else { px[i * 4] = d[i * ch]; px[i * 4 + 1] = d[i * ch + 1]; px[i * 4 + 2] = d[i * ch + 2]; px[i * 4 + 3] = ch === 4 ? d[i * ch + 3] : 255; }
    }
    ctx.putImageData(new ImageData(px, raw.width, raw.height), 0, 0);
    return (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer();
}

self.onmessage = async e => {
    const { id, op, args } = e.data || {};
    const progress = t => self.postMessage({ id, progress: t });
    try {
        const T = await tf();
        if (op === 'device') { self.postMessage({ id, result: device }); return; }
        if (!MODELS[op]) throw new Error('unknown op ' + op);
        const p = await pipe(op, args && args.cpu, progress);
        const img = await T.RawImage.fromBlob(new Blob([args.bytes]));
        let out = await p(img);
        out = Array.isArray(out) ? out[0] : out;
        const raw = op === 'depth' ? out.depth : (out.mask && !out.width ? out.mask : out);
        const buf = await toPng(raw);
        self.postMessage({ id, result: { png: buf, device } }, [buf]);
    } catch (err) {
        self.postMessage({ id, error: String((err && err.message) || err), device });
    }
};
