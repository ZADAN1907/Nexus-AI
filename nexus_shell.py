"""Nexus shell — a Linux-like shell for the assistant's sandbox (runs inside Pyodide in the browser).

Supports pipes (|), redirects (> >> < 2> 2>&1), && || ;, $VAR / ${VAR} / $?, ~, globbing,
quoting, comments and ~45 common commands (ls, cd, cat, grep, find, sed, sort, zip, tar, python, pip …).
It is not a real Linux kernel: there is no apt, gcc, node or network access.
"""
import os, sys, io, re, shlex, glob, fnmatch, time, shutil, stat as _stat, hashlib, base64, zipfile, tarfile, difflib, platform, math

ENV = {"HOME": "/home/user", "USER": "user", "SHELL": "/bin/bash", "PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8", "TERM": "xterm-256color"}
STATE = {"last": 0, "history": []}
NOT_AVAILABLE = {"apt", "apt-get", "yum", "dnf", "brew", "sudo", "gcc", "g++", "cc", "clang", "make", "cmake", "node", "npm", "npx", "java", "javac",
                 "go", "cargo", "rustc", "docker", "systemctl", "service", "ssh", "scp", "git", "ffmpeg", "convert", "magick", "vim", "vi", "nano", "less", "more",
                 "top", "htop", "kill", "ps", "mount", "chmod", "chown", "ln", "nc", "ping", "dig", "nslookup", "ruby", "php", "perl", "R", "Rscript"}


class Exit(Exception):
    def __init__(self, code=0):
        self.code = code


class Ctx:
    """I/O of one command: stdin text in, stdout/stderr text out."""
    def __init__(self, stdin="", stream=False):
        self.stdin = stdin
        self.out = io.StringIO()
        self.err = io.StringIO()
        self.stream = stream          # last stage of a pipeline: print directly (live output)

    def write(self, s):
        if self.stream:
            sys.stdout.write(s)
        else:
            self.out.write(s)

    def error(self, s):
        if not s.endswith("\n"):
            s += "\n"
        if self.stream:
            sys.stderr.write(s)
        else:
            self.err.write(s)


# ------------------------------------------------------------------ helpers
def _p(path):
    return os.path.abspath(os.path.expanduser(path)) if path else os.getcwd()


def _opts(args, flags_with_value=()):
    """Tiny getopt: returns (set_of_flags, {flag: value}, positional)."""
    flags, vals, pos = set(), {}, []
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--":
            pos.extend(args[i + 1:]); break
        if a.startswith("--") and len(a) > 2:
            if "=" in a:
                k, v = a[2:].split("=", 1); vals[k] = v
            else:
                flags.add(a[2:])
        elif a.startswith("-") and len(a) > 1 and not re.match(r"^-\d+$", a):
            j = 1
            while j < len(a):
                c = a[j]
                if c in flags_with_value:
                    rest = a[j + 1:]
                    if rest:
                        vals[c] = rest
                    elif i + 1 < len(args):
                        i += 1; vals[c] = args[i]
                    break
                flags.add(c); j += 1
        else:
            pos.append(a)
        i += 1
    return flags, vals, pos


def _human(n):
    for unit in ("B", "K", "M", "G"):
        if n < 1024:
            return (f"{n:.0f}" if unit == "B" else f"{n:.1f}") + ("" if unit == "B" else unit)
        n /= 1024
    return f"{n:.1f}T"


def _read_inputs(ctx, files):
    if not files or files == ["-"]:
        return [("-", ctx.stdin)]
    out = []
    for f in files:
        try:
            with open(_p(f), encoding="utf-8", errors="replace") as fh:
                out.append((f, fh.read()))
        except IsADirectoryError:
            ctx.error(f"{f}: Is a directory")
        except FileNotFoundError:
            ctx.error(f"{f}: No such file or directory")
    return out


def _lines(text):
    return text.splitlines(keepends=True)


# ------------------------------------------------------------------ commands
CMDS = {}


def cmd(*names):
    def deco(fn):
        for n in names:
            CMDS[n] = fn
        return fn
    return deco


@cmd("pwd")
async def _pwd(a, ctx):
    ctx.write(os.getcwd() + "\n")


@cmd("cd")
async def _cd(a, ctx):
    target = a[0] if a else ENV["HOME"]
    if target == "-":
        target = ENV.get("OLDPWD", os.getcwd())
    path = _p(target)
    if not os.path.isdir(path):
        ctx.error(f"cd: {target}: No such file or directory"); return 1
    ENV["OLDPWD"] = os.getcwd()
    os.chdir(path)
    ENV["PWD"] = path


@cmd("echo")
async def _echo(a, ctx):
    newline, escapes = True, False
    while a and a[0] in ("-n", "-e", "-ne", "-en", "-E"):
        f = a.pop(0)
        if "n" in f: newline = False
        if "e" in f: escapes = True
    s = " ".join(a)
    if escapes:
        s = s.encode("utf-8").decode("unicode_escape").encode("latin-1", "replace").decode("utf-8", "replace") if s.isascii() else s.replace("\\n", "\n").replace("\\t", "\t")
    ctx.write(s + ("\n" if newline else ""))


@cmd("printf")
async def _printf(a, ctx):
    if not a:
        return
    fmt = a[0].replace("\\n", "\n").replace("\\t", "\t")
    vals = a[1:]
    try:
        n = max(1, fmt.count("%") - 2 * fmt.count("%%"))
        if not vals:
            ctx.write(fmt % ())
        while vals:
            chunk, vals = vals[:n], vals[n:]
            conv = []
            for v in chunk:
                try:
                    conv.append(int(v))
                except ValueError:
                    try: conv.append(float(v))
                    except ValueError: conv.append(v)
            conv += [""] * (n - len(conv))
            ctx.write(fmt % tuple(conv))
    except Exception:
        ctx.write(fmt)


@cmd("ls", "dir")
async def _ls(a, ctx):
    f, _, pos = _opts(a)
    show_all, long, human, recursive = "a" in f or "A" in f, "l" in f, "h" in f, "R" in f
    one = "1" in f or not ctx.stream          # like GNU ls: one name per line when piped
    by_time, by_size, rev = "t" in f, "S" in f, "r" in f
    targets = pos or ["."]
    code = 0

    def entries(d):
        names = os.listdir(d)
        if not show_all:
            names = [n for n in names if not n.startswith(".")]
        key = (lambda n: -os.stat(os.path.join(d, n)).st_mtime) if by_time else (lambda n: -os.stat(os.path.join(d, n)).st_size) if by_size else (lambda n: n.lower())
        names.sort(key=key)
        return names[::-1] if rev else names

    def fmt(d, names):
        if not long:
            return ("\n" if one else "  ").join(n + ("/" if os.path.isdir(os.path.join(d, n)) else "") for n in names) + ("\n" if names else "")
        rows = []
        for n in names:
            st = os.stat(os.path.join(d, n))
            kind = "d" if _stat.S_ISDIR(st.st_mode) else "-"
            size = _human(st.st_size) if human else str(st.st_size)
            rows.append(f"{kind}rw-r--r-- 1 user user {size:>8} {time.strftime('%b %d %H:%M', time.localtime(st.st_mtime))} {n}{'/' if kind == 'd' else ''}")
        return (f"total {len(names)}\n" if names else "") + "\n".join(rows) + ("\n" if rows else "")

    for i, t in enumerate(targets):
        path = _p(t)
        if not os.path.exists(path):
            ctx.error(f"ls: cannot access '{t}': No such file or directory"); code = 2; continue
        if os.path.isfile(path):
            ctx.write(fmt(os.path.dirname(path), [os.path.basename(path)])); continue
        if recursive:
            for root, dirs, files in os.walk(path):
                dirs.sort()
                ctx.write(f"{os.path.relpath(root, os.getcwd()) if root != path else t}:\n" + fmt(root, entries(root)) + "\n")
        else:
            if len(targets) > 1:
                ctx.write(f"{t}:\n")
            ctx.write(fmt(path, entries(path)))
    return code


@cmd("tree")
async def _tree(a, ctx):
    root = _p(a[0] if a else ".")
    count = [0, 0]

    def walk(d, prefix):
        names = sorted(n for n in os.listdir(d) if not n.startswith("."))
        for i, n in enumerate(names):
            last = i == len(names) - 1
            full = os.path.join(d, n)
            ctx.write(prefix + ("└── " if last else "├── ") + n + "\n")
            if os.path.isdir(full):
                count[0] += 1
                walk(full, prefix + ("    " if last else "│   "))
            else:
                count[1] += 1
    ctx.write((a[0] if a else ".") + "\n")
    walk(root, "")
    ctx.write(f"\n{count[0]} directories, {count[1]} files\n")


@cmd("cat")
async def _cat(a, ctx):
    f, _, pos = _opts(a)
    code = 0
    for name, text in _read_inputs(ctx, pos):
        if "n" in f:
            text = "".join(f"{i + 1:6}\t{l}" for i, l in enumerate(_lines(text)))
        ctx.write(text)
    return 1 if ctx.err.getvalue() else code


async def _head_tail(a, ctx, tail):
    f, v, pos = _opts([("-n" + x[1:]) if re.match(r"^-\d+$", x) else x for x in a], "nc")
    n = v.get("n", "10")
    from_start = tail and n.startswith("+")
    n = int(n.lstrip("+"))
    for name, text in _read_inputs(ctx, pos):
        if len(pos) > 1:
            ctx.write(f"==> {name} <==\n")
        if "c" in v:
            c = int(v["c"]); ctx.write(text[-c:] if tail else text[:c]); continue
        lines = _lines(text)
        part = lines[n - 1:] if from_start else (lines[-n:] if n else []) if tail else lines[:n]
        ctx.write("".join(part))


@cmd("head")
async def _head(a, ctx):
    return await _head_tail(a, ctx, False)


@cmd("tail")
async def _tail(a, ctx):
    return await _head_tail(a, ctx, True)


@cmd("wc")
async def _wc(a, ctx):
    f, _, pos = _opts(a)
    sel = [k for k in "lwc" if k in f] or ["l", "w", "c"]
    tot = {"l": 0, "w": 0, "c": 0}
    items = _read_inputs(ctx, pos)
    for name, text in items:
        vals = {"l": text.count("\n"), "w": len(text.split()), "c": len(text.encode("utf-8"))}
        for k in tot: tot[k] += vals[k]
        plain = len(sel) == 1 and len(items) == 1
        ctx.write(" ".join(str(vals[k]) if plain else f"{vals[k]:>7}" for k in sel) + (f" {name}" if name != "-" else "") + "\n")
    if len(items) > 1:
        ctx.write(" ".join(f"{tot[k]:>7}" for k in sel) + " total\n")


@cmd("grep", "egrep", "fgrep")
async def _grep(a, ctx):
    f, v, pos = _opts(a, "emA B C".replace(" ", ""))
    if "e" in v:
        pattern = v["e"]
    elif pos:
        pattern = pos.pop(0)
    else:
        ctx.error("usage: grep [-invrlcEFowq] PATTERN [FILE...]"); return 2
    if "F" in f:
        pattern = re.escape(pattern)
    if "w" in f:
        pattern = r"\b(?:" + pattern + r")\b"
    try:
        rx = re.compile(pattern, re.I if "i" in f else 0)
    except re.error as e:
        ctx.error(f"grep: invalid pattern: {e}"); return 2
    files = pos
    if ("r" in f or "R" in f) and not files:
        files = ["."]
    if "r" in f or "R" in f:
        expanded = []
        for t in files:
            if os.path.isdir(_p(t)):
                for root, _, fs in os.walk(_p(t)):
                    expanded += [os.path.relpath(os.path.join(root, x)) for x in sorted(fs)]
            else:
                expanded.append(t)
        files = expanded
    found = False
    maxc = int(v.get("m", "0") or 0)
    multi = len(files) > 1
    for name, text in _read_inputs(ctx, files):
        count = 0
        for i, line in enumerate(_lines(text)):
            hit = bool(rx.search(line))
            if hit != ("v" in f):
                count += 1; found = True
                if "q" in f: return 0
                if "l" in f or "c" in f: continue
                prefix = (f"{name}:" if multi else "") + (f"{i + 1}:" if "n" in f else "")
                if "o" in f and "v" not in f:
                    for m in rx.finditer(line): ctx.write(prefix + m.group(0) + "\n")
                else:
                    ctx.write(prefix + line + ("" if line.endswith("\n") else "\n"))
                if maxc and count >= maxc: break
        if "l" in f and count: ctx.write(name + "\n")
        if "c" in f: ctx.write((f"{name}:" if multi else "") + f"{count}\n")
    return 0 if found else 1


@cmd("find")
async def _find(a, ctx):
    roots = []
    while a and not a[0].startswith("-"):
        roots.append(a.pop(0))
    roots = roots or ["."]
    name = iname = typ = None
    maxdepth = None
    i = 0
    while i < len(a):
        if a[i] == "-name": name = a[i + 1]; i += 2
        elif a[i] == "-iname": iname = a[i + 1]; i += 2
        elif a[i] == "-type": typ = a[i + 1]; i += 2
        elif a[i] == "-maxdepth": maxdepth = int(a[i + 1]); i += 2
        else: i += 1
    for r in roots:
        base = _p(r)
        for root, dirs, files in os.walk(base):
            depth = 0 if root == base else os.path.relpath(root, base).count(os.sep) + 1
            dirs.sort()
            if maxdepth is not None and depth >= maxdepth:
                dirs[:] = []
            items = [(d, True) for d in dirs] + [(x, False) for x in sorted(files)]
            if root == base and (typ in (None, "d")) and not name and not iname:
                ctx.write(r + "\n")
            for n, isdir in items:
                if typ == "f" and isdir: continue
                if typ == "d" and not isdir: continue
                if name and not fnmatch.fnmatch(n, name): continue
                if iname and not fnmatch.fnmatch(n.lower(), iname.lower()): continue
                full = os.path.join(root, n)
                rel = os.path.join(r, os.path.relpath(full, base)) if r != "." else "./" + os.path.relpath(full, base)
                ctx.write(rel + "\n")


@cmd("mkdir")
async def _mkdir(a, ctx):
    f, _, pos = _opts(a)
    code = 0
    for d in pos:
        try:
            os.makedirs(_p(d), exist_ok="p" in f) if "p" in f else os.mkdir(_p(d))
        except FileExistsError:
            ctx.error(f"mkdir: cannot create directory '{d}': File exists"); code = 1
        except FileNotFoundError:
            ctx.error(f"mkdir: cannot create directory '{d}': No such file or directory"); code = 1
    return code


@cmd("rmdir")
async def _rmdir(a, ctx):
    for d in a:
        try: os.rmdir(_p(d))
        except OSError as e: ctx.error(f"rmdir: failed to remove '{d}': {e.strerror}"); return 1


@cmd("rm")
async def _rm(a, ctx):
    f, _, pos = _opts(a)
    code = 0
    for t in pos:
        path = _p(t)
        if path in ("/", "/home", os.path.expanduser("~")):
            ctx.error(f"rm: refusing to remove '{t}'"); code = 1; continue
        if not os.path.lexists(path):
            if "f" not in f: ctx.error(f"rm: cannot remove '{t}': No such file or directory"); code = 1
            continue
        if os.path.isdir(path):
            if "r" in f or "R" in f: shutil.rmtree(path)
            else: ctx.error(f"rm: cannot remove '{t}': Is a directory"); code = 1
        else:
            os.remove(path)
    return code


@cmd("touch")
async def _touch(a, ctx):
    for t in a:
        p = _p(t)
        if os.path.exists(p): os.utime(p)
        else: open(p, "a").close()


@cmd("cp")
async def _cp(a, ctx):
    f, _, pos = _opts(a)
    if len(pos) < 2:
        ctx.error("cp: missing destination file operand"); return 1
    *srcs, dst = pos
    dstp = _p(dst)
    for s in srcs:
        sp = _p(s)
        target = os.path.join(dstp, os.path.basename(sp)) if os.path.isdir(dstp) else dstp
        if os.path.isdir(sp):
            if not ("r" in f or "R" in f or "a" in f):
                ctx.error(f"cp: -r not specified; omitting directory '{s}'"); return 1
            shutil.copytree(sp, target, dirs_exist_ok=True)
        elif os.path.exists(sp):
            shutil.copy2(sp, target)
        else:
            ctx.error(f"cp: cannot stat '{s}': No such file or directory"); return 1


@cmd("mv")
async def _mv(a, ctx):
    _, _, pos = _opts(a)
    if len(pos) < 2:
        ctx.error("mv: missing destination file operand"); return 1
    *srcs, dst = pos
    for s in srcs:
        if not os.path.exists(_p(s)):
            ctx.error(f"mv: cannot stat '{s}': No such file or directory"); return 1
        shutil.move(_p(s), _p(dst))


@cmd("du")
async def _du(a, ctx):
    f, _, pos = _opts(a)
    for t in pos or ["."]:
        p = _p(t); total = 0
        if os.path.isfile(p): total = os.path.getsize(p)
        for root, _, files in os.walk(p):
            for x in files:
                try: total += os.path.getsize(os.path.join(root, x))
                except OSError: pass
        ctx.write(f"{_human(total) if 'h' in f else max(1, total // 1024)}\t{t}\n")


@cmd("df")
async def _df(a, ctx):
    ctx.write("Filesystem      Size  Used Avail Use% Mounted on\nmemfs           2.0G     -     -    - /\n")


@cmd("free")
async def _free(a, ctx):
    ctx.write("Browser sandbox — memory is managed by the browser (WebAssembly, up to ~2-4 GB).\n")


@cmd("sort")
async def _sort(a, ctx):
    f, v, pos = _opts(a, "tk")
    text = "".join(t for _, t in _read_inputs(ctx, pos))
    lines = text.splitlines()
    key = None
    if "k" in v:
        col = int(re.match(r"\d+", v["k"]).group()) - 1
        sep = v.get("t")
        key = lambda l: (l.split(sep) if sep else l.split())[col] if len(l.split(sep) if sep else l.split()) > col else ""
    base = key or (lambda l: l)

    def num(x):
        m = re.match(r"\s*-?\d+(\.\d+)?", x); return float(m.group()) if m else 0.0
    k = (lambda l: num(base(l))) if "n" in f else (lambda l: base(l).lower()) if "f" in f else base
    lines.sort(key=k, reverse="r" in f)
    if "u" in f:
        seen, uniq = set(), []
        for l in lines:
            if l not in seen: seen.add(l); uniq.append(l)
        lines = uniq
    ctx.write("\n".join(lines) + ("\n" if lines else ""))


@cmd("uniq")
async def _uniq(a, ctx):
    f, _, pos = _opts(a)
    text = "".join(t for _, t in _read_inputs(ctx, pos))
    out, prev, n = [], None, 0
    for l in text.splitlines() + [None]:
        if l == prev:
            n += 1; continue
        if prev is not None:
            if ("d" not in f or n > 1) and ("u" not in f or n == 1):
                out.append(f"{n:>7} {prev}" if "c" in f else prev)
        prev, n = l, 1
    ctx.write("\n".join(out) + ("\n" if out else ""))


@cmd("cut")
async def _cut(a, ctx):
    f, v, pos = _opts(a, "dfc")
    text = "".join(t for _, t in _read_inputs(ctx, pos))

    def ranges(spec, n):
        idx = []
        for part in spec.split(","):
            if "-" in part:
                s, e = part.split("-"); s = int(s or 1); e = int(e or n)
                idx += list(range(s, e + 1))
            else:
                idx.append(int(part))
        return [i - 1 for i in idx]
    out = []
    for l in text.splitlines():
        if "c" in v:
            out.append("".join(l[i] for i in ranges(v["c"], len(l)) if i < len(l)))
        else:
            d = v.get("d", "\t"); parts = l.split(d)
            out.append(d.join(parts[i] for i in ranges(v.get("f", "1"), len(parts)) if i < len(parts)))
    ctx.write("\n".join(out) + ("\n" if out else ""))


@cmd("tr")
async def _tr(a, ctx):
    f, _, pos = _opts(a)

    def expand(s):
        s = s.replace("[:lower:]", "a-z").replace("[:upper:]", "A-Z").replace("[:digit:]", "0-9").replace("[:space:]", " \t\n").replace("\\n", "\n").replace("\\t", "\t")
        out, i = "", 0
        while i < len(s):
            if i + 2 < len(s) and s[i + 1] == "-":
                out += "".join(chr(c) for c in range(ord(s[i]), ord(s[i + 2]) + 1)); i += 3
            else:
                out += s[i]; i += 1
        return out
    text = ctx.stdin
    if "d" in f:
        chars = set(expand(pos[0])); ctx.write("".join(c for c in text if c not in chars)); return
    if "s" in f and len(pos) == 1:
        chars = set(expand(pos[0])); ctx.write(re.sub("([" + re.escape("".join(chars)) + "])\\1+", r"\1", text)); return
    src, dst = expand(pos[0]), expand(pos[1]) if len(pos) > 1 else ""
    dst = (dst + dst[-1:] * len(src))[:len(src)] if dst else dst
    ctx.write(text.translate(str.maketrans(src, dst)))


@cmd("sed")
async def _sed(a, ctx):
    f, v, pos = _opts(a, "e")
    script = v.get("e") or (pos.pop(0) if pos else "")
    inplace = "i" in f
    m = re.match(r"^s(.)(.*?)(?<!\\)\1(.*?)(?<!\\)\1([gip0-9]*)$", script)
    dm = re.match(r"^(\d+)?(,(\d+|\$))?d$", script) or re.match(r"^/(.*)/d$", script)
    pm = re.match(r"^(\d+)(,(\d+|\$))?p$", script)
    if not (m or dm or pm):
        ctx.error(f"sed: unsupported expression '{script}' (supported: s/a/b/g, Nd, /re/d, N,Mp)"); return 1

    def apply(text):
        lines = _lines(text)
        if m:
            pat, rep, flags = m.group(2), m.group(3), m.group(4)
            rep = re.sub(r"\\(\d)", r"\\\1", rep).replace("&", r"\g<0>")
            rx = re.compile(pat, re.I if "i" in flags or "I" in flags else 0)
            count = 0 if "g" in flags else 1
            return "".join(rx.sub(rep, l, count=count) for l in lines)
        if pm:
            s = int(pm.group(1)); e = pm.group(3); e = len(lines) if e == "$" else int(e) if e else s
            return "".join(lines[s - 1:e])
        if dm and dm.re.pattern.startswith("^/"):
            rx = re.compile(dm.group(1)); return "".join(l for l in lines if not rx.search(l))
        s = int(dm.group(1) or 1); e = dm.group(3); e = len(lines) if e == "$" else int(e) if e else s
        return "".join(l for i, l in enumerate(lines, 1) if not (s <= i <= e))
    if inplace:
        for name in pos:
            p = _p(name)
            with open(p, encoding="utf-8") as fh: t = fh.read()
            with open(p, "w", encoding="utf-8") as fh: fh.write(apply(t))
        return
    for _, text in _read_inputs(ctx, pos):
        ctx.write(apply(text))


@cmd("awk")
async def _awk(a, ctx):
    f, v, pos = _opts(a, "F")
    prog = pos.pop(0) if pos else ""
    sep = v.get("F")
    m = re.match(r"^\s*(?:/(.*)/\s*)?\{\s*print\s*(.*?)\s*;?\s*\}\s*$", prog)
    if not m:
        ctx.error("awk: only '{print $1, $3}' and '/re/ {print ...}' are supported here — use python for more"); return 1
    rx = re.compile(m.group(1)) if m.group(1) else None
    fields = [x.strip() for x in m.group(2).split(",")] if m.group(2) else ["$0"]
    for _, text in _read_inputs(ctx, pos):
        for nr, line in enumerate(text.splitlines(), 1):
            if rx and not rx.search(line): continue
            parts = line.split(sep) if sep else line.split()
            out = []
            for fld in fields:
                if fld == "$0": out.append(line)
                elif fld == "NF": out.append(str(len(parts)))
                elif fld == "NR": out.append(str(nr))
                elif fld == "$NF": out.append(parts[-1] if parts else "")
                elif re.match(r"^\$\d+$", fld):
                    k = int(fld[1:]); out.append(parts[k - 1] if 0 < k <= len(parts) else "")
                else: out.append(fld.strip('"'))
            ctx.write(" ".join(out) + "\n")


@cmd("diff")
async def _diff(a, ctx):
    _, _, pos = _opts(a)
    if len(pos) != 2:
        ctx.error("diff: need two files"); return 2
    t = [open(_p(x), encoding="utf-8", errors="replace").read().splitlines(keepends=True) for x in pos]
    d = list(difflib.unified_diff(t[0], t[1], pos[0], pos[1]))
    ctx.write("".join(l if l.endswith("\n") else l + "\n" for l in d))
    return 1 if d else 0


@cmd("seq")
async def _seq(a, ctx):
    nums = [float(x) if "." in x else int(x) for x in a]
    s, step, e = (1, 1, nums[0]) if len(nums) == 1 else (nums[0], 1, nums[1]) if len(nums) == 2 else (nums[0], nums[1], nums[2])
    out, x = [], s
    while (step > 0 and x <= e) or (step < 0 and x >= e):
        out.append(str(x)); x += step
    ctx.write("\n".join(out) + ("\n" if out else ""))


@cmd("basename")
async def _basename(a, ctx):
    b = os.path.basename(a[0].rstrip("/")) if a else ""
    if len(a) > 1 and b.endswith(a[1]): b = b[: -len(a[1])]
    ctx.write(b + "\n")


@cmd("dirname")
async def _dirname(a, ctx):
    ctx.write((os.path.dirname(a[0].rstrip("/")) or ".") + "\n")


@cmd("realpath", "readlink")
async def _realpath(a, ctx):
    for x in [y for y in a if not y.startswith("-")]: ctx.write(_p(x) + "\n")


@cmd("stat")
async def _stat_cmd(a, ctx):
    for x in a:
        st = os.stat(_p(x))
        ctx.write(f"  File: {x}\n  Size: {st.st_size}\t{'directory' if os.path.isdir(_p(x)) else 'regular file'}\nModify: {time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(st.st_mtime))}\n")


@cmd("file")
async def _file(a, ctx):
    sigs = [(b"\x89PNG", "PNG image data"), (b"\xff\xd8\xff", "JPEG image data"), (b"GIF8", "GIF image data"), (b"%PDF", "PDF document"), (b"PK\x03\x04", "Zip archive (also docx/xlsx/pptx)"), (b"RIFF", "RIFF (WAV/WEBP) data"), (b"\x1a\x45\xdf\xa3", "WebM video")]
    for x in a:
        p = _p(x)
        if os.path.isdir(p): ctx.write(f"{x}: directory\n"); continue
        head = open(p, "rb").read(16)
        kind = next((d for s, d in sigs if head.startswith(s)), None)
        if not kind and head[4:8] == b"ftyp": kind = "ISO Media, MP4 video"
        if not kind:
            try: open(p, encoding="utf-8").read(2048); kind = "UTF-8 text"
            except Exception: kind = "data"
        ctx.write(f"{x}: {kind}\n")


def _make_hash(algo):
    async def fn(a, ctx):
        for name in a or ["-"]:
            data = ctx.stdin.encode() if name == "-" else open(_p(name), "rb").read()
            ctx.write(f"{hashlib.new(algo, data).hexdigest()}  {name}\n")
    return fn


CMDS["md5sum"], CMDS["sha1sum"], CMDS["sha256sum"] = _make_hash("md5"), _make_hash("sha1"), _make_hash("sha256")


@cmd("base64")
async def _base64(a, ctx):
    f, _, pos = _opts(a)
    data = open(_p(pos[0]), "rb").read() if pos else ctx.stdin.encode()
    ctx.write(base64.b64decode(data).decode("utf-8", "replace") if "d" in f else base64.b64encode(data).decode() + "\n")


@cmd("zip")
async def _zip(a, ctx):
    f, _, pos = _opts(a)
    if len(pos) < 2:
        ctx.error("usage: zip [-r] archive.zip files..."); return 1
    archive, items = pos[0] if pos[0].endswith(".zip") else pos[0] + ".zip", pos[1:]
    with zipfile.ZipFile(_p(archive), "w", zipfile.ZIP_DEFLATED) as z:
        for it in items:
            p = _p(it)
            if os.path.isdir(p):
                for root, _, files in os.walk(p):
                    for x in files:
                        full = os.path.join(root, x); z.write(full, os.path.relpath(full, os.getcwd())); ctx.write(f"  adding: {os.path.relpath(full, os.getcwd())}\n")
            elif os.path.exists(p):
                z.write(p, it); ctx.write(f"  adding: {it}\n")


@cmd("unzip")
async def _unzip(a, ctx):
    f, v, pos = _opts(a, "d")
    with zipfile.ZipFile(_p(pos[0])) as z:
        if "l" in f:
            for i in z.infolist(): ctx.write(f"{i.file_size:>10}  {i.filename}\n")
            return
        dest = _p(v.get("d", "."))
        for name in z.namelist():
            if os.path.isabs(name) or ".." in name.split("/"): continue
            z.extract(name, dest); ctx.write(f"  inflating: {name}\n")


@cmd("tar")
async def _tar(a, ctx):
    f, v, pos = _opts([x if x.startswith("-") or i else "-" + x for i, x in enumerate(a)], "fC")
    archive = v.get("f")
    if not archive:
        ctx.error("tar: -f ARCHIVE is required"); return 2
    mode = "gz" if "z" in f or archive.endswith((".gz", ".tgz")) else ""
    if "c" in f:
        with tarfile.open(_p(archive), "w:" + mode) as t:
            for it in pos: t.add(_p(it), arcname=it)
    elif "x" in f:
        with tarfile.open(_p(archive), "r:*") as t:
            t.extractall(_p(v.get("C", ".")), filter="data") if hasattr(tarfile, "data_filter") else t.extractall(_p(v.get("C", ".")))
    elif "t" in f:
        with tarfile.open(_p(archive), "r:*") as t:
            for m in t.getmembers(): ctx.write(m.name + "\n")


@cmd("date")
async def _date(a, ctx):
    fmt = next((x[1:] for x in a if x.startswith("+")), "%a %b %d %H:%M:%S %Z %Y")
    ctx.write(time.strftime(fmt) + "\n")


@cmd("whoami")
async def _whoami(a, ctx): ctx.write("user\n")


@cmd("hostname")
async def _hostname(a, ctx): ctx.write("nexus-sandbox\n")


@cmd("uname")
async def _uname(a, ctx):
    ctx.write(("Linux nexus-sandbox 6.0-wasm32 #1 SMP Pyodide wasm32 GNU/Linux" if "-a" in a else "Linux") + "\n")


@cmd("nproc")
async def _nproc(a, ctx): ctx.write("1\n")


@cmd("env", "printenv")
async def _env(a, ctx):
    if a: ctx.write(ENV.get(a[0], "") + "\n"); return
    ctx.write("".join(f"{k}={v}\n" for k, v in sorted(ENV.items())))


@cmd("export")
async def _export(a, ctx):
    for x in a:
        if "=" in x:
            k, v = x.split("=", 1); ENV[k] = v; os.environ[k] = v


@cmd("unset")
async def _unset(a, ctx):
    for x in a: ENV.pop(x, None); os.environ.pop(x, None)


@cmd("which", "type", "command")
async def _which(a, ctx):
    code = 0
    for x in [y for y in a if not y.startswith("-")]:
        if x in CMDS: ctx.write(f"/usr/bin/{x}\n")
        else: ctx.error(f"which: no {x} in ({ENV['PATH']})"); code = 1
    return code


@cmd("sleep")
async def _sleep(a, ctx):
    import asyncio
    await asyncio.sleep(min(30.0, float(a[0].rstrip("s")) if a else 0))


@cmd("true", ":")
async def _true(a, ctx): return 0


@cmd("false")
async def _false(a, ctx): return 1


@cmd("exit")
async def _exit(a, ctx): raise Exit(int(a[0]) if a else STATE["last"])


@cmd("clear", "reset")
async def _clear(a, ctx): return 0


@cmd("history")
async def _history(a, ctx):
    ctx.write("".join(f"{i + 1:5}  {h}\n" for i, h in enumerate(STATE["history"][-50:])))


@cmd("test", "[")
async def _test(a, ctx):
    if a and a[-1] == "]": a = a[:-1]
    neg = bool(a) and a[0] == "!"
    if neg: a = a[1:]
    ok = False
    if len(a) == 2:
        op, x = a
        ok = {"-f": os.path.isfile, "-d": os.path.isdir, "-e": os.path.exists, "-s": lambda p: os.path.exists(p) and os.path.getsize(p) > 0}.get(op, lambda p: False)(_p(x)) if op in ("-f", "-d", "-e", "-s") else (op == "-z" and x == "") or (op == "-n" and x != "")
    elif len(a) == 3:
        x, op, y = a
        try:
            ok = {"=": x == y, "==": x == y, "!=": x != y}.get(op) if op in ("=", "==", "!=") else {"-eq": int(x) == int(y), "-ne": int(x) != int(y), "-lt": int(x) < int(y), "-le": int(x) <= int(y), "-gt": int(x) > int(y), "-ge": int(x) >= int(y)}[op]
        except Exception:
            ok = False
    elif len(a) == 1:
        ok = a[0] != ""
    return 0 if ok != neg else 1


@cmd("expr")
async def _expr(a, ctx):
    try:
        res = eval_arith(" ".join(a)); ctx.write(f"{res}\n"); return 0 if res else 1
    except Exception:
        ctx.error("expr: syntax error"); return 2


@cmd("bc")
async def _bc(a, ctx):
    for line in ctx.stdin.splitlines():
        if line.strip():
            try: ctx.write(f"{eval_arith(line.replace('^', '**'))}\n")
            except Exception: ctx.error("bc: syntax error")


def eval_arith(s):
    s = s.replace("\\*", "*")
    if not re.match(r"^[\d\s+\-*/%().<>=!&|]+$", s):
        raise ValueError(s)
    v = eval(s, {"__builtins__": {}}, {})
    return int(v) if isinstance(v, bool) else v


@cmd("python", "python3")
async def _python(a, ctx):
    from pyodide.code import eval_code_async
    if a and a[0] == "-m" and len(a) > 1 and a[1] == "pip":
        return await CMDS["pip"](a[2:], ctx)
    if a and a[0] == "--version" or a == ["-V"]:
        ctx.write(f"Python {platform.python_version()}\n"); return
    if a and a[0] == "-c":
        src, name, argv = a[1], "-c", ["-c"] + a[2:]
    elif a:
        path = _p(a[0])
        if not os.path.exists(path):
            ctx.error(f"python: can't open file '{a[0]}': [Errno 2] No such file or directory"); return 2
        with open(path, encoding="utf-8") as fh: src = fh.read()
        name, argv = a[0], a
    elif ctx.stdin:
        src, name, argv = ctx.stdin, "<stdin>", ["-"]
    else:
        ctx.write(f"Python {platform.python_version()} (Pyodide) — non-interactive here; use python file.py or python -c\n"); return
    import js_bridge_install  # noqa: F401  (installs imports found in the script)
    await js_bridge_install.ensure(src)
    old_argv = sys.argv
    sys.argv = argv
    g = {"__name__": "__main__", "__file__": name}
    try:
        if ctx.stream:
            await eval_code_async(src, g, filename=name)
        else:
            from contextlib import redirect_stdout, redirect_stderr
            with redirect_stdout(ctx.out), redirect_stderr(ctx.err):
                await eval_code_async(src, g, filename=name)
    except SystemExit as e:
        return int(e.code or 0) if not isinstance(e.code, str) else (ctx.error(e.code) or 1)
    except BaseException:
        import traceback
        ctx.error("".join(traceback.format_exc().splitlines(keepends=True)[3:]) or traceback.format_exc()); return 1
    finally:
        sys.argv = old_argv


@cmd("pip", "pip3")
async def _pip(a, ctx):
    import micropip
    if not a or a[0] in ("-h", "--help", "help"):
        ctx.write("pip install PKG… | pip list | pip show PKG  (pure-Python wheels from PyPI + Pyodide packages)\n"); return
    if a[0] == "install":
        pkgs = [x for x in a[1:] if not x.startswith("-")]
        if any(x in ("-r", "--requirement") for x in a):
            req = a[a.index("-r" if "-r" in a else "--requirement") + 1]
            pkgs = [l.split("#")[0].strip() for l in open(_p(req), encoding="utf-8") if l.split("#")[0].strip()]
            pkgs = [p for p in pkgs if p != req]
        for p in pkgs:
            try:
                await micropip.install(p); ctx.write(f"Successfully installed {p}\n")
            except Exception as e:
                ctx.error(f"ERROR: Could not install {p}: {str(e).splitlines()[-1] if str(e) else e}"); return 1
    elif a[0] in ("list", "freeze"):
        pk = micropip.list()
        for name in sorted(pk.keys(), key=str.lower):
            ctx.write(f"{name}=={pk[name].version}\n" if a[0] == "freeze" else f"{name:<30} {pk[name].version}\n")
    elif a[0] == "show" and len(a) > 1:
        pk = micropip.list()
        hit = pk.get(a[1]) or pk.get(a[1].lower())
        if not hit: ctx.error(f"WARNING: Package(s) not found: {a[1]}"); return 1
        ctx.write(f"Name: {hit.name}\nVersion: {hit.version}\n")
    elif a[0] == "uninstall":
        for p in [x for x in a[1:] if not x.startswith("-")]:
            try: micropip.uninstall(p); ctx.write(f"Successfully uninstalled {p}\n")
            except Exception as e: ctx.error(str(e)); return 1
    else:
        ctx.error(f"pip: unsupported command '{a[0]}'"); return 1


@cmd("curl", "wget")
async def _curl(a, ctx):
    ctx.error("curl/wget: this sandbox has no general internet access (browser security). Use the web search of Nexus for online information."); return 6


@cmd("help")
async def _help(a, ctx):
    ctx.write("Nexus Linux-like shell (browser sandbox). Commands:\n  " + " ".join(sorted(k for k in CMDS if k not in ("[", ":"))) +
              "\nOperators: | > >> < 2> 2>&1 && || ; $VAR $? ~ * ? [..] 'quotes' \"quotes\" # comments\nNot available: apt, gcc, node, git, ffmpeg, network.\n")


# ------------------------------------------------------------------ parser / executor
OPS = {"|", "||", "&&", ";", ">", ">>", "<", "2>", "2>>", "&>", "2>&1", "&"}


def _expand_vars(token, quoted_single):
    if quoted_single:
        return token

    def rep(m):
        name = m.group(1) or m.group(2)
        if name == "?":
            return str(STATE["last"])
        return ENV.get(name, os.environ.get(name, ""))
    return re.sub(r"\$\{([A-Za-z_][A-Za-z0-9_]*|\?)\}|\$([A-Za-z_][A-Za-z0-9_]*|\?)", rep, token)


async def _subst(text):
    """$(command) substitution."""
    out, i = "", 0
    while i < len(text):
        if text.startswith("$(", i):
            depth, j = 1, i + 2
            while j < len(text) and depth:
                depth += {"(": 1, ")": -1}.get(text[j], 0); j += 1
            inner = text[i + 2:j - 1]
            ctx = Ctx()
            await _run_line(inner, ctx)
            out += ctx.out.getvalue().rstrip("\n"); i = j
        else:
            out += text[i]; i += 1
    return out


REDIR_MARK = {"__NX_2TO1__": "2>&1", "__NX_2A__": "2>>", "__NX_2__": "2>", "__NX_ALL__": "&>", "__NX_TO2__": ">&2"}


def _mark_redirects(line):
    """Mark fd redirects (2>&1, 2>, 2>>, &>, >&2) outside quotes so the tokenizer keeps them intact."""
    out, i, q = [], 0, None
    while i < len(line):
        c = line[i]
        if q:
            out.append(c)
            if c == q: q = None
            i += 1; continue
        if c in "'\"":
            q = c; out.append(c); i += 1; continue
        boundary = i == 0 or line[i - 1] in " \t;|&("
        for pat, mark in (("2>&1", "__NX_2TO1__"), ("2>>", "__NX_2A__"), ("2>", "__NX_2__"), ("&>", "__NX_ALL__"), (">&2", "__NX_TO2__"), ("1>&2", "__NX_TO2__")):
            if line.startswith(pat, i) and (boundary or pat.startswith((">", "&"))):
                out.append(f" {mark} "); i += len(pat); break
        else:
            out.append(c); i += 1
    return "".join(out)


def _tokenize(line):
    line = _mark_redirects(line)
    lex = shlex.shlex(line, posix=True, punctuation_chars="|&;<>")
    lex.whitespace_split = True
    lex.commenters = "#"
    toks = list(lex)
    # shlex drops quote info; re-scan the line to know which words were quoted (no $ expansion / globbing)
    single = set(re.findall(r"'([^']*)'", line))
    quoted = set(re.findall(r"'([^']*)'|\"([^\"]*)\"", line))
    quoted = {a or b for a, b in quoted}
    return [REDIR_MARK.get(t, t) for t in toks], single, quoted


def _expand_word(w, single, quoted):
    if w in single:
        return [w]
    w = _expand_vars(w, False)
    if w.startswith("~"):
        w = os.path.expanduser(w.replace("~", ENV["HOME"], 1)) if w == "~" or w.startswith("~/") else w
    if w not in quoted and any(c in w for c in "*?[") and not w.startswith("-"):
        hits = sorted(glob.glob(w))
        if hits:
            return hits
    return [w]


async def _run_pipeline(stages, final_redirects_stream):
    """stages: list of (argv, redirects). Returns exit code."""
    data = ""
    code = 0
    for idx, (argv, redir) in enumerate(stages):
        last = idx == len(stages) - 1
        stdin_text = data
        if "<" in redir:
            try:
                with open(_p(redir["<"]), encoding="utf-8", errors="replace") as fh: stdin_text = fh.read()
            except FileNotFoundError:
                sys.stderr.write(f"bash: {redir['<']}: No such file or directory\n"); return 1
        stream = last and not any(k in redir for k in (">", ">>", "&>", "2>", "2>>", "2>&1", ">&2"))
        ctx = Ctx(stdin_text, stream=stream and final_redirects_stream)
        if not argv:
            continue
        name, args = argv[0], argv[1:]
        if "=" in name and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", name) and not args:
            k, v = name.split("=", 1); ENV[k] = v; code = 0; continue
        fn = CMDS.get(name)
        try:
            if fn:
                rc = await fn(list(args), ctx)
                code = rc if isinstance(rc, int) else 0
            elif name in NOT_AVAILABLE:
                ctx.error(f"bash: {name}: not available in the Nexus browser sandbox (no apt/compilers/node/network). Use python instead."); code = 127
            elif os.path.isfile(_p(name)) and name.endswith((".py", ".sh")) or name.startswith("./"):
                p = _p(name)
                if p.endswith(".sh") or (os.path.isfile(p) and open(p, encoding="utf-8", errors="replace").readline().startswith("#!") and "python" not in open(p, encoding="utf-8", errors="replace").readline()):
                    with open(p, encoding="utf-8") as fh: script = fh.read()
                    code = await run_script(script, stream=ctx.stream, ctx=ctx)
                else:
                    code = await CMDS["python"]([name] + list(args), ctx) or 0
            else:
                ctx.error(f"bash: {name}: command not found"); code = 127
        except Exit:
            raise
        except Exception as e:
            ctx.error(f"{name}: {e}"); code = 1
        out, err = ctx.out.getvalue(), ctx.err.getvalue()
        # stderr redirects
        if err:
            if "2>&1" in redir:
                out += err; err = ""
            elif "2>" in redir or "2>>" in redir:
                key = "2>" if "2>" in redir else "2>>"
                with open(_p(redir[key]), "w" if key == "2>" else "a", encoding="utf-8") as fh: fh.write(err)
                err = ""
            elif "&>" in redir:
                out += err; err = ""
            if err:
                sys.stderr.write(err)
        if ">&2" in redir and out:
            sys.stderr.write(out); out = ""
        if last:
            target = redir.get(">") or redir.get(">>") or redir.get("&>")
            if target:
                with open(_p(target), "a" if ">>" in redir else "w", encoding="utf-8") as fh: fh.write(out)
            elif out:
                sys.stdout.write(out)
        data = out
    return code


def _split_chain(line):
    """Split on ; && || & outside quotes and $( ) — returns [(segment, separator)]."""
    parts, cur, i, q, depth = [], "", 0, None, 0
    while i < len(line):
        c = line[i]
        if q:
            cur += c
            if c == q: q = None
            i += 1; continue
        if c in "'\"":
            q = c; cur += c; i += 1; continue
        if line.startswith("$(", i):
            depth += 1; cur += "$("; i += 2; continue
        if c == ")" and depth:
            depth -= 1; cur += c; i += 1; continue
        if depth == 0:
            if line.startswith("&&", i) or line.startswith("||", i):
                parts.append((cur, line[i:i + 2])); cur = ""; i += 2; continue
            if c == ";" or (c == "&" and not line.startswith("&>", i) and (i == 0 or line[i - 1] != ">")):
                parts.append((cur, ";")); cur = ""; i += 1; continue
            if c == "#" and (i == 0 or line[i - 1] in " \t"):
                break
        cur += c; i += 1
    parts.append((cur, None))
    return parts


async def _run_line(line, top_ctx=None):
    code = STATE["last"]
    run_next = True
    for text, sep in _split_chain(line):
        if run_next and text.strip():
            if "$(" in text:
                text = await _subst(text)       # evaluated right before this command, like bash
            words, single, quoted = _tokenize(text)
            stages, argv, redir = [], [], {}
            i = 0
            while i < len(words):
                w = words[i]
                if w == "|":
                    stages.append((argv, redir)); argv, redir = [], {}
                elif w in (">", ">>", "<", "2>", "2>>", "&>") and i + 1 < len(words):
                    redir[w] = _expand_vars(words[i + 1], words[i + 1] in single); i += 1
                elif w == "2>&1":
                    redir["2>&1"] = True
                elif w == ">&2":
                    redir[">&2"] = True
                else:
                    argv.extend(_expand_word(w, single, quoted))
                i += 1
            stages.append((argv, redir))
            if top_ctx is not None:
                old = sys.stdout
                sys.stdout = top_ctx.out          # command substitution: capture the output
                try:
                    code = await _run_pipeline(stages, False)
                finally:
                    sys.stdout = old
            else:
                code = await _run_pipeline(stages, True)
            STATE["last"] = code
        if sep == "&&":
            run_next = code == 0
        elif sep == "||":
            run_next = code != 0
        else:
            run_next = True
    return code


def _logical_lines(script):
    """Join continuation lines and simple multi-line constructs; heredocs for cat > file << 'EOF'."""
    lines = script.replace("\r\n", "\n").split("\n")
    out, i = [], 0
    while i < len(lines):
        l = lines[i]
        m = re.search(r"<<-?\s*['\"]?(\w+)['\"]?\s*$", l)
        if m:
            tag = m.group(1); body = []
            i += 1
            while i < len(lines) and lines[i].strip() != tag:
                body.append(lines[i]); i += 1
            out.append(("heredoc", l[:m.start()].rstrip(), "\n".join(body) + "\n", "'" in l[m.start():] or '"' in l[m.start():]))
            i += 1; continue
        while l.endswith("\\") and i + 1 < len(lines):
            i += 1; l = l[:-1] + lines[i]
        out.append(("line", l))
        i += 1
    return out


async def run_script(script, stream=True, ctx=None):
    code = 0
    items = _logical_lines(script)
    k = 0
    while k < len(items):
        it = items[k]; k += 1
        if it[0] == "heredoc":
            _, cmdline, body, literal = it
            if not literal:
                body = _expand_vars(body, False)
            # feed body as stdin of the command
            toks, single, quoted = _tokenize(cmdline)
            redir, argv, i = {}, [], 0
            while i < len(toks):
                if toks[i] in (">", ">>") and i + 1 < len(toks):
                    redir[toks[i]] = toks[i + 1]; i += 2; continue
                argv.extend(_expand_word(toks[i], single, quoted)); i += 1
            c = Ctx(body, stream=False)
            fn = CMDS.get(argv[0]) if argv else None
            if fn:
                rc = await fn(argv[1:], c)
                out = c.out.getvalue()
                tgt = redir.get(">") or redir.get(">>")
                if tgt:
                    with open(_p(tgt), "a" if ">>" in redir else "w", encoding="utf-8") as fh: fh.write(out)
                else:
                    sys.stdout.write(out)
                if c.err.getvalue(): sys.stderr.write(c.err.getvalue())
                code = rc if isinstance(rc, int) else 0
            continue
        line = it[1].strip()
        if not line or line.startswith("#"):
            continue
        # simple for-loops on one line: for x in a b c; do …; done
        fm = re.match(r"^for\s+(\w+)\s+in\s+(.+?);\s*do\s+(.+?);?\s*done$", line)
        if fm:
            var, items_s, body = fm.groups()
            words = []
            toks, single, quoted = _tokenize(items_s)
            for t in toks: words.extend(_expand_word(t, single, quoted))
            for w in words:
                ENV[var] = w
                code = await _run_line(body)
            continue
        STATE["history"].append(line)
        try:
            code = await _run_line(line)
        except Exit as e:
            return e.code
    STATE["last"] = code
    return code


async def main(script):
    """Entry point used by Nexus: runs a shell script, raises on non-zero exit."""
    if "HOME" in ENV and not os.path.isdir(ENV["HOME"]):
        ENV["HOME"] = os.getcwd()
    code = await run_script(script)
    sys.stdout.flush(); sys.stderr.flush()
    if code:
        raise RuntimeError(f"exit code {code}")
    return None
