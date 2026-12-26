/* Nexus AI — speech output. Picks a natural neural voice that fits the language of the text:
   Kokoro (English, WebGPU) → Piper (20+ languages, on-device) → the browser's own system voice.
   Everything runs on the visitor's device; nothing is sent to a server. */
(function () {
    'use strict';
    const WORKER_URL = new URL('assets/js/ttsworker.js?v=5.4', location.href).href;
    const IDLE_MS = 4 * 60 * 1000;
    const PREF_KEY = 'nexusTtsPrefs';

    // One natural voice per language and gender (Piper voice paths; "kokoro:<voice>" = Kokoro English voice).
    // null = no neural voice of that gender exists yet → the system voice is used (or the other gender).
    const P = (l, c, n, q) => `${l}/${c}/${n}/${q}/${c}-${n}-${q}`;
    const VOICES = {
        en: { female: ['kokoro:af_heart', P('en', 'en_US', 'hfc_female', 'medium')], male: ['kokoro:am_michael', P('en', 'en_US', 'ryan', 'medium')] },
        tr: { female: [], male: [P('tr', 'tr_TR', 'dfki', 'medium')] },
        de: { female: [P('de', 'de_DE', 'kerstin', 'medium')], male: [P('de', 'de_DE', 'thorsten', 'medium')] },
        fr: { female: [P('fr', 'fr_FR', 'siwis', 'medium')], male: [P('fr', 'fr_FR', 'tom', 'medium')] },
        es: { female: [P('es', 'es_ES', 'sharvard', 'medium') + '#F'], male: [P('es', 'es_ES', 'davefx', 'medium')] },
        it: { female: [P('it', 'it_IT', 'paola', 'medium')], male: [] },
        pt: { female: [], male: [P('pt', 'pt_BR', 'faber', 'medium')] },
        ru: { female: [P('ru', 'ru_RU', 'irina', 'medium')], male: [P('ru', 'ru_RU', 'dmitri', 'medium')] },
        ar: { female: [], male: [P('ar', 'ar_JO', 'kareem', 'medium')] },
        zh: { female: [P('zh', 'zh_CN', 'huayan', 'medium')], male: [P('zh', 'zh_CN', 'chaowen', 'medium')] },
        ko: { female: [P('ko', 'ko_KR', 'kss', 'medium')], male: [] },
        nl: { female: [P('nl', 'nl_BE', 'nathalie', 'medium')], male: [P('nl', 'nl_NL', 'pim', 'medium')] },
        pl: { female: [P('pl', 'pl_PL', 'gosia', 'medium')], male: [P('pl', 'pl_PL', 'darkman', 'medium')] },
        uk: { female: [P('uk', 'uk_UA', 'tetiana', 'high')], male: [P('uk', 'uk_UA', 'mykyta', 'high')] },
        hi: { female: [P('hi', 'hi_IN', 'priyamvada', 'medium')], male: [P('hi', 'hi_IN', 'rohan', 'medium')] },
        fa: { female: [], male: [P('fa', 'fa_IR', 'amir', 'medium')] },
        vi: { female: [], male: [P('vi', 'vi_VN', 'vais1000', 'medium')] },
        ja: { female: [], male: [] }   // Piper's Japanese voice needs a Japanese phonemizer: system voice
    };
    // Microsoft neural voices (Azure AI Speech via /api/tts, when the site owner has added a key): used first when available.
    const CLOUD = {
        tr: ['tr-TR-EmelNeural', 'tr-TR-AhmetNeural'], en: ['en-US-AvaNeural', 'en-US-AndrewNeural'], de: ['de-DE-KatjaNeural', 'de-DE-ConradNeural'],
        fr: ['fr-FR-DeniseNeural', 'fr-FR-HenriNeural'], es: ['es-ES-ElviraNeural', 'es-ES-AlvaroNeural'], it: ['it-IT-ElsaNeural', 'it-IT-DiegoNeural'],
        pt: ['pt-BR-FranciscaNeural', 'pt-BR-AntonioNeural'], ru: ['ru-RU-SvetlanaNeural', 'ru-RU-DmitryNeural'], ar: ['ar-SA-ZariyahNeural', 'ar-SA-HamedNeural'],
        zh: ['zh-CN-XiaoxiaoNeural', 'zh-CN-YunxiNeural'], ja: ['ja-JP-NanamiNeural', 'ja-JP-KeitaNeural'], ko: ['ko-KR-SunHiNeural', 'ko-KR-InJoonNeural'],
        nl: ['nl-NL-ColetteNeural', 'nl-NL-MaartenNeural'], pl: ['pl-PL-ZofiaNeural', 'pl-PL-MarekNeural'], uk: ['uk-UA-PolinaNeural', 'uk-UA-OstapNeural'],
        hi: ['hi-IN-SwaraNeural', 'hi-IN-MadhurNeural'], fa: ['fa-IR-DilaraNeural', 'fa-IR-FaridNeural'], vi: ['vi-VN-HoaiMyNeural', 'vi-VN-NamMinhNeural'],
        az: ['az-AZ-BanuNeural', 'az-AZ-BabekNeural']
    };
    let cloudFails = 0;   // after 2 failures in a row the on-device voices are used for this visit
    const LANG_TAGS = { en: 'en-US', tr: 'tr-TR', de: 'de-DE', fr: 'fr-FR', es: 'es-ES', it: 'it-IT', pt: 'pt-BR', ru: 'ru-RU', ar: 'ar-SA', zh: 'zh-CN', ja: 'ja-JP', ko: 'ko-KR', nl: 'nl-NL', pl: 'pl-PL', uk: 'uk-UA', hi: 'hi-IN', fa: 'fa-IR', vi: 'vi-VN' };

    // ---------------------------------------------------------------- language of a text
    const STOP = {
        tr: /\b(ve|bir|bu|için|ile|ama|çok|daha|gibi|olarak|değil|şey|ben|sen|nasıl|merhaba)\b|[ğışİı]/gi,
        de: /\b(und|der|die|das|den|dem|des|ist|nicht|ich|sie|mit|für|auf|ein|eine|auch|wie|zu|von|sich|es|sein|wir|noch|aber|im|muss)\b/gi,
        fr: /\b(le|la|les|et|est|une|des|pour|que|qui|dans|avec|pas|vous|je)\b|[éèêàçù]/gi,
        es: /\b(el|los|las|y|es|una|para|que|con|por|del|pero|muy|como|yo)\b|[ñ¿¡]/gi,
        it: /\b(il|lo|gli|e|è|una|per|che|con|non|del|della|sono|anche|come)\b/gi,
        pt: /\b(o|os|as|e|é|uma|para|que|com|não|do|da|em|você|muito)\b|[ãõ]/gi,
        nl: /\b(de|het|een|en|is|niet|van|voor|met|dat|ik|je|zijn|ook)\b|ij/gi,
        pl: /\b(i|w|nie|na|się|jest|to|że|z|do|jak)\b|[ąęłńśźż]/gi,
        en: /\b(the|and|is|are|you|for|with|this|that|not|of|to|it|be|have)\b/gi
    };
    function detect(text, fallback) {
        const s = String(text || '').slice(0, 600);
        const count = re => (s.match(re) || []).length;
        if (count(/[぀-ヿ]/g) > 2) return 'ja';
        if (count(/[가-힯]/g) > 2) return 'ko';
        if (count(/[一-鿿]/g) > 2) return 'zh';
        if (count(/[؀-ۿ]/g) > 3) return /[پچژگ]/.test(s) ? 'fa' : 'ar';
        if (count(/[Ѐ-ӿ]/g) > 3) return /[іїєґ]/i.test(s) ? 'uk' : 'ru';
        if (count(/[ऀ-ॿ]/g) > 3) return 'hi';
        if (count(/[ạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹđ]/gi) > 2) return 'vi';
        // letters that belong to one language only count double; ü/ö are shared by Turkish and German
        const UNIQUE = { tr: /[ğşıİĞŞ]/g, de: /[äßÄ]/g, es: /[ñ¿¡]/g, pt: /[ãõ]/g, pl: /[ąęłńśźż]/g, fr: /[èêàùœ]/g };
        let best = null, bestN = 0;
        for (const [l, re] of Object.entries(STOP)) { const n = count(re) + (UNIQUE[l] ? count(UNIQUE[l]) * 2 : 0); if (n > bestN) { best = l; bestN = n; } }
        if (best && bestN >= 2) return best;
        return fallback || 'en';
    }

    // ---------------------------------------------------------------- preferences
    const DEFAULTS = { gender: 'female', speed: 1, style: 'neutral', engine: 'auto' };   // engine: auto | system
    function prefs() { try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(PREF_KEY)) || {}); } catch (e) { return Object.assign({}, DEFAULTS); } }
    function setPrefs(p) { try { localStorage.setItem(PREF_KEY, JSON.stringify(Object.assign(prefs(), p))); } catch (e) { } }

    // ---------------------------------------------------------------- worker
    let w = null, seq = 0, idle = 0;
    const jobs = new Map();
    function worker() {
        if (!w) {
            w = new Worker(WORKER_URL, { type: 'module', name: 'nexus-tts' });
            w.onmessage = e => {
                const { id, progress, result, error } = e.data || {};
                const j = jobs.get(id); if (!j) return;
                if (progress != null) { j.onProgress && j.onProgress(progress); return; }
                jobs.delete(id);
                error ? j.reject(new Error(error)) : j.resolve(result);
                armIdle();
            };
            w.onerror = e => { const err = new Error('TTS worker: ' + (e.message || 'failed')); jobs.forEach(j => j.reject(err)); jobs.clear(); try { w.terminate(); } catch (x) { } w = null; };
        }
        clearTimeout(idle);
        return w;
    }
    function armIdle() { clearTimeout(idle); idle = setTimeout(() => { if (w && !jobs.size) { w.terminate(); w = null; status('tts.piper', 'idle'); status('tts.kokoro', 'idle'); } }, IDLE_MS); }
    function call(op, args, onProgress) {
        return new Promise((resolve, reject) => { const id = ++seq; jobs.set(id, { resolve, reject, onProgress }); worker().postMessage({ id, op, args }); });
    }
    function status(id, state, info) { if (window.NexusModels) window.NexusModels.setStatus(id, state, info); }

    let gpuP = null;
    const hasGpu = () => gpuP || (gpuP = (async () => { try { if (window.NexusLightDevice && window.NexusLightDevice()) return false; return !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch (e) { return false; } })());   // phones: no 330 MB Kokoro, Piper only

    // ---------------------------------------------------------------- choose a voice
    function systemVoice(lang, gender) {
        if (!('speechSynthesis' in window)) return null;
        const tag = LANG_TAGS[lang] || lang;
        const all = speechSynthesis.getVoices().filter(v => v.lang && (v.lang === tag || v.lang.toLowerCase().startsWith(lang)));
        if (!all.length) return null;
        const fem = /female|woman|zira|emel|aria|jenny|hazel|susan|samantha|google|yelda|helena|amelie|hortense|elsa|paulina|sabina|seoyeon|haruka|ayumi|huihui|xiaoxiao|hoda|irina|katja|denise|heami|nanami/i;
        const mal = /male|man|david|mark|tolga|ahmet|george|stefan|paul|pablo|raul|claude|naayf|ichiro|kangkang|yunyang|pavel|guy|ryan|conrad|henri|alvaro|keita|yunxi|hamed|dmitry|klaus/i;
        const ok = v => gender === 'male' ? mal.test(v.name) && !/female/i.test(v.name) : fem.test(v.name) && !/\bmale\b/i.test(v.name);
        const natural = v => /natural|neural|online|google/i.test(v.name) ? 1 : 0;
        const pick = all.filter(ok).sort((a, b) => natural(b) - natural(a))[0];
        return pick || null;
    }
    // Ordered list of candidates for one text: [{engine:'kokoro'|'piper'|'system', ...}]
    async function plan(lang, p) {
        const out = [];
        if (p.engine !== 'system' && CLOUD[lang] && cloudFails < 2) {
            const [f, m] = CLOUD[lang];
            out.push({ engine: 'cloud', voice: p.gender === 'male' ? m : f, sameGender: true });
        }
        if (p.engine !== 'system') {
            const table = VOICES[lang] || { female: [], male: [] };
            const other = p.gender === 'male' ? 'female' : 'male';
            const gpu = await hasGpu();
            const add = (list, sameGender) => list.forEach(v => {
                if (v.startsWith('kokoro:')) { if (gpu) out.push({ engine: 'kokoro', voice: v.slice(7), sameGender }); }
                else { const [path, spk] = v.split('#'); out.push({ engine: 'piper', path, speaker: spk, sameGender }); }
            });
            add(table[p.gender] || [], true);
            // no neural voice of this gender: a high-quality ("Natural"/"Online") system voice of that gender
            // comes first; otherwise the natural neural voice of the other gender beats a robotic system voice
            const sys = systemVoice(lang, p.gender);
            if (!out.length && sys && /natural|neural|online|premium|enhanced/i.test(sys.name)) out.push({ engine: 'system', voice: sys });
            add(table[other] || [], false);
        }
        const anySys = systemVoice(lang, p.gender) || (('speechSynthesis' in window) ? speechSynthesis.getVoices().find(v => v.lang && v.lang.toLowerCase().startsWith(lang)) : null);
        out.push({ engine: 'system', voice: anySys || null });
        return out;
    }

    // ---------------------------------------------------------------- text → sentences
    function clean(text) {
        return String(text || '')
            .replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]+`/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
            .replace(/https?:\/\/\S+/g, ' ').replace(/^#{1,6}\s+/gm, '').replace(/(\*\*|__|\*|_|~~)(.+?)\1/g, '$2').replace(/^\s*>\s?/gm, '')
            .replace(/^\s*[-*+]\s+/gm, '').replace(/^\s*\d+\.\s+/gm, '').replace(/\|/g, ' ')
            .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/[ \t]+/g, ' ').trim();
    }
    function sentences(text, max = 220) {
        const parts = text.replace(/\n+/g, '. ').match(/[^.!?。！？؟\n]+[.!?。！？؟]*\s*/g) || [text];
        const out = [];
        for (let s of parts) {
            s = s.trim(); if (!s || !/[\p{L}\p{N}]/u.test(s)) continue;
            while (s.length > max) { let cut = s.lastIndexOf(',', max); if (cut < 40) cut = s.lastIndexOf(' ', max); if (cut < 40) cut = max; out.push(s.slice(0, cut + 1).trim()); s = s.slice(cut + 1).trim(); }
            if (out.length && out[out.length - 1].length + s.length < 60) out[out.length - 1] += ' ' + s; else out.push(s);
        }
        return out;
    }

    // ---------------------------------------------------------------- synthesis
    async function synthOne(c, text, p) {
        if (c.engine === 'cloud') {
            const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 15000);
            try {
                const r = await fetch((window.NEXUS_API_BASE || '') + '/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctl.signal,
                    body: JSON.stringify({ text, voice: c.voice, rate: Math.round(((p.speed || 1) - 1) * 100) }) });
                if (!r.ok) { if (r.status === 503 || r.status === 401) cloudFails = 99; throw new Error('tts HTTP ' + r.status); }   // no key on the server: on-device voices for this visit
                const ab = await r.arrayBuffer();
                const audio = await new Promise((res, rej) => { const q = audioCtx().decodeAudioData(ab, res, rej); if (q && q.then) q.then(res, rej); });
                cloudFails = 0;
                return { pcm: audio.getChannelData(0).slice(), sr: audio.sampleRate };
            } catch (e) { cloudFails++; throw e; }
            finally { clearTimeout(tm); }
        }
        if (c.engine === 'kokoro') {
            status('tts.kokoro', 'running');
            const r = await call('kokoro', { voice: c.voice, text, speed: p.speed }, () => status('tts.kokoro', 'loading'));
            status('tts.kokoro', 'ready'); return r;
        }
        status('tts.piper', 'running', c.path.split('/').pop());
        const r = await call('piper', { path: c.path, text, speed: p.speed, style: p.style, speaker: c.speaker }, msg => status('tts.piper', 'loading', msg));
        status('tts.piper', 'ready', c.path.split('/').pop()); return r;
    }

    let ctx = null, playing = [], token = 0, onState = null;
    function audioCtx() { if (!ctx || ctx.state === 'closed') ctx = new (window.AudioContext || window.webkitAudioContext)(); return ctx; }
    function stop() {
        token++;
        playing.forEach(s => { try { s.stop(); } catch (e) { } }); playing = [];
        try { if ('speechSynthesis' in window) speechSynthesis.cancel(); } catch (e) { }
        setState(false);
    }
    function setState(on) { if (onState) try { onState(on); } catch (e) { } }

    function speakSystem(text, lang, voice, p, my) {
        return new Promise(resolve => {
            if (!('speechSynthesis' in window)) return resolve(false);
            const u = new SpeechSynthesisUtterance(text.slice(0, 4000));
            u.lang = LANG_TAGS[lang] || lang; if (voice) u.voice = voice;
            u.rate = p.speed;
            u.onend = u.onerror = () => resolve(true);
            if (my !== token) return resolve(false);
            speechSynthesis.speak(u);
        });
    }

    // speak(text, {lang, gender, speed, style}) — streams sentence by sentence (the first one starts quickly).
    async function speak(text, opts = {}) {
        stop();
        const my = token;
        const body = clean(text);
        if (!body) return;
        const p = Object.assign(prefs(), opts);
        const lang = String(opts.lang || detect(body, String(opts.fallbackLang || document.documentElement.lang || 'en').slice(0, 2))).slice(0, 2).toLowerCase();
        const cands = await plan(lang, p);
        const parts = sentences(body).slice(0, 80);
        setState(true);
        if (window.NexusLog) window.NexusLog.add('tts', 'Sesli okuma (' + lang + ', ' + (cands[0] && cands[0].engine) + ')', 'ok');
        let ci = 0;
        while (ci < cands.length && cands[ci].engine !== 'system') {
            const c = cands[ci];
            try {
                const ac = audioCtx(); if (ac.state === 'suspended') await ac.resume().catch(() => { });
                let at = ac.currentTime + 0.05;
                let next = synthOne(c, parts[0], p);
                for (let i = 0; i < parts.length; i++) {
                    const r = await next;
                    if (my !== token) return;
                    if (i + 1 < parts.length) { next = synthOne(c, parts[i + 1], p); next.catch(() => { }); }
                    const buf = ac.createBuffer(1, r.pcm.length, r.sr);
                    buf.copyToChannel(r.pcm, 0);
                    const src = ac.createBufferSource(); src.buffer = buf; src.connect(ac.destination);
                    at = Math.max(at, ac.currentTime + 0.02);
                    src.start(at); playing.push(src);
                    src.onended = () => { playing = playing.filter(x => x !== src); if (!playing.length && i === parts.length - 1 && my === token) setState(false); };
                    at += buf.duration + 0.12;
                }
                return;
            } catch (e) {
                console.warn('[tts]', c.engine, e && e.message);
                if (c.engine !== 'cloud') status(c.engine === 'kokoro' ? 'tts.kokoro' : 'tts.piper', 'error', String(e && e.message || e).slice(0, 120));
                if (my !== token) return;
                ci++;
            }
        }
        const sys = cands.find(c => c.engine === 'system');
        status('tts.system', 'running');
        for (const s of parts) { if (my !== token) return; await speakSystem(s, lang, sys && sys.voice, p, my); }
        status('tts.system', 'ready');
        if (my === token) setState(false);
    }

    // synth(text) → WAV bytes (used by Python's speech() for video narration and downloads)
    async function synth(text, opts = {}) {
        const body = clean(text);
        if (!body) throw new Error('empty text');
        const p = Object.assign(prefs(), opts);
        const lang = String(opts.lang || detect(body, String(opts.fallbackLang || document.documentElement.lang || 'en').slice(0, 2))).slice(0, 2).toLowerCase();
        const cands = (await plan(lang, p)).filter(c => c.engine !== 'system');
        if (!cands.length) throw new Error('No on-device voice for language "' + lang + '" yet (only the browser voice, which cannot be recorded).');
        let lastErr = null;
        for (const c of cands) {
            try {
                const chunks = []; let sr = 22050;
                for (const s of sentences(body)) { const r = await synthOne(c, s, p); sr = r.sr; chunks.push(r.pcm, new Float32Array(Math.round(r.sr * 0.18))); }
                const n = chunks.reduce((a, c2) => a + c2.length, 0);
                const all = new Float32Array(n); let o = 0; for (const c2 of chunks) { all.set(c2, o); o += c2.length; }
                return { wav: wav(all, sr), sr, seconds: n / sr, lang, voice: c.voice || c.path.split('/').pop() };
            } catch (e) { lastErr = e; }
        }
        throw lastErr || new Error('speech failed');
    }
    function wav(pcm, sr) {
        const b = new ArrayBuffer(44 + pcm.length * 2), v = new DataView(b);
        const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
        ws(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true);
        v.setUint16(32, 2, true); v.setUint16(34, 16, true); ws(36, 'data'); v.setUint32(40, pcm.length * 2, true);
        for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
        return b;
    }

    function voiceInfo(lang) {
        const t = VOICES[lang] || {};
        const name = v => v ? (v.startsWith('kokoro:') ? 'Kokoro ' + v.slice(7) : v.split('/').pop().replace(/#.*/, '')) : null;
        return { female: (t.female || []).map(name), male: (t.male || []).map(name) };
    }

    window.NexusTTS = {
        unlock() { try { const ac = audioCtx(); ac.resume(); const b = ac.createBuffer(1, 1, 22050); const src = ac.createBufferSource(); src.buffer = b; src.connect(ac.destination); src.start(0); } catch (e) { } },
        speak, stop, synth, detect, prefs, setPrefs, voiceInfo, languages: Object.keys(VOICES),
        get speaking() { return playing.length > 0 || ('speechSynthesis' in window && speechSynthesis.speaking); },
        set onState(fn) { onState = fn; }
    };
})();
