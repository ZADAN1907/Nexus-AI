/* Nexus AI — Python engine (runs in a Web Worker, entirely in the user's browser).
 * Pyodide (CPython compiled to WebAssembly) + numpy / matplotlib / Pillow / pandas / scipy …
 * Video: frames → WebCodecs (hardware encoder) → MP4 via Mediabunny. Falls back to WebM, then GIF.
 * Nothing runs on the server: free, no API key, isolated from the page (no DOM / cookies / storage).
 */
'use strict';
const PYODIDE_URL = 'https://cdn.jsdelivr.net/pyodide/v0.29.3/full/';

let py = null;
let ready = null;
let termNS = null;
let currentId = null;

const post = (msg, transfer) => self.postMessage(msg, transfer || []);
const status = text => post({ type: 'status', id: currentId, text });

// pip names for modules that are not part of the Pyodide distribution
const PIP_NAMES = {
  docx: 'python-docx', pptx: 'python-pptx', fpdf: 'fpdf2', openpyxl: 'openpyxl', xlsxwriter: 'XlsxWriter',
  qrcode: 'qrcode', faker: 'Faker', emoji: 'emoji', tabulate: 'tabulate', reportlab: 'reportlab',
  plotly: 'plotly', seaborn: 'seaborn', wordcloud: 'wordcloud', pyfiglet: 'pyfiglet', svgwrite: 'svgwrite',
  barcode: 'python-barcode', markdown: 'markdown', yaml: 'pyyaml', dateutil: 'python-dateutil', bs4: 'beautifulsoup4'
};

const NEXUS_PY = String.raw`
"""Nexus helpers for Python in the browser.

    import nexus
    vid = nexus.Video("animasyon.mp4", fps=30)   # MP4 (H.264) — WebM/GIF fallback
    for frame in frames:                           # numpy HxWx3 uint8 / PIL.Image / matplotlib Figure
        await vid.add(frame)
    await vid.close()

    nexus.save_video(frames, fps=30, name="video.mp4", audio=None, sample_rate=44100)
    nexus.save_audio(samples, 44100, "ses.wav")
    nexus.font(48)                                 # TrueType font that supports Turkish/most scripts
    nexus.fig_to_array(fig)                        # matplotlib figure -> RGBA numpy array
Files written to the current folder are shown and offered for download automatically.
"""
import os, sys, asyncio, math, io
import nexus_js

_pending = []
_counter = {"n": 0}

def _np():
    import numpy as np
    return np

def fig_to_array(fig):
    np = _np()
    fig.canvas.draw()
    return np.asarray(fig.canvas.buffer_rgba()).copy()

def _to_rgba(frame):
    np = _np()
    a = frame
    if hasattr(a, "savefig") and hasattr(a, "canvas"):
        a._nx_video = True   # used as a video frame: don't also save it as a picture
        a = fig_to_array(a)
    else:
        try:
            from PIL import Image
            if isinstance(a, Image.Image):
                a = np.asarray(a.convert("RGBA"))
        except ImportError:
            pass
    a = np.asarray(a)
    if a.dtype != np.uint8:
        if a.dtype.kind == "f" and a.size and float(np.nanmax(a)) <= 1.0:
            a = a * 255.0
        a = np.clip(np.nan_to_num(a), 0, 255).astype(np.uint8)
    if a.ndim == 2:
        a = np.stack([a, a, a], -1)
    if a.shape[-1] == 3:
        a = np.concatenate([a, np.full(a.shape[:2] + (1,), 255, np.uint8)], -1)
    return np.ascontiguousarray(a)

def _fit(a, w, h):
    if a.shape[0] == h and a.shape[1] == w:
        return a
    from PIL import Image
    np = _np()
    return np.ascontiguousarray(np.asarray(Image.fromarray(a).resize((w, h))))

class _Await:
    """Result of vid.add()/close(): can be awaited, but works without await too."""
    def __init__(self, p=None):
        self.p = p
    def __await__(self):
        if self.p is not None:
            return (yield from self.p.__await__())
        return None

class Video:
    """MP4 writer. vid.add(frame) / vid.close() work with or without 'await'."""
    def __init__(self, name="video.mp4", fps=30, audio=None, sample_rate=44100, max_side=1920):
        self.name, self.fps = name, max(1, min(120, int(fps)))
        self.audio, self.sample_rate, self.max_side = audio, int(sample_rate), max_side
        self.vid, self.w, self.h, self.n, self.gif = None, None, None, 0, None
        self._closed = None

    def _open(self, a):
        h, w = a.shape[:2]
        s = min(1.0, self.max_side / max(w, h))
        self.w, self.h = int(w * s) // 2 * 2, int(h * s) // 2 * 2
        audio = None
        if self.audio is not None:
            np = _np()
            au = np.asarray(self.audio, dtype=np.float32)
            if au.size and np.abs(au).max() > 1.0:
                au = au / np.abs(au).max()
            if au.ndim == 1:
                au = au[None, :]
            elif au.shape[0] > au.shape[1]:
                au = au.T
            audio = np.ascontiguousarray(au[:2])
        if not nexus_js.can_encode():
            print("[video] MP4 encoder unavailable in this browser, saving GIF instead")
            self.gif, self.vid = [], -1
            return
        self.vid = int(nexus_js.video_open_sync(self.w, self.h, self.fps, self.name, audio, self.sample_rate))

    def add(self, frame, repeat=1):
        if self._closed is not None:
            raise RuntimeError("video is already closed")
        a = _to_rgba(frame)
        if self.vid is None:
            self._open(a)
        a = _fit(a, self.w, self.h)
        last = None
        for _ in range(max(1, int(repeat))):
            if self.gif is not None:
                if self.n % max(1, self.fps // 12) == 0 and len(self.gif) < 400:
                    from PIL import Image
                    im = Image.fromarray(a).convert("RGB")
                    if im.width > 640:
                        im = im.resize((640, int(im.height * 640 / im.width)))
                    self.gif.append(im)
            else:
                last = nexus_js.video_push(self.vid, a)
            self.n += 1
            if self.n % 30 == 0:
                nexus_js.progress(f"{self.n} kare")
        return _Await(last)

    async def _close(self):
        if self.vid is None:
            return None
        if self.gif is not None:
            name = os.path.splitext(self.name)[0] + ".gif"
            if self.gif:
                self.gif[0].save(name, save_all=True, append_images=self.gif[1:], duration=int(1000 / min(12, self.fps)), loop=0, optimize=True)
            self.vid = None
            return name
        res = await nexus_js.video_close(self.vid)
        self.vid = None
        name, muxed = (res[0], res[1]) if res else (None, False)
        if self.audio is not None and not muxed:
            save_audio(self.audio, self.sample_rate, os.path.splitext(self.name)[0] + ".wav")
        return name

    def close(self):
        if self._closed is None:
            self._closed = asyncio.ensure_future(self._close())
            _pending.append(self._closed)
        return self._closed

def animate(render, seconds=8, fps=30, name="video.mp4", music=None, audio=None, sample_rate=44100):
    """Render a whole video: render(t, s) -> image for every frame (t: 0→1, s: seconds).
    music="calm"|"happy"|"epic"|"tech"|"sad" adds generated background music. Works with or without await."""
    if music and audio is None:
        try:
            from nexus_art import music as _music
            audio = _music(seconds, music, sample_rate)
        except Exception as e:
            print("[music]", e)
    total = max(1, int(round(seconds * fps)))
    vid = Video(name, fps=fps, audio=audio, sample_rate=sample_rate)
    for i in range(total):
        s = i / fps
        vid.add(render(i / max(1, total - 1), s))
        if i % fps == 0:
            nexus_js.progress(f"{i}/{total} kare")
    return vid.close()

def save_video(frames, fps=30, name="video.mp4", audio=None, sample_rate=44100):
    async def run():
        v = Video(name, fps, audio, sample_rate)
        for f in frames:
            await v.add(f)
        return await v.close()
    t = asyncio.ensure_future(run())
    _pending.append(t)
    return t

def save_audio(samples, sample_rate=44100, name="audio.wav"):
    import wave
    np = _np()
    a = np.asarray(samples, dtype=np.float64)
    if a.ndim == 2 and a.shape[0] < a.shape[1]:
        a = a.T
    peak = float(np.abs(a).max()) if a.size else 1.0
    if peak > 1.0:
        a = a / peak
    data = (np.clip(a, -1, 1) * 32767).astype("<i2")
    with wave.open(name, "wb") as w:
        w.setnchannels(1 if data.ndim == 1 else data.shape[1])
        w.setsampwidth(2)
        w.setframerate(int(sample_rate))
        w.writeframes(data.tobytes())
    return name

def font(size=32, bold=False):
    from PIL import ImageFont
    try:
        import matplotlib
        p = os.path.join(matplotlib.get_data_path(), "fonts", "ttf", "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf")
        return ImageFont.truetype(p, int(size))
    except Exception:
        try:
            return ImageFont.load_default(size=int(size))
        except Exception:
            return ImageFont.load_default()

def progress(text):
    nexus_js.progress(str(text))

def slideshow(images, titles=None, seconds_per=3.5, fps=30, size=(1280, 720), music="calm", name="video.mp4",
              transition=0.9, text_color="#ffffff", glow=None, darken=0.35):
    """Cinematic video from photos (e.g. AI images): slow zoom/pan on every picture, smooth crossfades,
    fading titles and background music. titles: one per image — "Title" or ("Title", "Subtitle") or None.
    Works with or without await."""
    from nexus_art import kenburns, crossfade, stack, vignette, fade, fade_out, clamp
    W, H = size
    imgs = [im if im.size == (W, H) else _cover(im.convert("RGB"), W, H).convert("RGBA") for im in images]
    n = len(imgs)
    if not n:
        raise ValueError("slideshow() needs at least one image")
    titles = list(titles or []) + [None] * n
    moves = [((1.0, 1.16), (0.35, 0.0)), ((1.16, 1.0), (-0.35, 0.1)), ((1.0, 1.14), (0.0, -0.3)), ((1.14, 1.02), (0.3, 0.25))]
    total = n * seconds_per
    shade = None
    if darken:
        from PIL import Image
        shade = Image.new("RGBA", (W, H), (0, 0, 0, int(255 * darken)))
    def frame(i, s):
        local = s - i * seconds_per
        z, p = moves[i % len(moves)]
        f = kenburns(imgs[i], clamp((local + transition) / (seconds_per + 2 * transition)), (W, H), z, p)
        tt = titles[i]
        if tt:
            a = min(fade(local, 0.25, 0.7), fade_out(local, seconds_per - 0.1, 0.6))
            if a > 0.01:
                if shade is not None:
                    from PIL import Image
                    f = Image.blend(f, Image.alpha_composite(f, shade), a)
                items = [(tt, {"size": int(H * 0.11)})] if isinstance(tt, str) else [(tt[0], {"size": int(H * 0.11)})] + [(x, {"size": int(H * 0.05), "bold": False}) for x in tt[1:] if x]
                stack(f, items, (W / 2, H / 2), gap=int(H * 0.03), max_width=int(W * 0.8), color=text_color, glow=glow, alpha=a)
        return f
    def render(t, s):
        i = min(n - 1, int(s // seconds_per))
        local = s - i * seconds_per
        f = frame(i, s)
        if i + 1 < n and local > seconds_per - transition:
            f = crossfade(f, frame(i + 1, s), (local - (seconds_per - transition)) / transition)
        f = vignette(f, 0.3)
        if s < 0.5:
            f = crossfade(Image_black(W, H), f, s / 0.5)
        if s > total - 0.6:
            f = crossfade(f, Image_black(W, H), (s - (total - 0.6)) / 0.6)
        return f
    return animate(render, seconds=total, fps=fps, name=name, music=music)

def Image_black(w, h, _c={}):
    from PIL import Image
    if (w, h) not in _c:
        _c[(w, h)] = Image.new("RGBA", (w, h), (0, 0, 0, 255))
    return _c[(w, h)]

def _gen_size(w, h):
    """A size SD-Turbo handles well (multiples of 64, ~0.33 MP) with the same aspect ratio."""
    r = w / max(1, h)
    if abs(r - 1) < 0.15:
        return 576, 576
    if r > 1:
        gw = 768; gh = max(320, min(768, int(round(768 / r / 64)) * 64))
    else:
        gh = 768; gw = max(320, min(768, int(round(768 * r / 64)) * 64))
    return gw, gh

def _cover(im, w, h):
    from PIL import Image
    s = max(w / im.width, h / im.height)
    nw, nh = max(w, int(round(im.width * s))), max(h, int(round(im.height * s)))
    im = im.resize((nw, nh), Image.LANCZOS)
    l, t = (nw - w) // 2, (nh - h) // 2
    return im.crop((l, t, l + w, t + h))

_AI_STYLE_WORDS = ("photo", "realistic", "illustration", "painting", "anime", "3d", "render", "sketch", "watercolor", "cartoon", "pixel", "drawing", "art", "cinematic")

async def ai_image(prompt, width=1024, height=1024, seed=None, name=None, enhance=True):
    """Free, unlimited AI image generated on the user's own GPU (SD-Turbo). Write the prompt in English.
    Returns a PIL RGBA image of exactly width x height (use it as a background, add text with the design kit)."""
    import io, re
    from PIL import Image, ImageFilter
    p = str(prompt).strip()
    if enhance and not any(w_ in p.lower() for w_ in _AI_STYLE_WORDS):
        p += ", photorealistic, highly detailed, sharp focus, professional photography, natural lighting"
    gw, gh = _gen_size(width, height)
    print(f"[ai_image] {gw}x{gh} → {width}x{height}: {p[:70]}")
    try:
        data = await nexus_js.ai_image(p, gw, gh, -1 if seed is None else int(seed))
    except Exception as e:
        msg = str(e)
        if "UNSUPPORTED" in msg or "WebGPU" in msg:
            raise RuntimeError("AI images need WebGPU, which this browser/device does not have. Draw the picture with the design kit instead.") from None
        raise RuntimeError("AI image failed: " + msg.split("\n")[0][:200]) from None
    im = Image.open(io.BytesIO(data.to_bytes())).convert("RGB")
    im = _cover(im, int(width), int(height))
    if max(width / gw, height / gh) > 1.2:
        im = im.filter(ImageFilter.UnsharpMask(radius=1.8, percent=55, threshold=2))
    im = im.convert("RGBA")
    if name:
        im.save(name)
    return im

async def ai_images(prompts, width=1280, height=720, seed=None):
    """Several AI images (e.g. one per video scene), generated one after another."""
    out = []
    for i, p in enumerate(prompts):
        nexus_js.progress(f"AI görsel {i + 1}/{len(prompts)}")
        out.append(await ai_image(p, width, height, None if seed is None else seed + i))
    return out

try:
    from nexus_art import *   # design helpers: canvas, text, gradient, glow, particles, ease, fade, music ...
except Exception as _e:
    print("[nexus] design helpers unavailable:", _e)

async def _drain():
    while _pending:
        t = _pending.pop(0)
        await t
`;

// used by the shell's "python file.py": installs the script's imports first
const BRIDGE_PY = String.raw`
import importlib.util
PIP = ${JSON.stringify(PIP_NAMES)}
async def ensure(src):
    import pyodide_js
    from pyodide.code import find_imports
    try:
        await pyodide_js.loadPackagesFromImports(src)
    except Exception:
        pass
    try:
        names = find_imports(src)
    except Exception:
        return
    for n in names:
        if n in ("nexus", "nexus_js", "nexus_shell", "js", "pyodide", "pyodide_js", "js_bridge_install"):
            continue
        try:
            if importlib.util.find_spec(n) is None:
                import micropip
                await micropip.install(PIP.get(n, n))
        except Exception:
            pass
`;

const SETUP_PY = String.raw`
import os, sys
os.environ["MPLBACKEND"] = "Agg"
import warnings
warnings.filterwarnings("ignore", message=".*non-interactive.*")
warnings.filterwarnings("ignore", category=DeprecationWarning)
sys.path.insert(0, "/nexuslib")
import codeop
def _nx_complete(src):
    try:
        return codeop.compile_command(src, "<stdin>", "single") is not None
    except (SyntaxError, ValueError, OverflowError):
        return True
_NX_ASYNC_FUNCS = {"ai_image", "ai_images"}
def _nx_autoawait(src):
    """Insert 'await' before top-level ai_image(...) calls the model forgot to await; refuse calls inside sync functions."""
    import ast
    if not any(f in src for f in _NX_ASYNC_FUNCS):
        return src
    try:
        tree = ast.parse(src)
    except SyntaxError:
        return src
    awaited, spots, bad = set(), [], []
    for node in ast.walk(tree):
        if isinstance(node, ast.Await) and isinstance(node.value, ast.Call):
            awaited.add(id(node.value))
    def name_of(call):
        f = call.func
        return f.id if isinstance(f, ast.Name) else f.attr if isinstance(f, ast.Attribute) else None
    def visit(node, in_sync):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.FunctionDef, ast.Lambda)):
                visit(child, True)
            elif isinstance(child, ast.AsyncFunctionDef):
                visit(child, False)
            else:
                if isinstance(child, ast.Call) and name_of(child) in _NX_ASYNC_FUNCS and id(child) not in awaited:
                    (bad if in_sync else spots).append(child)
                visit(child, in_sync)
    visit(tree, False)
    if bad:
        raise SyntaxError(f"ai_image() was called inside a normal function (line {bad[0].lineno}). Generate all AI images first at the top level "
                          "(img = await ai_image(...)), store them in variables/lists, then use them inside render().")
    lines = src.split("\n")
    for c in sorted(spots, key=lambda c: (c.lineno, c.col_offset), reverse=True):
        ln = lines[c.lineno - 1]
        b = len(ln.encode("utf-8")[:c.col_offset].decode("utf-8", "ignore"))
        lines[c.lineno - 1] = ln[:b] + "await " + ln[b:]
    return "\n".join(lines)
def _nx_missing(names):
    import importlib.util
    out = []
    for n in names:
        try:
            if importlib.util.find_spec(n) is None:
                out.append(n)
        except Exception:
            out.append(n)
    return out
def _nx_after():
    import sys
    if "matplotlib.pyplot" in sys.modules:
        plt = sys.modules["matplotlib.pyplot"]
        nums = [n for n in plt.get_fignums() if not getattr(plt.figure(n), "_nx_video", False)]
        for i, num in enumerate(nums):
            fig = plt.figure(num)
            name = "grafik.png" if len(nums) == 1 else f"grafik_{i + 1}.png"
            k = 2
            while os.path.exists(name):
                name = f"grafik_{k}.png"; k += 1
            fig.savefig(name, dpi=130, bbox_inches="tight")
        plt.close("all")
def _nx_patch_pil():
    try:
        from PIL import Image
        def _show(self, *a, **k):
            n = 1
            while os.path.exists(f"gorsel_{n}.png"):
                n += 1
            self.save(f"gorsel_{n}.png")
        Image.Image.show = _show
        # Pillow 10 removed textsize/getsize/ANTIALIAS; models still write them, so keep them working
        from PIL import ImageDraw, ImageFont
        if not hasattr(ImageDraw.ImageDraw, 'textsize'):
            def _textsize(self, text, font=None, *a, **k):
                l, t, r, b = self.textbbox((0, 0), text, font=font, *a, **k)
                return (r - l, b - t)
            ImageDraw.ImageDraw.textsize = _textsize
        if not hasattr(ImageDraw.ImageDraw, 'multiline_textsize'):
            def _mtextsize(self, text, font=None, *a, **k):
                l, t, r, b = self.multiline_textbbox((0, 0), text, font=font, *a, **k)
                return (r - l, b - t)
            ImageDraw.ImageDraw.multiline_textsize = _mtextsize
        for _cls in (ImageFont.FreeTypeFont, ImageFont.ImageFont):
            if not hasattr(_cls, 'getsize'):
                def _getsize(self, text, *a, **k):
                    l, t, r, b = self.getbbox(text, *a, **k)
                    return (r - l, b - t)
                _cls.getsize = _getsize
        if not hasattr(Image, 'ANTIALIAS'):
            Image.ANTIALIAS = Image.LANCZOS
    except Exception:
        pass
`;

// ---------------------------------------------------------------- video
// Frames are sent to the page, which encodes them with WebCodecs (hardware) + Mediabunny into MP4.
let rpcSeq = 0;
const rpcWaiting = new Map();
function rpc(method, args, transfer) {
  const rid = ++rpcSeq;
  return new Promise((resolve, reject) => {
    rpcWaiting.set(rid, { resolve, reject });
    post({ type: 'rpc', rid, id: currentId, method, args }, transfer);
  });
}

async function videoOpen(w, h, fps, name, audio, sampleRate) {
  // copy audio out of Python memory before the first await (argument proxies are short-lived)
  let channels = null;
  if (audio) {
    try {
      const au = audio.toJs ? audio.toJs() : audio;
      channels = Array.from(au, ch => Float32Array.from(ch));
      if (!channels.length || !channels[0].length) channels = null;
    } catch (e) { channels = null; }
  }
  try {
    const res = await rpc('video_open', { w, h, fps, name: String(name || 'video.mp4'), channels, sampleRate }, channels ? channels.map(c => c.buffer) : []);
    return res;
  } catch (e) {
    post({ type: 'stderr', id: currentId, text: '[video] ' + (e.message || e) + ' — GIF\n' });
    return -1;
  }
}

// Synchronous open/push: frames are posted to the page immediately (the page encodes them in order),
// so Video.add() works even when the model forgets 'await'. Awaiting the returned promise gives back-pressure.
let vidSeq = 0;
const vidFailed = new Map();
function videoOpenSync(w, h, fps, name, audio, sampleRate) {
  let channels = null;
  if (audio) {
    try {
      const au = audio.toJs ? audio.toJs() : audio;
      channels = Array.from(au, ch => Float32Array.from(ch));
      if (!channels.length || !channels[0].length) channels = null;
    } catch (e) { channels = null; }
  }
  const id = ++vidSeq;
  rpc('video_open', { id, w, h, fps, name: String(name || 'video.mp4'), channels, sampleRate }, channels ? channels.map(c => c.buffer) : [])
    .then(r => { if (r === -1) vidFailed.set(id, 'MP4 encoder unavailable'); })
    .catch(e => vidFailed.set(id, String(e && e.message || e)));
  return id;
}
function videoPush(id, frame) {
  if (vidFailed.has(id)) return null;
  const buf = frame.getBuffer('u8');
  let copy;
  try { copy = buf.data.slice().buffer; } finally { buf.release(); }
  const p = rpc('video_frame', { id, buf: copy }, [copy]);
  p.catch(e => { if (!vidFailed.has(id)) vidFailed.set(id, String(e && e.message || e)); });
  return p.catch(() => null);
}
async function videoAdd(id, frame) { return videoPush(id, frame); }

async function videoClose(id) {
  let res = null;
  try { res = await rpc('video_close', { id }); } catch (e) { vidFailed.set(id, vidFailed.get(id) || String(e && e.message || e)); }
  if (vidFailed.has(id)) post({ type: 'stderr', id: currentId, text: '[video] ' + vidFailed.get(id) + '\n' });
  if (!res) return null;
  py.FS.writeFile(res.name, new Uint8Array(res.bytes));
  return py.toPy([res.name, !!res.audio]);
}

// ---------------------------------------------------------------- init
async function init() {
  status('Python yükleniyor…');
  importScripts(PYODIDE_URL + 'pyodide.js');
  py = await loadPyodide({ indexURL: PYODIDE_URL });
  py.setStdout({ batched: s => post({ type: 'stdout', id: currentId, text: s + '\n' }) });
  py.setStderr({ batched: s => post({ type: 'stderr', id: currentId, text: s + '\n' }) });
  py.registerJsModule('nexus_js', {
    progress: t => status(String(t)),
    video_open: (w, h, fps, name, audio, sr) => videoOpen(w, h, fps, name, audio, sr),
    video_add: (id, frame) => videoAdd(id, frame),
    video_open_sync: (w, h, fps, name, audio, sr) => videoOpenSync(w, h, fps, name, audio, sr),
    video_push: (id, frame) => videoPush(id, frame),
    can_encode: () => typeof VideoEncoder !== 'undefined',
    ai_image: (prompt, w, h, seed) => rpc('ai_image', { prompt: String(prompt), width: w, height: h, seed: seed < 0 ? null : seed }).then(b => new Uint8Array(b)),
    ai_supported: () => rpc('ai_supported', {}),
    video_close: id => videoClose(id)
  });
  py.FS.mkdirTree('/nexuslib');
  py.FS.writeFile('/nexuslib/nexus.py', NEXUS_PY);
  py.FS.writeFile('/nexuslib/js_bridge_install.py', BRIDGE_PY);
  try {
    const r = await fetch(new URL('../py/nexus_shell.py?v=4.0', self.location.href));
    if (r.ok) py.FS.writeFile('/nexuslib/nexus_shell.py', await r.text());
  } catch (e) { /* shell unavailable: python still works */ }
  try {
    const r = await fetch(new URL('../py/nexus_art.py?v=4.4', self.location.href));
    if (r.ok) py.FS.writeFile('/nexuslib/nexus_art.py', await r.text());
  } catch (e) { /* design helpers unavailable */ }
  py.FS.mkdirTree('/out/term');
  py.runPython(SETUP_PY);
  termNS = py.toPy({ __name__: '__main__' });
  await py.loadPackage('micropip', { messageCallback: () => {} });
  post({ type: 'ready', version: py.version });
}

async function ensurePackages(code) {
  const imports = py.pyodide_py.code.find_imports(code).toJs();
  if (!imports.length) return imports;
  // the nexus design kit draws with Pillow + numpy and uses matplotlib's fonts
  if (imports.includes('nexus')) {
    status('Paketler: numpy, Pillow, matplotlib');
    try { await py.loadPackage(['numpy', 'pillow', 'matplotlib'], { messageCallback: () => {}, errorCallback: () => {} }); } catch (e) { }
  }
  await py.loadPackagesFromImports(code, { messageCallback: m => { if (/^Loading /.test(m)) status('Paket: ' + m.replace(/^Loading /, '').slice(0, 80)); }, errorCallback: () => {} });
  const missing = py.globals.get('_nx_missing')(py.toPy(imports)).toJs().filter(n => n !== 'nexus' && n !== 'nexus_js' && n !== 'js' && n !== 'pyodide');
  if (missing.length) {
    const micropip = py.pyimport('micropip');
    for (const name of missing) {
      const pkg = PIP_NAMES[name] || name;
      status('pip install ' + pkg);
      try { await micropip.install(pkg); } catch (e) { post({ type: 'stderr', id: currentId, text: `[pip] ${pkg}: ${String(e.message || e).split('\n').pop()}\n` }); }
    }
  }
  return imports;
}

function listFiles(dir) {
  const out = [];
  const walk = d => {
    for (const n of py.FS.readdir(d)) {
      if (n === '.' || n === '..') continue;
      const p = d + '/' + n;
      const st = py.FS.stat(p);
      if (py.FS.isDir(st.mode)) walk(p);
      else out.push({ path: p, name: p.slice(dir.length + 1), mtime: +st.mtime, size: st.size });
    }
  };
  walk(dir);
  return out;
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', mp4: 'video/mp4', webm: 'video/webm', wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', csv: 'text/csv', txt: 'text/plain', json: 'application/json', html: 'text/html', pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', zip: 'application/zip' };

function cleanError(e) {
  const msg = String((e && e.message) || e || 'Error');
  const lines = msg.split('\n').filter(l => !/\/lib\/python3\d+\.zip\/_pyodide|pyodide\/_base\.py|File "<exec>"|^\s+\^+\s*$/.test(l) || /File "<nexus>"/.test(l));
  return lines.join('\n').replace(/File "<exec>"/g, 'File "<nexus>"').trim().slice(-4000);
}

const sessionCwd = new Map();         // chat id -> current directory (cd persists like a real terminal)
const seenMaps = new Map();           // per terminal / chat session: files already reported
const sessions = new Map();           // chat id -> persistent Python namespace (like a notebook kernel)
function seenFor(key) { if (!seenMaps.has(key)) seenMaps.set(key, new Map()); return seenMaps.get(key); }
function cleanSid(sid) { return String(sid || 'default').replace(/[^\w-]/g, '').slice(0, 40) || 'default'; }
function sessionNS(sid) {
  if (!sessions.has(sid)) {
    if (sessions.size >= 6) {               // keep memory bounded: drop the oldest chat session
      const old = sessions.keys().next().value;
      try { sessions.get(old).destroy(); } catch (e) { }
      sessions.delete(old); seenMaps.delete('s:' + old);
    }
    sessions.set(sid, py.toPy({ __name__: '__main__' }));
  }
  return sessions.get(sid);
}

async function run(msg) {
  const { id, code, mode } = msg;
  const isShell = msg.lang === 'sh';
  currentId = id;
  const t0 = Date.now();
  try {
    await ready;
    status(isShell ? 'Terminal…' : 'Paketler hazırlanıyor…');
    const imports = isShell ? [] : await ensurePackages(code);
    const term = mode === 'term';
    const session = mode === 'session';
    const sid = cleanSid(msg.sid);
    const keep = term || session;            // persistent folder: only report new/changed files
    const seen = term ? seenFor('term') : session ? seenFor('s:' + sid) : null;
    const dir = term ? '/out/term' : session ? `/out/s_${sid}` : `/out/run${id}`;
    py.FS.mkdirTree(dir);
    let startDir = dir;
    if (session && sessionCwd.has(sid)) {
      const c = sessionCwd.get(sid);
      try { if (c.startsWith(dir) && py.FS.isDir(py.FS.stat(c).mode)) startDir = c; } catch (e) { }
    }
    py.runPython(`import os; os.chdir(${JSON.stringify(startDir)})`);
    if (imports.includes('PIL') || imports.includes('nexus')) py.runPython('_nx_patch_pil()');
    const ns = term ? termNS : session ? sessionNS(sid) : py.toPy({ __name__: '__main__' });
    status('Çalışıyor…');
    const source = isShell
      ? `import nexus_shell as _nx_sh\n_nx_sh.ENV['HOME'] = ${JSON.stringify(dir)}\n_nx_sh.ENV['PWD'] = __import__('os').getcwd()\nawait _nx_sh.main(${JSON.stringify(code)})`
      : py.globals.get('_nx_autoawait')(code);
    let result = await py.runPythonAsync(source, { globals: isShell ? py.globals : ns, filename: isShell ? '<shell>' : '<nexus>' });
    if (session) { try { sessionCwd.set(sid, py.runPython('import os; os.getcwd()')); } catch (e) { } }
    if (py.runPython("'nexus' in sys.modules")) await py.runPythonAsync('import nexus\nawait nexus._drain()');
    py.runPython('_nx_after()');
    let repr = null;
    if (keep && result !== undefined && result !== null) {
      try { repr = py.pyimport('builtins').repr(result); } catch (e) { repr = String(result); }
    }
    if (result && result.destroy) result.destroy();

    // collect output files (only new / changed ones in the terminal)
    const files = [];
    const transfer = [];
    let total = 0;
    for (const f of listFiles(dir)) {
      if (keep) {
        const key = f.path;
        if (seen.get(key) === f.mtime + ':' + f.size) continue;
        seen.set(key, f.mtime + ':' + f.size);
      }
      if (total + f.size > 400 * 1024 * 1024) break;
      const data = py.FS.readFile(f.path);
      total += data.byteLength;
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      files.push({ name: f.name, mime: MIME[ext] || 'application/octet-stream', data: data.buffer });
      transfer.push(data.buffer);
    }
    if (!keep) {
      try { for (const f of listFiles(dir)) py.FS.unlink(f.path); } catch (e) { }
    }
    post({ type: 'done', id, files, repr, ms: Date.now() - t0 }, transfer);
  } catch (e) {
    let error = cleanError(e);
    if (isShell) { const m = String((e && e.message) || e).match(/RuntimeError: (exit code \d+)/); if (m) error = m[1]; }
    post({ type: 'error', id, error, ms: Date.now() - t0 });
  } finally {
    currentId = null;
  }
}

self.onmessage = async ev => {
  const msg = ev.data || {};
  if (msg.type === 'rpcResult') {
    const w = rpcWaiting.get(msg.rid);
    if (w) { rpcWaiting.delete(msg.rid); msg.error ? w.reject(new Error(msg.error)) : w.resolve(msg.result); }
    return;
  }
  if (msg.type === 'init') { if (!ready) ready = init().catch(e => { post({ type: 'fatal', error: String(e.message || e) }); throw e; }); return; }
  if (msg.type === 'run') return run(msg);
  if (msg.type === 'put') {
    try {
      await ready;
      const sid = cleanSid(msg.sid);
      const dir = `/out/s_${sid}`;
      py.FS.mkdirTree(dir);
      const seen = seenFor('s:' + sid);
      for (const f of msg.files || []) {
        const name = String(f.name || 'file').split(/[\\/]/).pop().replace(/^\.+/, '').slice(0, 120) || 'file';
        const path = dir + '/' + name;
        py.FS.writeFile(path, new Uint8Array(f.data));
        const st = py.FS.stat(path);
        seen.set(path, +st.mtime + ':' + st.size);   // inputs are not reported back as outputs
      }
      post({ type: 'done', id: msg.id, files: [], repr: null, ms: 0 });
    } catch (e) { post({ type: 'error', id: msg.id, error: String(e.message || e) }); }
    return;
  }
  if (msg.type === 'complete') {
    try { await ready; post({ type: 'complete', id: msg.id, ok: !!py.globals.get('_nx_complete')(msg.code) }); }
    catch (e) { post({ type: 'complete', id: msg.id, ok: true }); }
    return;
  }
  if (msg.type === 'pip') {
    currentId = msg.id;
    try {
      await ready;
      const micropip = py.pyimport('micropip');
      for (const p of msg.packages) {
        status('Paket: ' + p);
        try { await py.loadPackage(p, { messageCallback: () => {} }); } catch (e) { }
        if (py.globals.get('_nx_missing')(py.toPy([p.replace(/-/g, '_')])).toJs().length) await micropip.install(p);
        post({ type: 'stdout', id: msg.id, text: `✓ ${p}\n` });
      }
      post({ type: 'done', id: msg.id, files: [], repr: null, ms: 0 });
    } catch (e) { post({ type: 'error', id: msg.id, error: cleanError(e) }); }
    currentId = null;
  }
};
