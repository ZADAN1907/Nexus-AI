/* Nexus AI — agent helpers: live app panel (artifacts), automatic app tests, an isolated JavaScript runner,
   Mermaid diagrams and KaTeX math. Everything runs in the browser with free CDN libraries; no keys, no servers. */
(function () {
    'use strict';
    const I18N = window.NexusI18n;
    const t = (k, ...a) => I18N.t(k, ...a);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const rid = () => Math.random().toString(36).slice(2, 10);
    const json = s => JSON.stringify(String(s)).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

    // ------------------------------------------------------------------ artifacts: build a runnable page
    // Reports errors / readiness to the parent page with postMessage (the frame is sandboxed: no access to Nexus).
    // The preview runs in an opaque-origin sandbox where localStorage/sessionStorage throw: give apps an in-memory
    // stand-in so they work (the downloaded file uses the real storage).
    const STORAGE_SHIM = `(function(){function mk(){var M={};return{getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(M,k)?M[k]:null},setItem:function(k,v){M[String(k)]=String(v)},removeItem:function(k){delete M[String(k)]},clear:function(){M={}},key:function(i){return Object.keys(M)[i]||null},get length(){return Object.keys(M).length}}}['localStorage','sessionStorage'].forEach(function(n){try{window[n].getItem('__nx')}catch(e){try{Object.defineProperty(window,n,{configurable:true,value:mk()})}catch(_){}}});try{document.cookie}catch(e){try{Object.defineProperty(document,'cookie',{configurable:true,get:function(){return''},set:function(){}})}catch(_){}}})();`;
    function reporter(id) {
        return `<script>${STORAGE_SHIM}window.__NX_ID=${json(id)};(function(){function send(type,msg){try{parent.postMessage({nexusArtifact:true,id:window.__NX_ID,type:type,msg:String(msg).slice(0,1500)},'*')}catch(e){}}window.__nxSend=send;
window.addEventListener('error',function(e){var tg=e.target;if(tg&&tg!==window&&(tg.src||tg.href)){send('resource','Could not load '+(tg.src||tg.href));return}var m=e.message||'Error';if(m==='Script error.')m='Script error inside a library loaded from another site (no details). Check how you call that library, or load it with crossorigin="anonymous".';if(e.lineno)m+=' (line '+e.lineno+(e.colno?':'+e.colno:'')+')';if(e.error&&e.error.stack)m+='\n'+String(e.error.stack).split('\n').slice(1,4).join('\n');send('error',m)},true);
window.addEventListener('unhandledrejection',function(e){var r=e.reason;send('error','Unhandled promise rejection: '+(r&&(r.message||r))||'')});
var ce=console.error;console.error=function(){try{send('console',[].map.call(arguments,function(a){return a&&a.message?a.message:String(a)}).join(' '))}catch(_){}return ce.apply(console,arguments)};
window.addEventListener('load',function(){setTimeout(function(){var b=document.body,r=document.getElementById('root');send('ready',JSON.stringify({text:b?(b.innerText||'').trim().length:0,els:b?b.getElementsByTagName('*').length:0,root:r?r.childElementCount:-1}))},1800)});})();<\/script>`;
    }

    const LIBS = {
        babel: 'https://cdn.jsdelivr.net/npm/@babel/standalone@7/babel.min.js',
        tailwind: 'https://cdn.tailwindcss.com'
    };
    const ESM = 'https://esm.sh/';
    const REACT_V = '18.3.1';

    // Every bare import in a React app is served by esm.sh as an ES module with React kept external, so any npm
    // package works and there is exactly one React. Module scripts are CORS-loaded, so errors keep their messages.
    function moduleSpecifiers(src) {
        const mods = new Set();
        String(src || '').replace(/\b(?:import|export)\s+(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g, (m, a, b) => { const x = a || b; if (x && !/^(\.|\/|https?:|data:|blob:)/.test(x)) mods.add(x); return m; });
        return [...mods];
    }
    function importMap(mods) {
        const imports = {
            'react': `${ESM}react@${REACT_V}`, 'react/': `${ESM}react@${REACT_V}/`,
            'react-dom': `${ESM}react-dom@${REACT_V}`, 'react-dom/': `${ESM}react-dom@${REACT_V}/`
        };
        const css = [];
        mods.forEach(m => {
            if (/^react(-dom)?(\/|$)/.test(m)) return;
            if (/\.(css|scss|less)$/.test(m)) { css.push(`https://cdn.jsdelivr.net/npm/${m.replace(/\.(scss|less)$/, '.css')}`); return; }
            imports[m] = `${ESM}${m}${m.includes('?') ? '&' : '?'}external=react,react-dom`;
        });
        return { imports, css };
    }
    // Turn the component file into a module that mounts itself. Unknown lucide icon names fall back to a dot
    // instead of breaking the whole app (models sometimes invent icon names).
    function prepReact(src) {
        let code = String(src || '');
        code = code.replace(/^\s*import\s+['"][^'"]+\.(css|scss|less)['"];?[ \t]*$/gm, '');
        code = code.replace(/^\s*import\s*\{([^}]*)\}\s*from\s*['"]lucide-react['"];?[ \t]*$/gm, (m, list) => {
            const names = list.split(',').map(x => x.trim()).filter(Boolean).map(x => x.split(/\s+as\s+/));
            return `import * as __lucide from 'lucide-react';\n` + names.map(([a, b]) => `const ${b || a} = __lucide[${json(a)}] || __lucide[${json(a.replace(/Icon$/, ''))}] || __nxIcon;`).join('\n');
        });
        let name = null, m;
        if ((m = code.match(/export\s+default\s+(async\s+)?function\s*(\w+)?/))) {
            name = m[2] || '__NxApp';
            code = code.replace(/export\s+default\s+(async\s+)?function\s*(\w+)?/, 'function ' + name);
        } else if ((m = code.match(/export\s+default\s+class\s+(\w+)/))) { name = m[1]; code = code.replace(/export\s+default\s+class/, 'class'); }
        else if ((m = code.match(/export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/m))) { name = m[1]; code = code.replace(/export\s+default\s+[A-Za-z_$][\w$]*\s*;?\s*$/m, ''); }
        else if (/export\s+default\s+/.test(code)) { code = code.replace(/export\s+default\s+/, 'const __NxApp = '); name = '__NxApp'; }
        if (!name) { const f = code.match(/(?:function|const|class)\s+(App)\b/); name = f ? f[1] : null; }
        code += name
            ? `\nimport { createRoot as __nxRoot } from 'react-dom/client';\nimport { createElement as __nxEl } from 'react';\n__nxRoot(document.getElementById('root')).render(__nxEl(${name}));`
            : `\nthrow new Error('No component found: add "export default function App() { ... }"');`;
        return { code };
    }

    // Pages that would show as raw HTML get styling: Tailwind classes without Tailwind → load Tailwind; no CSS at all →
    // a clean, modern base stylesheet (so a plain answer never looks like unstyled 1995 HTML).
    const BASE_CSS = `*,*::before,*::after{box-sizing:border-box}html{color-scheme:light}body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;line-height:1.6;color:#1f2937;background:#f6f7f9;margin:0;padding:32px 20px}body>*{max-width:880px;margin-left:auto;margin-right:auto}h1,h2,h3,h4{line-height:1.25;color:#0f172a;margin:1.2em 0 .5em}h1{font-size:2rem}p{margin:.6em 0}a{color:#2563eb}img,video,canvas,svg{max-width:100%;height:auto}button,input,select,textarea{font:inherit;color:inherit;padding:.6em .85em;border:1px solid #d0d7e2;border-radius:10px;background:#fff;outline:none}input:focus,select:focus,textarea:focus{border-color:#6366f1;box-shadow:0 0 0 3px rgba(99,102,241,.18)}button,input[type=submit],input[type=button]{background:#111827;color:#fff;border-color:#111827;cursor:pointer;font-weight:600;transition:transform .1s,opacity .15s}button:hover{opacity:.9}button:active{transform:scale(.98)}form,section,article,.card{background:#fff;border:1px solid #e5e7eb;border-radius:16px;padding:20px;margin:16px auto;box-shadow:0 1px 3px rgba(15,23,42,.06)}label{display:block;font-weight:600;margin:.6em 0 .25em}table{border-collapse:collapse;width:100%;background:#fff;border-radius:12px;overflow:hidden}th,td{border-bottom:1px solid #e5e7eb;padding:.6em .8em;text-align:left}th{background:#f1f5f9;font-weight:600}ul,ol{padding-left:1.3em}code,pre{background:#eef1f5;border-radius:6px}code{padding:.1em .35em}pre{padding:12px;overflow:auto}header,nav,footer{max-width:880px;margin:0 auto 16px}nav a{margin-right:14px;text-decoration:none;font-weight:600}`;
    function autoStyle(html) {
        if (/cdn\.tailwindcss\.com|tailwindcss/i.test(html)) return html;
        const classes = (html.match(/class(Name)?=["'][^"']*["']/g) || []).join(' ');
        const tw = (classes.match(/\b(flex|grid|hidden|block|p[xytrbl]?-\d+|m[xytrbl]?-(\d+|auto)|gap-\d+|bg-[a-z]+-\d{2,3}|text-(xs|sm|base|lg|[2-9]?xl|[a-z]+-\d{2,3})|rounded(-[a-z0-9]+)?|shadow(-[a-z]+)?|w-(full|\d+)|h-(full|screen|\d+)|items-center|justify-(center|between)|font-(bold|semibold|medium))\b/g) || []).length;
        const inject = tag => /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, h => h + tag) : /<html[^>]*>/i.test(html) ? html.replace(/<html[^>]*>/i, h => h + '<head>' + tag + '</head>') : tag + html;
        if (tw >= 4) return inject(`<script src="https://cdn.tailwindcss.com" crossorigin="anonymous"><\/script>`);
        const hasCss = /<style[\s>]|<link[^>]+stylesheet|style=["'][^"']{12,}/i.test(html);
        if (!hasCss && /<(div|form|table|button|h1|h2|section|ul|p|input)\b/i.test(html)) return inject(`<style>${BASE_CSS}</style>`);
        return html;
    }
    // CDN scripts in hand-written pages get crossorigin, so their errors are reported with real messages.
    function corsScripts(html) {
        return html.replace(/<script\b([^>]*\bsrc=["']https:\/\/(?:cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|esm\.sh|cdn\.tailwindcss\.com)[^"']*["'][^>]*)>/gi,
            (m, attrs) => /crossorigin/i.test(attrs) ? m : `<script${attrs} crossorigin="anonymous">`);
    }

    function buildHtml(code, kind, id) {
        id = id || 'panel';
        if (kind === 'react') {
            const { code: js } = prepReact(code);
            const { imports, css } = importMap(moduleSpecifiers(js));
            return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${reporter(id)}
<script type="importmap">${JSON.stringify({ imports }).replace(/</g, '\\u003c')}<\/script>
<script src="${LIBS.tailwind}"><\/script>
<script src="${LIBS.babel}" crossorigin="anonymous"><\/script>
${css.map(h => `<link rel="stylesheet" href="${h}">`).join('\n')}
<style>html,body{margin:0;font-family:system-ui,-apple-system,'Segoe UI',sans-serif}</style></head><body><div id="root"></div>
<script>window.__nxIcon=function(p){p=p||{};var s=p.size||20;return null};
(function(){var src=${json(js)};function fail(m){var d=document.createElement('pre');d.style.cssText='color:#b00020;background:#fff0f0;margin:12px;padding:14px;border-radius:8px;white-space:pre-wrap;font:13px monospace';d.textContent=m;document.body.appendChild(d)}
try{if(!window.Babel)throw new Error('Preview libraries could not be loaded (check the internet connection).');
var out=Babel.transform(src,{presets:[['typescript',{isTSX:true,allExtensions:true}],['react',{runtime:'automatic'}]],filename:'App.tsx',sourceType:'module'}).code;
var s=document.createElement('script');s.type='module';s.textContent=out;
s.onerror=function(){var m='A package could not be loaded from esm.sh: '+${json(moduleSpecifiers(js).filter(x => !/^react/.test(x)).join(', ') || 'none')}+'. Check the package names and their exports.';fail(m);window.__nxSend&&window.__nxSend('error',m)};
document.body.appendChild(s)}catch(e){fail(String(e&&e.message||e));setTimeout(function(){throw e},0)}})();<\/script></body></html>`;
        }
        if (kind === 'svg') return `<!doctype html><html><head><meta charset="utf-8">${reporter(id)}</head><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#fff">${code}</body></html>`;
        let html = autoStyle(corsScripts(String(code || '')));
        if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, h => h + reporter(id));
        else if (/<html[^>]*>/i.test(html)) html = html.replace(/<html[^>]*>/i, h => h + '<head>' + reporter(id) + '</head>');
        else html = reporter(id) + html;
        return html;
    }

    function info(code, kind) {
        const s = String(code || '');
        let title = '';
        const tm = s.match(/<title[^>]*>([^<]{1,80})<\/title>/i); if (tm) title = tm[1].trim();
        if (!title) { const h = s.match(/<h1[^>]*>([^<]{1,80})<\/h1>/i); if (h) title = h[1].trim(); }
        if (!title && kind === 'react') { const c = s.match(/\/\/\s*title:\s*(.{1,80})/i) || s.match(/export\s+default\s+function\s+(\w+)/); if (c) title = c[1].replace(/([a-z])([A-Z])/g, '$1 $2').trim(); }
        return { title: title || (kind === 'react' ? 'React app' : kind === 'svg' ? 'SVG' : 'Web app'), lines: s.split('\n').length };
    }

    // ------------------------------------------------------------------ automatic test in a hidden sandbox
    function testArtifact(code, kind, timeoutMs) {
        return new Promise(resolve => {
            const id = 'test-' + rid();
            const errors = [], warnings = [];
            const t0 = performance.now();
            const ifr = document.createElement('iframe');
            ifr.setAttribute('sandbox', 'allow-scripts');
            ifr.setAttribute('aria-hidden', 'true');
            ifr.style.cssText = 'position:fixed;left:-12000px;top:0;width:1100px;height:760px;border:0;opacity:0;pointer-events:none';
            let done = false;
            const finish = stats => {
                if (done) return; done = true;
                clearTimeout(timer); window.removeEventListener('message', onMsg); ifr.remove();
                if (stats && kind === 'react' && stats.root === 0 && !errors.length) errors.push('The React app rendered nothing (empty #root). Check that the component returns JSX and is the default export.');
                if (stats && kind !== 'react' && stats.text === 0 && stats.els < 4 && !errors.length) warnings.push('The page looks blank.');
                if (!stats && !errors.length) warnings.push('The page did not finish loading within ' + Math.round((timeoutMs || 15000) / 1000) + ' s (slow network or a long-running script).');
                resolve({ ok: !errors.length, errors, warnings, stats, ms: Math.round(performance.now() - t0) });
            };
            const onMsg = e => {
                const d = e.data;
                if (!d || !d.nexusArtifact || d.id !== id) return;
                if (d.type === 'error') { if (!errors.includes(d.msg) && errors.length < 8) errors.push(d.msg); }
                else if (d.type === 'resource' || d.type === 'console') { if (warnings.length < 8 && !warnings.includes(d.msg)) warnings.push(d.msg); }
                else if (d.type === 'ready') { let st = null; try { st = JSON.parse(d.msg); } catch (_) { } setTimeout(() => finish(st), errors.length ? 0 : 300); }
            };
            window.addEventListener('message', onMsg);
            const timer = setTimeout(() => finish(null), timeoutMs || 15000);
            ifr.srcdoc = buildHtml(code, kind, id);
            document.body.appendChild(ifr);
        });
    }

    // ------------------------------------------------------------------ isolated JavaScript runner
    // A sandboxed frame (no access to Nexus) starts a Worker, so endless loops can be stopped by removing the frame.
    function runJs(code, opts) {
        opts = opts || {};
        return new Promise(resolve => {
            const id = 'js-' + rid();
            const t0 = performance.now();
            let out = '', error = null, done = false;
            const ifr = document.createElement('iframe');
            ifr.setAttribute('sandbox', 'allow-scripts');
            ifr.style.cssText = 'position:fixed;left:-12000px;top:0;width:10px;height:10px;border:0;opacity:0';
            const finish = () => {
                if (done) return; done = true;
                clearTimeout(timer); window.removeEventListener('message', onMsg); ifr.remove();
                resolve({ out, error, ms: Math.round(performance.now() - t0) });
            };
            const onMsg = e => {
                const d = e.data;
                if (!d || d.nxjs !== id) return;
                if (d.t === 'o') { out += d.s + '\n'; if (opts.onOut) opts.onOut(d.s + '\n'); }
                else if (d.t === 'e') { out += d.s + '\n'; if (opts.onOut) opts.onOut(d.s + '\n'); }
                else if (d.t === 'x') { error = (error ? error + '\n' : '') + d.s; }
                else if (d.t === 'done') finish();
                if (out.length > 200000) { out = out.slice(-100000); }
            };
            window.addEventListener('message', onMsg);
            const timer = setTimeout(() => { error = (error ? error + '\n' : '') + 'Timeout: the code ran longer than ' + Math.round((opts.timeout || 20000) / 1000) + ' s and was stopped.'; finish(); }, opts.timeout || 20000);
            if (opts.signal) opts.signal.addEventListener('abort', () => { error = 'Stopped.'; finish(); });
            const workerSrc = `const __s=(t,a)=>postMessage({t,s:a.map(x=>{if(typeof x==='string')return x;if(x instanceof Error)return x.stack||x.message;try{return JSON.stringify(x,(k,v)=>typeof v==='bigint'?v.toString()+'n':v instanceof Map?Object.fromEntries(v):v instanceof Set?[...v]:v,2)}catch(e){return String(x)}}).join(' ')});
console.log=(...a)=>__s('o',a);console.info=console.log;console.debug=console.log;console.warn=(...a)=>__s('o',a);console.error=(...a)=>__s('e',a);console.table=(d)=>__s('o',[d]);
self.addEventListener('unhandledrejection',e=>postMessage({t:'x',s:'Unhandled promise rejection: '+((e.reason&&e.reason.stack)||e.reason)}));
const __AF=(async()=>{}).constructor;
self.onmessage=async ev=>{let f;try{f=new __AF(ev.data)}catch(e){postMessage({t:'x',s:'SyntaxError: '+e.message});postMessage({t:'done'});return}
try{const r=await f();if(r!==undefined)__s('o',['→',r])}catch(e){postMessage({t:'x',s:(e&&e.stack)||String(e)})}postMessage({t:'done'})};`;
            ifr.srcdoc = `<!doctype html><script>(function(){var ID=${json(id)};function up(m){m.nxjs=ID;parent.postMessage(m,'*')}
try{var w=new Worker(URL.createObjectURL(new Blob([${json(workerSrc)}],{type:'text/javascript'})));w.onmessage=function(e){up(e.data)};w.onerror=function(e){up({t:'x',s:(e.message||'Worker error')+(e.lineno?' (line '+e.lineno+')':'')});up({t:'done'});e.preventDefault()};w.postMessage(${json(code)})}
catch(e){up({t:'x',s:'Could not start the JavaScript sandbox: '+e.message});up({t:'done'})}})();<\/script>`;
            document.body.appendChild(ifr);
        });
    }

    // ------------------------------------------------------------------ side panel (live preview, code, versions)
    let panel = null, cur = null, panelErr = [];
    function ensurePanel() {
        if (panel) return panel;
        panel = document.createElement('aside');
        panel.id = 'artifactPanel'; panel.className = 'art-panel';
        panel.innerHTML = `<div class="art-head">
            <div class="art-titles"><div class="art-title"></div><select class="art-ver" aria-label="version"></select></div>
            <div class="art-tabs"><button type="button" data-tab="preview" class="on"></button><button type="button" data-tab="code"></button></div>
            <div class="art-actions">
              <button type="button" class="art-btn" data-act="improve"></button>
              <button type="button" class="art-btn icon" data-act="reload">${(window.ico ? window.ico('refresh', 15) : '')}</button>
              <button type="button" class="art-btn icon" data-act="copy">${(window.ico ? window.ico('copy', 15) : '')}</button>
              <button type="button" class="art-btn icon" data-act="dl">${(window.ico ? window.ico('download', 15) : '')}</button>
              <button type="button" class="art-btn icon" data-act="newtab">${(window.ico ? window.ico('external', 15) : '')}</button>
              <button type="button" class="art-btn icon" data-act="close">${(window.ico ? window.ico('x', 15) : '')}</button>
            </div></div>
            <div class="art-err" hidden><span class="art-err-msg"></span><button type="button" class="art-btn" data-act="fix"></button></div>
            <div class="art-body"><iframe class="art-frame" sandbox="allow-scripts allow-modals allow-forms allow-popups allow-downloads" referrerpolicy="no-referrer" title="app"></iframe><pre class="art-code"><code></code></pre></div>`;
        document.body.appendChild(panel);
        const q = s => panel.querySelector(s);
        q('[data-tab="preview"]').textContent = t('artPreview');
        q('[data-tab="code"]').textContent = t('artCode');
        q('[data-act="improve"]').innerHTML = (window.ico ? window.ico('sparkles', 13) + ' ' : '') + esc(t('improve'));
        q('[data-act="fix"]').innerHTML = (window.ico ? window.ico('wrench', 13) + ' ' : '') + esc(t('fixIt'));
        q('[data-act="copy"]').title = t('copy'); q('[data-act="dl"]').title = t('download');
        q('[data-act="newtab"]').title = t('openFull'); q('[data-act="close"]').title = t('close');
        panel.querySelectorAll('.art-tabs button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
        q('.art-ver').onchange = e => { const v = cur && cur.versions[+e.target.value]; if (v) show(v, cur.versions, +e.target.value); };
        panel.addEventListener('click', e => {
            const b = e.target.closest('[data-act]'); if (!b || !cur) return;
            const a = b.dataset.act, v = cur.item;
            if (a === 'close') closePanel();
            else if (a === 'reload') show(v, cur.versions, cur.idx);
            else if (a === 'copy') navigator.clipboard.writeText(v.code).then(() => { b.innerHTML = window.ico ? window.ico('check', 15) : 'OK'; setTimeout(() => (b.innerHTML = window.ico ? window.ico('copy', 15) : ''), 1400); });
            else if (a === 'dl') download(v);
            else if (a === 'newtab') openTab(v);
            else if (a === 'improve' && cur.onImprove) cur.onImprove(v);
            else if (a === 'fix' && cur.onFix) cur.onFix(v, panelErr.slice(0, 3).join('\n'));
        });
        return panel;
    }
    function setTab(tab) {
        panel.querySelectorAll('.art-tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
        panel.classList.toggle('show-code', tab === 'code');
        if (tab === 'code' && window.Prism) { try { Prism.highlightElement(panel.querySelector('.art-code code')); } catch (e) { } }
    }
    function show(item, versions, idx) {
        cur = Object.assign(cur || {}, { item, versions, idx });
        panelErr = [];
        panel.querySelector('.art-err').hidden = true;
        panel.querySelector('.art-title').textContent = info(item.code, item.kind).title;
        const sel = panel.querySelector('.art-ver');
        sel.innerHTML = versions.map((v, i) => `<option value="${i}">v${i + 1} · ${esc(info(v.code, v.kind).title.slice(0, 28))}</option>`).join('');
        sel.value = String(idx); sel.style.display = versions.length > 1 ? '' : 'none';
        const codeEl = panel.querySelector('.art-code code');
        codeEl.className = 'language-' + (item.kind === 'react' ? 'jsx' : item.kind === 'svg' ? 'markup' : 'html');
        codeEl.textContent = item.code;
        panel.querySelector('.art-frame').srcdoc = buildHtml(item.code, item.kind, 'panel');
        if (panel.classList.contains('show-code') && window.Prism) { try { Prism.highlightElement(codeEl); } catch (e) { } }
    }
    function openPanel(item, versions, idx, handlers) {
        ensurePanel();
        cur = Object.assign({}, handlers || {});
        show(item, versions && versions.length ? versions : [item], versions && versions.length ? idx : 0);
        document.body.classList.add('art-open');
    }
    function closePanel() {
        if (!panel) return;
        document.body.classList.remove('art-open');
        panel.querySelector('.art-frame').srcdoc = '';
    }
    function isOpen() { return document.body.classList.contains('art-open'); }
    window.addEventListener('message', e => {
        const d = e.data;
        if (!panel || !d || !d.nexusArtifact || d.id !== 'panel' || d.type !== 'error') return;
        if (panelErr.length < 5) panelErr.push(d.msg);
        const box = panel.querySelector('.art-err');
        box.querySelector('.art-err-msg').textContent = panelErr[0];
        box.hidden = !cur || !cur.onFix ? true : false;
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && isOpen()) closePanel(); });

    function fileName(item) {
        const base = info(item.code, item.kind).title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'nexus-app';
        return base + (item.kind === 'react' ? '.jsx' : item.kind === 'svg' ? '.svg' : '.html');
    }
    function download(item) {
        const blob = new Blob([item.code], { type: (item.kind === 'svg' ? 'image/svg+xml' : 'text/plain') + ';charset=utf-8' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fileName(item);
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
    // Full-screen view in a new tab. The app still runs in a sandboxed frame there, never with this site's origin.
    function openTab(item) {
        const w = window.open('', '_blank');
        if (!w) return;
        const title = esc(info(item.code, item.kind).title);
        w.document.write(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>html,body{margin:0;height:100%;background:#fff}iframe{border:0;width:100%;height:100%;display:block}</style></head><body><iframe sandbox="allow-scripts allow-modals allow-forms allow-popups allow-downloads" referrerpolicy="no-referrer"></iframe></body></html>`);
        w.document.close();
        try { w.opener = null; } catch (e) { }
        w.document.querySelector('iframe').srcdoc = buildHtml(item.code, item.kind, 'tab');
    }

    // ------------------------------------------------------------------ CDN loaders
    const loaded = {};
    function loadScript(url, test) {
        if (test && test()) return Promise.resolve();
        if (loaded[url]) return loaded[url];
        return (loaded[url] = new Promise((res, rej) => {
            const s = document.createElement('script'); s.src = url; s.async = true;
            s.onload = () => res(); s.onerror = () => { delete loaded[url]; rej(new Error('load ' + url)); };
            document.head.appendChild(s);
        }));
    }
    function loadCss(url) {
        if (document.querySelector(`link[href="${url}"]`)) return;
        const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = url; document.head.appendChild(l);
    }

    // ------------------------------------------------------------------ math (KaTeX)
    const KATEX = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/';
    // Pull math out of markdown before it is parsed, so the parser cannot break it.
    function protectMath(md) {
        const maths = [];
        const put = (tex, display) => { maths.push({ tex: tex.trim(), display }); return `NXMATH${maths.length - 1}Q`; };
        const parts = String(md || '').split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/);
        for (let i = 0; i < parts.length; i += 2) {
            let p = parts[i];
            if (!p || !/[$\\]/.test(p)) continue;
            p = p.replace(/\$\$([\s\S]{1,4000}?)\$\$/g, (m, x) => put(x, true));
            p = p.replace(/\\\[([\s\S]{1,4000}?)\\\]/g, (m, x) => put(x, true));
            p = p.replace(/\\\(([\s\S]{1,1000}?)\\\)/g, (m, x) => put(x, false));
            p = p.replace(/(^|[^\\$\w])\$(?![\s$])([^$\n]{1,300}?[^\s\\$])\$(?![\w$])/g, (m, pre, x) => /[\\^_{}=]/.test(x) && !/^\d[\d.,\s]*$/.test(x) ? pre + put(x, false) : m);
            parts[i] = p;
        }
        return { md: parts.join(''), maths };
    }
    function restoreMath(html, maths) {
        if (!maths.length) return html;
        return html.replace(/NXMATH(\d+)Q/g, (m, i) => { const x = maths[+i]; return x ? `<span class="nx-math${x.display ? ' nx-math-d' : ''}">${esc(x.tex)}</span>` : m; });
    }
    function renderMath(root) {
        const els = [...(root || document).querySelectorAll('.nx-math:not(.done)')];
        if (!els.length) return;
        loadCss(KATEX + 'katex.min.css');
        loadScript(KATEX + 'katex.min.js', () => window.katex).then(() => {
            els.forEach(el => {
                if (el.classList.contains('done')) return;
                const tex = el.textContent;
                try { window.katex.render(tex, el, { displayMode: el.classList.contains('nx-math-d'), throwOnError: false, strict: false, output: 'htmlAndMathml' }); el.classList.add('done'); el.title = tex; }
                catch (e) { el.classList.add('done'); }
            });
        }).catch(() => { });
    }

    // ------------------------------------------------------------------ diagrams (Mermaid)
    let mermaidP = null, mid = 0;
    const svgCache = new Map();
    function mermaidLib() {
        if (!mermaidP) mermaidP = import('https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs').then(m => {
            const lib = m.default || m;
            lib.initialize({ startOnLoad: false, securityLevel: 'strict', theme: document.body.classList.contains('light-theme') ? 'default' : 'dark', fontFamily: 'Inter, sans-serif' });
            return lib;
        }).catch(e => { mermaidP = null; throw e; });
        return mermaidP;
    }
    function renderMermaid(root) {
        (root || document).querySelectorAll('pre code.language-mermaid').forEach(code => {
            const pre = code.closest('pre'); if (!pre || pre.dataset.mm) return;
            pre.dataset.mm = '1';
            const src = code.textContent;
            const box = document.createElement('div'); box.className = 'mermaid-box';
            box.innerHTML = `<div class="mm-svg"><span class="spinner"></span></div><div class="mm-tools"><button type="button" class="copy-button" data-a="code">${esc(t('artCode'))}</button><button type="button" class="copy-button" data-a="svg">${(window.ico ? window.ico('download', 12) : '')} SVG</button></div>`;
            pre.before(box); pre.style.display = 'none';
            const done = svg => {
                box.querySelector('.mm-svg').innerHTML = svg;
                box.querySelector('[data-a="svg"]').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })); a.download = 'diagram.svg'; a.click(); };
            };
            box.querySelector('[data-a="code"]').onclick = () => { pre.style.display = pre.style.display === 'none' ? '' : 'none'; };
            if (svgCache.has(src)) { done(svgCache.get(src)); return; }
            mermaidLib().then(lib => lib.render('nxmm' + (++mid), src)).then(r => { svgCache.set(src, r.svg); done(r.svg); })
                .catch(() => { box.remove(); pre.style.display = ''; });
        });
    }

    // ------------------------------------------------------------------ plan / task list
    function parsePlan(text) {
        const items = [];
        String(text || '').split('\n').forEach(line => {
            const m = line.match(/^\s*(?:[-*]|\d+[.)])?\s*\[( |x|X|~|-|>)\]\s*(.+)$/);
            if (m) items.push({ state: /x/i.test(m[1]) ? 'done' : /[~>-]/.test(m[1]) ? 'doing' : 'todo', text: m[2].trim() });
            else if (line.trim() && !items.length && !/^#/.test(line.trim())) items.push({ state: 'todo', text: line.replace(/^\s*[-*\d.)]+\s*/, '').trim() });
        });
        return items.slice(0, 20);
    }
    function planHtml(items) {
        const done = items.filter(i => i.state === 'done').length;
        return `<div class="plan-card"><div class="plan-head"><span>${(window.ico ? window.ico('plan', 14) : '')} ${esc(t('planTitle'))}</span><span class="plan-count">${done}/${items.length}</span></div>
            <div class="plan-bar"><i style="width:${items.length ? Math.round(done / items.length * 100) : 0}%"></i></div>
            <ul>${items.map(i => `<li class="pl-${i.state}"><span class="pl-box">${i.state === 'done' ? (window.ico ? window.ico('check', 11) : '') : i.state === 'doing' ? '<span class="spinner"></span>' : ''}</span><span>${esc(i.text)}</span></li>`).join('')}</ul></div>`;
    }

    // ------------------------------------------------------------------ image helpers for the visual self-review
    async function imageToJpegBase64(blob, maxSide) {
        const bmp = await createImageBitmap(blob);
        const s = Math.min(1, (maxSide || 1024) / Math.max(bmp.width, bmp.height));
        const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s));
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
        const w = bmp.width, h = bmp.height; bmp.close && bmp.close();
        return { b64: c.toDataURL('image/jpeg', 0.85).split(',')[1], width: w, height: h };
    }
    function pngSize(bytes) {
        try {
            const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
            if (u[0] === 0x89 && u[1] === 0x50) { const dv = new DataView(u.buffer, u.byteOffset); return { w: dv.getUint32(16), h: dv.getUint32(20) }; }
        } catch (e) { }
        return null;
    }

    window.NexusAgent = { buildHtml, info, testArtifact, runJs, openPanel, closePanel, isOpen, protectMath, restoreMath, renderMath, renderMermaid, parsePlan, planHtml, imageToJpegBase64, pngSize, download };
})();
