"""nexus design helpers — good-looking images & videos with a few lines (Pillow + numpy).

    from nexus import *          # canvas, text, gradient, glow, animate, music, ease ...
    img = canvas(1080, 1080, bg=("#0f2027", "#2c5364"))
    glow(img, (540, 380), 420, "#4fc3f7", 0.6)
    text(img, "BAŞLIK", (540, 420), 110, bold=True, shadow=True)
    save(img, "poster.png")

    def frame(t, s):              # t: 0→1 progress, s: seconds
        img = canvas(1280, 720, bg=("#141e30", "#243b55"))
        particles(img, s, n=60, color="#ffffff")
        a = fade(s, 0.3, 1.2)     # 0→1 between 0.3 s and 1.5 s
        text(img, "Merhaba", (640, 360 - 40 * (1 - a)), 96, bold=True, alpha=a, glow="#6ec6ff")
        return img
    animate(frame, seconds=8, name="intro.mp4", music="calm")
"""
import math, random

PALETTES = {
    "sunset": ["#ff7e5f", "#feb47b", "#ffcc70", "#6a3093", "#2b1055"],
    "ocean": ["#0f2027", "#203a43", "#2c5364", "#4fc3f7", "#e0f7fa"],
    "neon": ["#0d0221", "#261447", "#ff3864", "#2de2e6", "#f6019d"],
    "forest": ["#0b3d2e", "#1e6f50", "#6fb98f", "#c8e6c9", "#f1f8e9"],
    "royal": ["#141e30", "#243b55", "#d4af37", "#f5e6c4", "#ffffff"],
    "candy": ["#ffafbd", "#ffc3a0", "#c9ffbf", "#a1c4fd", "#c2e9fb"],
    "fire": ["#1a0000", "#7a0000", "#e63900", "#ff9a00", "#ffe066"],
    "mono": ["#0a0a0a", "#2b2b2b", "#7a7a7a", "#d9d9d9", "#ffffff"],
    "tech": ["#020024", "#090979", "#00d4ff", "#7cffcb", "#ffffff"],
    "pastel": ["#fdfcfb", "#e2d1c3", "#cfd9df", "#a1c4fd", "#fbc2eb"],
}

def _np():
    import numpy as np
    return np

def color(c, alpha=None):
    """'#ff8800', '#f80', (255,136,0), 'white' → (r, g, b[, a])."""
    from PIL import ImageColor
    if isinstance(c, str):
        c = ImageColor.getrgb(c)
    c = tuple(int(v) for v in c)
    if alpha is not None:
        base = c[3] / 255 if len(c) > 3 else 1.0   # keep the colour's own transparency, e.g. (0,0,0,120) or "#00000080"
        return c[:3] + (int(max(0, min(1, alpha * base)) * 255),)
    return c

def palette(name="sunset"):
    return [color(c) for c in PALETTES.get(name, PALETTES["sunset"])]

# ---------------------------------------------------------------- motion
def clamp(x, a=0.0, b=1.0):
    return a if x < a else b if x > b else x

def lerp(a, b, t):
    if isinstance(a, (tuple, list)):
        return tuple(int(round(x + (y - x) * t)) for x, y in zip(a, b))
    return a + (b - a) * t

def ease(t, kind="in_out"):
    t = clamp(t)
    if kind == "linear": return t
    if kind == "in": return t * t * t
    if kind == "out": return 1 - (1 - t) ** 3
    if kind == "out_back":
        c1 = 1.70158; c3 = c1 + 1
        return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2
    if kind == "out_elastic":
        if t in (0, 1): return t
        return 2 ** (-10 * t) * math.sin((t * 10 - 0.75) * (2 * math.pi) / 3) + 1
    if kind == "out_bounce":
        n, d = 7.5625, 2.75
        if t < 1 / d: return n * t * t
        if t < 2 / d: t -= 1.5 / d; return n * t * t + 0.75
        if t < 2.5 / d: t -= 2.25 / d; return n * t * t + 0.9375
        t -= 2.625 / d; return n * t * t + 0.984375
    return 0.5 - 0.5 * math.cos(math.pi * t)   # in_out (sine)

def fade(s, start, dur=0.8, kind="out"):
    """0→1 while seconds s goes from start to start+dur (eased)."""
    return ease((s - start) / max(1e-6, dur), kind)

def fade_out(s, end, dur=0.8, kind="in_out"):
    """1→0 while s goes from end-dur to end."""
    return 1 - ease((s - (end - dur)) / max(1e-6, dur), kind)

# ---------------------------------------------------------------- backgrounds
def gradient(w, h, colors=("#141e30", "#243b55"), direction="vertical"):
    """Smooth multi-stop gradient: vertical | horizontal | diagonal | radial."""
    from PIL import Image
    np = _np()
    cols = np.array([color(c)[:3] for c in colors], dtype=np.float32)
    if direction == "radial":
        y, x = np.mgrid[0:h, 0:w].astype(np.float32)
        t = np.sqrt(((x - w / 2) / (w / 2)) ** 2 + ((y - h / 2) / (h / 2)) ** 2) / math.sqrt(2)
    elif direction == "horizontal":
        t = np.tile(np.linspace(0, 1, w, dtype=np.float32), (h, 1))
    elif direction == "diagonal":
        y, x = np.mgrid[0:h, 0:w].astype(np.float32)
        t = (x / max(1, w - 1) + y / max(1, h - 1)) / 2
    else:
        t = np.tile(np.linspace(0, 1, h, dtype=np.float32)[:, None], (1, w))
    t = np.clip(t, 0, 1) * (len(cols) - 1)
    i = np.minimum(t.astype(np.int32), len(cols) - 2) if len(cols) > 1 else np.zeros_like(t, dtype=np.int32)
    f = (t - i)[..., None]
    if len(cols) == 1:
        arr = np.broadcast_to(cols[0], (h, w, 3))
    else:
        arr = cols[i] * (1 - f) + cols[i + 1] * f
    # tiny dither removes banding
    arr = arr + np.random.default_rng(7).uniform(-1.2, 1.2, arr.shape)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB").convert("RGBA")

_BG_CACHE = {}

def canvas(w=1280, h=720, bg="#111827", direction="vertical"):
    """New RGBA image. bg: a color, a tuple/list of colors (gradient) or a palette name. Gradients are cached (fast per frame)."""
    from PIL import Image
    if isinstance(bg, str) and bg in PALETTES:
        bg = PALETTES[bg][:2]
    if isinstance(bg, (list, tuple)) and bg and isinstance(bg[0], (str, tuple, list)):
        key = (w, h, tuple(str(c) for c in bg), direction)
        if key not in _BG_CACHE:
            if len(_BG_CACHE) > 8:
                _BG_CACHE.clear()
            _BG_CACHE[key] = gradient(w, h, bg, direction)
        return _BG_CACHE[key].copy()
    return Image.new("RGBA", (w, h), color(bg, 1.0))

def _layer(img):
    from PIL import Image
    return Image.new("RGBA", img.size, (0, 0, 0, 0))

def _region(img, x0, y0, x1, y1, pad=0):
    W, H = img.size
    x0, y0 = max(0, int(x0 - pad)), max(0, int(y0 - pad))
    x1, y1 = min(W, int(math.ceil(x1 + pad))), min(H, int(math.ceil(y1 + pad)))
    return (x0, y0, max(x0 + 1, x1), max(y0 + 1, y1))

def _merge(img, layer, alpha=1.0, dest=(0, 0)):
    if alpha < 1.0:
        a = layer.getchannel("A").point(lambda v: int(v * max(0.0, alpha)))
        layer.putalpha(a)
    img.alpha_composite(layer, dest=(int(dest[0]), int(dest[1])))
    return img

# ---------------------------------------------------------------- text
def font(size=48, bold=False):
    from PIL import ImageFont
    import os
    try:
        import matplotlib
        p = os.path.join(matplotlib.get_data_path(), "fonts", "ttf", "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf")
        return ImageFont.truetype(p, int(size))
    except Exception:
        try:
            return ImageFont.load_default(size=int(size))
        except Exception:
            return ImageFont.load_default()

def _wrap(draw, txt, fnt, max_width):
    if not max_width:
        return str(txt).split("\n")
    lines = []
    for para in str(txt).split("\n"):
        cur = ""
        for word in para.split(" "):
            test = (cur + " " + word).strip()
            if draw.textlength(test, font=fnt) <= max_width or not cur:
                cur = test
            else:
                lines.append(cur); cur = word
        lines.append(cur)
    return lines

def _fit_lines(probe, txt, size, bold, max_width, W):
    """Wrap text; short titles shrink to stay on one line (no "UÇAN / ARABA" breaks); nothing runs off the image."""
    fnt = font(size, bold)
    lines = _wrap(probe, txt, fnt, max_width)
    if max_width and len(lines) > 1 and len(str(txt).split()) <= 4 and "\n" not in str(txt):
        s0 = size
        while len(lines) > 1 and size > s0 * 0.55:
            size = max(8, int(size * 0.92)); fnt = font(size, bold); lines = _wrap(probe, txt, fnt, max_width)
    while size > 10 and max(probe.textlength(l, font=fnt) for l in lines) > W * 0.94:
        size = int(size * 0.92); fnt = font(size, bold); lines = _wrap(probe, txt, fnt, max_width)
    return fnt, lines, size

def text(img, txt, xy=None, size=56, color_="#ffffff", bold=False, anchor="mm", align="center",
         shadow=True, glow=None, stroke=0, stroke_color="#000000", max_width=None, alpha=1.0,
         line_spacing=1.18, fit=False, **kw):
    """Crisp text with soft drop shadow / glow / outline, auto-wrap (max_width) and fade (alpha).
    xy defaults to the image centre; anchor 'mm' = centred on xy. Returns the text box (x0, y0, x1, y1)."""
    from PIL import ImageDraw, ImageFilter
    if "color" in kw:
        color_ = kw.pop("color")
    if alpha <= 0:
        return (0, 0, 0, 0)
    W, H = img.size
    if xy is None:
        xy = (W / 2, H / 2)
    fnt = font(size, bold)
    probe = ImageDraw.Draw(img)
    if max_width is None and fit:
        max_width = W * 0.86
    fnt, lines, size = _fit_lines(probe, txt, size, bold, max_width, W)
    lh = size * line_spacing
    block_h = lh * (len(lines) - 1) + size
    widths = [probe.textlength(l, font=fnt) for l in lines]
    bw = max(widths) if widths else 0
    x, y = xy
    h_anchor, v_anchor = anchor[0], anchor[1]
    left = x - bw / 2 if h_anchor == "m" else (x - bw if h_anchor == "r" else x)
    top = y - block_h / 2 if v_anchor == "m" else (y - block_h if v_anchor in ("b", "d") else y)
    # never let text run off the picture (e.g. a title anchored too close to an edge)
    m_ = max(8, int(min(W, H) * 0.03))
    if bw < W - 2 * m_:
        left = min(max(left, m_), W - m_ - bw)
    if block_h < H - 2 * m_:
        top = min(max(top, m_), H - m_ - block_h)
    pos = []
    for i, l in enumerate(lines):
        lw = widths[i]
        lx = left + (bw - lw) / 2 if align == "center" else (left + bw - lw if align == "right" else left)
        pos.append((lx, top + i * lh, l))
    from PIL import Image
    fill = color(color_, 1.0)
    br = max(2, size // (8 if glow else 14))
    off = max(2, size // 22) if shadow else 0
    rx0, ry0, rx1, ry1 = _region(img, left, top - size * 0.1, left + bw, top + block_h + size * 0.3, pad=br * 3 + off + stroke + 4)
    rw, rh = rx1 - rx0, ry1 - ry0
    if shadow or glow:
        sh = Image.new("RGBA", (rw, rh), (0, 0, 0, 0)); d = ImageDraw.Draw(sh)
        sc = color(glow, 1.0) if glow else (0, 0, 0, 170)
        for lx, ly, l in pos:
            d.text((lx + off - rx0, ly + off - ry0), l, font=fnt, fill=sc, stroke_width=stroke)
        sh = sh.filter(ImageFilter.GaussianBlur(br))
        if glow:
            _merge(img, sh.copy(), alpha * 0.6, (rx0, ry0))
        _merge(img, sh, alpha * (1.0 if glow else 0.85), (rx0, ry0))
    lay = Image.new("RGBA", (rw, rh), (0, 0, 0, 0)); d = ImageDraw.Draw(lay)
    for lx, ly, l in pos:
        d.text((lx - rx0, ly - ry0), l, font=fnt, fill=fill, stroke_width=stroke, stroke_fill=color(stroke_color, 1.0))
    _merge(img, lay, alpha, (rx0, ry0))
    box = (int(left), int(top), int(left + bw), int(top + block_h))
    _check_overlap(img, box, txt)
    return box

_WARNED = set()

def _check_overlap(img, box, txt):
    """Warn (in the run output) when two texts on the same image overlap — the model then fixes the layout."""
    if getattr(img, "_nx_quiet", False):
        return
    boxes = img.info.setdefault("_nx_boxes", [])
    x0, y0, x1, y1 = box
    for (a0, b0, a1, b1), other in boxes:
        iw, ih = min(x1, a1) - max(x0, a0), min(y1, b1) - max(y0, b0)
        if iw > 0 and ih > 0:
            small = max(1, min((x1 - x0) * (y1 - y0), (a1 - a0) * (b1 - b0)))
            key = (str(txt)[:30], str(other)[:30])
            if iw * ih / small > 0.12 and key not in _WARNED:
                _WARNED.add(key)
                print(f"[layout] WARNING: text '{str(txt)[:30]}' overlaps '{str(other)[:30]}' — move it below the previous box "
                      f"(text() returns its box; place the next text at box[3] + gap, or use stack()).")
    boxes.append((box, txt))

def measure(img, txt, size=56, bold=False, max_width=None):
    """(width, height) a text block will take — for layout before drawing."""
    from PIL import ImageDraw
    probe = ImageDraw.Draw(img)
    fnt, lines, size = _fit_lines(probe, txt, size, bold, max_width, img.size[0])
    return (max(probe.textlength(l, font=fnt) for l in lines), size * 1.18 * (len(lines) - 1) + size)

def stack(img, items, xy=None, gap=28, **common):
    """Place several texts under each other without overlapping, centred on xy as a group.
    items: ["Title", "Subtitle"] or [("Title", {"size": 120, "bold": True}), ("Subtitle", {"size": 44})]. Returns the boxes."""
    W, H = img.size
    cx, cy = xy if xy else (W / 2, H / 2)
    norm = [(it, {}) if isinstance(it, str) else (it[0], dict(it[1])) for it in items]
    sizes = [dict(common, **o) for _, o in norm]
    for i, o in enumerate(sizes):
        o.setdefault("size", 96 if i == 0 else 44); o.setdefault("bold", i == 0)
    hs = [measure(img, t, o["size"], o["bold"], o.get("max_width"))[1] for (t, _), o in zip(norm, sizes)]
    y = cy - (sum(hs) + gap * (len(hs) - 1)) / 2
    boxes = []
    for (t, _), o, h in zip(norm, sizes, hs):
        o = dict(o); o.pop("anchor", None)
        b = text(img, t, (cx, y), anchor="mt", **o)
        boxes.append(b); y = b[3] + gap
    return boxes

# ---------------------------------------------------------------- shapes (anti-aliased)
def _aa(img, draw_fn, alpha=1.0, blur=0, ss=3, box=None):
    """Draw at 3x inside the shape's box, then downsample → smooth edges (fast: only the box is processed)."""
    from PIL import Image, ImageDraw, ImageFilter
    W, H = img.size
    x0, y0, x1, y1 = _region(img, *(box or (0, 0, W, H)), pad=blur * 3 + 4)
    w, h = x1 - x0, y1 - y0
    big = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
    draw_fn(ImageDraw.Draw(big), ss, x0, y0)
    lay = big.resize((w, h), Image.LANCZOS)
    if blur:
        lay = lay.filter(ImageFilter.GaussianBlur(blur))
    return _merge(img, lay, alpha, (x0, y0))

def rect(img, box, fill="#ffffff", radius=24, outline=None, width=0, alpha=1.0, shadow=False):
    x0, y0, x1, y1 = box
    if shadow:
        off = max(4, int((y1 - y0) * 0.05))
        _aa(img, lambda d, s, ox, oy: d.rounded_rectangle([(x0 + off - ox) * s, (y0 + off * 1.6 - oy) * s, (x1 + off - ox) * s, (y1 + off * 1.6 - oy) * s], radius * s, fill=(0, 0, 0, 120)),
            alpha, blur=off * 1.5, ss=1, box=(x0, y0, x1 + off, y1 + off * 1.6))
    _aa(img, lambda d, s, ox, oy: d.rounded_rectangle([(x0 - ox) * s, (y0 - oy) * s, (x1 - ox) * s, (y1 - oy) * s], radius * s, fill=color(fill, 1.0) if fill else None,
                                                      outline=color(outline, 1.0) if outline else None, width=int(width * s)), alpha, box=box)
    return img

def circle(img, center, r, fill="#ffffff", outline=None, width=0, alpha=1.0, blur=0):
    cx, cy = center
    _aa(img, lambda d, s, ox, oy: d.ellipse([(cx - r - ox) * s, (cy - r - oy) * s, (cx + r - ox) * s, (cy + r - oy) * s], fill=color(fill, 1.0) if fill else None,
                                            outline=color(outline, 1.0) if outline else None, width=int(width * s)), alpha, blur, box=(cx - r, cy - r, cx + r, cy + r))
    return img

def polygon(img, points, fill="#ffffff", alpha=1.0):
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    _aa(img, lambda d, s, ox, oy: d.polygon([((x - ox) * s, (y - oy) * s) for x, y in points], fill=color(fill, 1.0)), alpha, box=(min(xs), min(ys), max(xs), max(ys)))
    return img

def line(img, points, fill="#ffffff", width=4, alpha=1.0):
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    _aa(img, lambda d, s, ox, oy: d.line([((x - ox) * s, (y - oy) * s) for x, y in points], fill=color(fill, 1.0), width=int(width * s), joint="curve"), alpha,
        box=(min(xs) - width, min(ys) - width, max(xs) + width, max(ys) + width))
    return img

# ---------------------------------------------------------------- light & texture
def glow(img, center, radius, color_="#ffffff", strength=0.6):
    """Soft additive light spot (sun, lamp, highlight)."""
    from PIL import Image
    np = _np()
    cx, cy = center
    x0, y0, x1, y1 = _region(img, cx - radius, cy - radius, cx + radius, cy + radius)
    y, x = np.ogrid[y0:y1, x0:x1]
    d = np.sqrt((x - cx) ** 2 + (y - cy) ** 2) / max(1, radius)
    m = np.clip(1 - d, 0, 1) ** 2 * strength
    c = np.array(color(color_)[:3], dtype=np.float32)
    part = np.asarray(img.crop((x0, y0, x1, y1))).astype(np.float32)
    part[..., :3] = np.clip(part[..., :3] + m[..., None] * c, 0, 255)
    img.paste(Image.fromarray(part.astype(np.uint8), "RGBA"), (x0, y0))
    return img

_VIG = {}

def vignette(img, strength=0.45):
    from PIL import Image
    np = _np()
    W, H = img.size
    key = (W, H, round(strength, 3))
    if key not in _VIG:
        y, x = np.ogrid[0:H, 0:W]
        d = np.sqrt(((x - W / 2) / (W / 2)) ** 2 + ((y - H / 2) / (H / 2)) ** 2) / math.sqrt(2)
        _VIG.clear(); _VIG[key] = (1 - np.clip(d, 0, 1) ** 2 * strength).astype(np.float32)
    m = _VIG[key]
    arr = np.asarray(img).astype(np.float32)
    arr[..., :3] *= m[..., None]
    img.paste(Image.fromarray(arr.astype(np.uint8), "RGBA"))
    return img

def grain(img, amount=0.035, seed=None):
    from PIL import Image
    np = _np()
    arr = np.asarray(img).astype(np.int16)
    n = np.random.default_rng(seed).normal(0, 255 * amount, arr.shape[:2]).astype(np.int16)
    arr[..., :3] = np.clip(arr[..., :3] + n[..., None], 0, 255)
    img.paste(Image.fromarray(arr.astype(np.uint8), "RGBA"))
    return img

def blur(img, radius=6):
    from PIL import ImageFilter
    return img.filter(ImageFilter.GaussianBlur(radius))

def particles(img, s=0.0, n=50, color_="#ffffff", size=(2, 7), speed=18, seed=3, alpha=0.7):
    """Drifting bokeh / dust / snow particles. s = seconds (animate them by passing the frame time)."""
    rnd = random.Random(seed)
    W, H = img.size
    from PIL import ImageDraw, ImageFilter
    lay = _layer(img); d = ImageDraw.Draw(lay)
    c = color(color_)
    for i in range(n):
        x0, y0 = rnd.uniform(0, W), rnd.uniform(0, H)
        r = rnd.uniform(*size)
        sp = speed * rnd.uniform(0.4, 1.4)
        x = (x0 + math.sin(s * 0.7 + i) * 18) % W
        y = (y0 - s * sp) % H
        a = int(255 * (0.35 + 0.65 * abs(math.sin(s * 0.9 + i * 1.7))))
        d.ellipse([x - r * 1.8, y - r * 1.8, x + r * 1.8, y + r * 1.8], fill=c[:3] + (a // 5,))
        d.ellipse([x - r, y - r, x + r, y + r], fill=c[:3] + (a,))
    return _merge(img, lay, alpha)

def stars(img, n=180, seed=11, twinkle=0.0):
    rnd = random.Random(seed)
    W, H = img.size
    from PIL import ImageDraw
    lay = _layer(img); d = ImageDraw.Draw(lay)
    for i in range(n):
        x, y, r = rnd.uniform(0, W), rnd.uniform(0, H * 0.85), rnd.choice([0.6, 0.8, 1.0, 1.4, 1.9])
        a = int(255 * (0.45 + 0.55 * abs(math.sin(twinkle * 2 + i))))
        d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 255, 255, a))
    return _merge(img, lay)

def paste(img, other, xy, scale=1.0, rotate=0.0, alpha=1.0, anchor="mm"):
    """Paste another image/sprite with scale, rotation, fade; xy is its centre (anchor 'mm')."""
    from PIL import Image
    o = other.convert("RGBA")
    if scale != 1.0:
        o = o.resize((max(1, int(o.width * scale)), max(1, int(o.height * scale))), Image.LANCZOS)
    if rotate:
        o = o.rotate(rotate, resample=Image.BICUBIC, expand=True)
    x, y = xy
    if anchor == "mm":
        x, y = x - o.width / 2, y - o.height / 2
    lay = _layer(img)
    lay.paste(o, (int(x), int(y)), o)
    return _merge(img, lay, alpha)

def kenburns(img, t, size=None, zoom=(1.0, 1.15), pan=(0.0, 0.0), kind="in_out"):
    """Cinematic slow zoom/pan over a photo (Ken Burns). t: 0→1 progress within the scene.
    zoom=(start, end) e.g. (1.15, 1.0) zooms out; pan=(x, y) in -1..1 moves across the picture. Returns a new RGBA frame."""
    from PIL import Image
    W, H = size or img.size
    k = ease(t, kind)
    z = max(1.0, zoom[0] + (zoom[1] - zoom[0]) * k)
    iw, ih = img.size
    base = min(iw / W, ih / H)
    cw, ch = W * base / z, H * base / z
    cx = iw / 2 + pan[0] * (iw - cw) / 2 * (2 * k - 1)
    cy = ih / 2 + pan[1] * (ih - ch) / 2 * (2 * k - 1)
    box = (cx - cw / 2, cy - ch / 2, cx + cw / 2, cy + ch / 2)
    return img.convert("RGBA").resize((int(W), int(H)), Image.BILINEAR, box=box)

def crossfade(a, b, k):
    """Blend two same-size frames: k=0 → a, k=1 → b."""
    from PIL import Image
    k = clamp(k)
    if k <= 0: return a
    if k >= 1: return b
    return Image.blend(a.convert("RGBA"), b.convert("RGBA"), k)

def save(img, name="gorsel.png"):
    img.convert("RGB").save(name, quality=95) if name.lower().endswith((".jpg", ".jpeg")) else img.save(name)
    return name

# ---------------------------------------------------------------- music (royalty-free, generated)
_SCALES = {
    "calm":  (72, [[57, 60, 64, 69], [53, 57, 60, 65], [55, 59, 62, 67], [52, 55, 60, 64]], False),
    "happy": (112, [[60, 64, 67, 72], [57, 60, 64, 69], [53, 57, 60, 65], [55, 59, 62, 67]], True),
    "epic":  (90, [[50, 57, 62, 65], [46, 53, 58, 62], [48, 55, 60, 64], [45, 52, 57, 61]], True),
    "tech":  (124, [[57, 64, 69, 72], [57, 64, 69, 71], [53, 60, 65, 69], [55, 62, 67, 71]], True),
    "sad":   (64, [[57, 60, 64, 69], [50, 57, 62, 65], [52, 55, 59, 64], [57, 60, 64, 69]], False),
}

def music(seconds=10, mood="calm", sample_rate=44100, volume=0.5):
    """Soft background music (pads + bass + light beat) → stereo float32 array (2, N)."""
    np = _np()
    bpm, prog, beat = _SCALES.get(mood, _SCALES["calm"])
    sr = int(sample_rate); N = int(seconds * sr)
    t = np.arange(N, dtype=np.float32) / sr
    out = np.zeros((2, N), dtype=np.float32)
    bar = 4 * 60 / bpm
    hz = lambda m: 440.0 * 2 ** ((m - 69) / 12)
    for b in range(int(seconds / bar) + 1):
        chord = prog[b % len(prog)]
        s0, s1 = int(b * bar * sr), min(N, int((b + 1) * bar * sr + 0.4 * sr))
        if s0 >= N: break
        tt = t[s0:s1] - t[s0]
        env = np.minimum(1, tt / 0.6) * np.exp(-tt * 0.35)
        for k, m in enumerate(chord):
            f = hz(m)
            w = (np.sin(2 * np.pi * f * tt) + 0.35 * np.sin(2 * np.pi * f * 2.003 * tt) + 0.15 * np.sin(2 * np.pi * f * 0.5 * tt)) * env * 0.09
            pan = 0.35 + 0.3 * (k % 2)
            out[0, s0:s1] += w * (1 - pan) * 2; out[1, s0:s1] += w * pan * 2
        fb = hz(chord[0] - 12)
        bass = np.sin(2 * np.pi * fb * tt) * np.exp(-tt * 1.2) * 0.22
        out[:, s0:s1] += bass
    if beat:
        step = 60 / bpm
        rng = np.random.default_rng(5)
        for i in range(int(seconds / step)):
            s0 = int(i * step * sr)
            n = min(N - s0, int(0.25 * sr))
            if n <= 0: break
            tt = np.arange(n) / sr
            kick = np.sin(2 * np.pi * (55 + 90 * np.exp(-tt * 30)) * tt) * np.exp(-tt * 9) * (0.42 if i % 2 == 0 else 0.0)
            hat_n = min(n, int(0.05 * sr))
            hat = np.zeros(n, dtype=np.float32)
            hat[:hat_n] = rng.normal(0, 1, hat_n) * np.exp(-np.arange(hat_n) / sr * 70) * 0.05
            out[:, s0:s0 + n] += (kick + hat)[None, :]
    fade_n = int(min(1.5, seconds / 4) * sr)
    ramp = np.linspace(0, 1, fade_n, dtype=np.float32)
    out[:, :fade_n] *= ramp; out[:, N - fade_n:] *= ramp[::-1]
    peak = float(np.abs(out).max()) or 1.0
    return (out / peak * volume).astype(np.float32)

def tone(freq=880, seconds=0.25, sample_rate=44100, volume=0.4):
    """Short UI 'ding' / whoosh-like sound effect."""
    np = _np()
    t = np.arange(int(seconds * sample_rate)) / sample_rate
    return (np.sin(2 * np.pi * freq * t) * np.exp(-t * 12) * volume).astype(np.float32)


# Friendly keyword aliases: color= / colour= / fill= all work, unknown extras are ignored with a note.
def _friendly(fn):
    import functools, inspect
    params = inspect.signature(fn).parameters
    has_kw = any(p.kind == p.VAR_KEYWORD for p in params.values())
    aliases = {"color": ("color_", "fill"), "colour": ("color_", "fill"), "fill": ("fill", "color_"),
               "radius": ("radius", "r"), "r": ("r", "radius"), "font_size": ("size",), "pos": ("xy", "center"),
               "position": ("xy", "center"), "center": ("center", "xy"), "opacity": ("alpha",), "amount": ("amount", "strength"),
               "strength": ("strength", "amount")}

    @functools.wraps(fn)
    def wrapper(*args, **kw):
        if not has_kw:
            for k in list(kw):
                if k in params:
                    continue
                for target in aliases.get(k, ()):
                    if target in params and target not in kw:
                        kw[target] = kw.pop(k)
                        break
                else:
                    print(f"[nexus] {fn.__name__}(): ignored unknown argument '{k}'")
                    kw.pop(k)
        return fn(*args, **kw)
    return wrapper


for _n in ("kenburns", "crossfade", "canvas", "gradient", "rect", "circle", "polygon", "line", "glow", "vignette", "grain", "blur",
           "particles", "stars", "paste", "music", "tone", "fade", "fade_out", "ease", "save"):
    globals()[_n] = _friendly(globals()[_n])
del _n
