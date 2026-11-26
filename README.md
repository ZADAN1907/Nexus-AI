# Nexus AI

Fast, multilingual AI assistant that runs on Vercel with a free Groq API key.

**Live:** https://nexus-ai-2-seven.vercel.app

## Features

| | |
|---|---|
| 🌍 **Automatic language** | The interface follows the browser / device language (12 UI languages, others fall back to English). The assistant always answers in the language you write in — or in your device language when it can't tell. No language switch needed. |
| 📊 **PowerPoint (.pptx)** | Designed 16:9 decks with 8 colour themes: title, section, bullets, two-column, stats, native editable **charts** (bar/line/pie/doughnut), tables, timelines, quotes, speaker notes. |
| 📝 **Word (.docx)** | Cover page, styled headings, lists, tables, quotes, callouts, header & page numbers. |
| 📕 **PDF** | Vector, print-ready A4 reports (pdfmake). Scripts Roboto can't render (Arabic, CJK, Hindi…) automatically fall back to an HTML renderer. |
| 📗 **Excel (.xlsx)** | Styled header, frozen panes, filters, number / currency / percent / date formats, row formulas and automatic totals. |
| 🎨 **Images & video** | Drawn by the AI itself with Python in the browser (Pillow, matplotlib, NumPy → PNG / MP4). No third-party image service, no rate-limited APIs. |
| 🧭 **Modes (✨ menu)** | 📄 Create document (format picked automatically) · 🎨 Image · 🌐 Web search · 💻 Code · 🧠 Deep thinking. A mode stays on until you clear it. |
| 🔁 **Convert documents** | Every document can be downloaded in other formats too: deck ⇄ Word ⇄ PDF, spreadsheet → PDF / Word / CSV. |
| 🔎 Web search | DuckDuckGo + Bing + Google News + SearXNG + Wikipedia (+ GitHub for coding), full-page reading, follow-up questions rewritten with context. **Live data**: exchange rates (open.er-api.com, open access). Time-sensitive questions are searched automatically. |
| 💻 Code | Complete runnable code, download button per block, **live preview** of HTML/SVG in a sandboxed frame. |
| 🖥️ **Built-in terminal (code interpreter)** | Like Claude: the assistant has its own Python 3.13 sandbox (Pyodide) that runs **in the user's browser** — free, no server, no key. It has a **Linux-like bash shell** (pipes, redirects, ls/cd/grep/find/sed/zip/tar/pip/python… — no apt/gcc/node/network) plus Python. It writes commands/code, runs them, reads the output/errors, fixes and re-runs (up to 6 times), then answers. Each run is a collapsible "terminal" step; created files (MP4, PNG, WAV, CSV, XLSX…) appear with preview + download. Attached files are placed in its working folder. |
| 🖼️ **Create image** / 🎬 **Create video** | Modes that use the terminal: posters, logos, social posts, charts and art (PNG); animated MP4 videos with titles and synthesized music (WebCodecs + Mediabunny). |
| 🛡️ **Protection** | Per-IP rate limits on every API (minute / hour / day), origin check (other sites can't use your API), body-size limits, SSRF-safe page fetching, security headers. |
| 📎 File analysis | PDF, DOCX, PPTX, XLSX/CSV, code/text and images (vision). Drag & drop and paste supported. |
| 🎙️ Voice | Speech-to-text and read-aloud in the device language. |
| ⚡ Other | Streaming with **Stop** button, export any answer to Word/PDF/Excel, chat history, dark/light theme, Google / e-mail / guest sign-in, mobile layout. |

Documents are produced **in the browser** — no server cost, nothing stored.

## Agent features (v4)

Nexus works like an agent: the model writes a tool block, the browser runs it, the result goes back to the model and it continues (up to 12 steps per reply).

| Tool | What it does |
|---|---|
| 🌐 `nexus-search` / `nexus-fetch` | The model searches the web itself, reads the pages it needs and answers with sources. |
| `>_` `nexus-run` / `nexus-sh` | Python 3.13 and a Linux-like shell in the browser (Pyodide): calculations, data analysis, images, MP4 videos, editing uploaded Word/Excel/PowerPoint files in their own format. |
| `{ }` `nexus-js` | JavaScript in an isolated sandbox — code is tested before it is given to the user. |
| ⚡ `nexus-app` | Live apps (HTML or React + Tailwind) in a side panel with versions, code view, download and full-screen. Every app is tested in a hidden browser frame; errors are fixed automatically. |
| 📋 `nexus-plan` | A live task list for bigger jobs. |
| 🧠 `nexus-memory` | Remembers the user's facts and preferences across chats (stored only in the browser; manageable in Settings). |

Also: automatic self-check of documents (empty sections/slides are rewritten before the user sees them), a vision review of generated images, automatic summarising of long chats, Mermaid diagrams, KaTeX math, and "Make from this" buttons that turn any result (document, image, video, app) into another product.

Everything is free and key-less apart from your own `GROQ_API_KEY`; there are no rate-limited third-party image or data services.

## How document & image creation works

The model replies with a fenced block that the front-end turns into a real file:

````
```nexus-doc
{"type":"pptx","title":"…","theme":"ocean","slides":[{"layout":"title","title":"…"}, …]}
```
````

Images and videos are made in the built-in terminal: the model writes Python (Pillow / matplotlib / NumPy), the browser runs it with Pyodide and the result is shown as PNG / MP4.

The schema is described in the system prompt (`assets/js/app.js → systemPrompt()`), the builders are in `assets/js/creators.js`.
Use the ✨ button next to the message box to pick a mode (Document / Image / Web search / Code / Deep thinking).

## Project structure

```
index.html              UI markup
assets/css/app.css      styles
assets/js/i18n.js       UI translations + device-language detection
assets/js/creators.js   PPTX / DOCX / PDF / XLSX builders
assets/js/app.js        chat, streaming, files, search, auth, settings
assets/js/python.js     Python engine bridge, run results, MP4 encoding (WebCodecs + Mediabunny)
assets/py/nexus_shell.py Linux-like bash shell for the sandbox
assets/js/pyworker.js   Pyodide worker + `nexus` helper module (Video, ai_image, save_audio, font)
api/chat.js             Groq chat proxy (streaming, model fallback)
api/models.js           live list of available Groq models
api/vision.js           image understanding (Groq multimodal)
api/search.js           web search aggregator
api/image.js            retired (returns 410)
api/_lib/guard.js       rate limiting, origin check, SSRF guard (shared)
vercel.json             function limits & cache headers
```

## Deploy

1. Import the repository in [Vercel](https://vercel.com/new).
2. Add the environment variable **`GROQ_API_KEY`** (free at [console.groq.com](https://console.groq.com/keys)).
3. Optional:
   - `GROQ_VISION_MODEL` — override the vision model.
   - `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (free at upstash.com, or Vercel KV) — makes rate limits global across all serverless instances. Without them each instance counts in memory.
   - `ALLOWED_ORIGINS` — extra sites allowed to call the API (comma separated). `BLOCKED_IPS` — IPs to block.

   Default limits per IP: chat 20/min · 300/h · 1500/day, search 12/min · 150/h, image proxy 15/min · 200/h, vision 8/min · 80/h.
4. Deploy. For Google sign-in, put your own OAuth Client ID in `assets/js/app.js` (`GOOGLE_CLIENT_ID`) and add your domain to its authorised JavaScript origins.

Local development: `npx vercel dev`.

---

# Nexus AI (Türkçe)

Vercel üzerinde ücretsiz Groq anahtarıyla çalışan, hızlı ve çok dilli yapay zekâ asistanı.

- **Otomatik dil:** Arayüz tarayıcı/cihaz diline göre açılır; asistan yazdığın dilde (anlaşılamazsa cihaz dilinde) cevap verir. Dil seçimi yok.
- **Belge oluşturma:** Tasarımlı PowerPoint sunumları (grafik, tablo, zaman çizelgesi, görsel), Word raporları, PDF ve biçimli Excel tabloları — hepsi tarayıcıda üretilir.
- **Görsel üretimi:** Ücretsiz ve API anahtarsız; varyasyon, yeniden üretme ve indirme.
- **Modlar (✨ menüsü):** 📄 Belge oluştur (format otomatik seçilir), 🎨 Görsel, 🌐 Web arama, 💻 Kod yazma, 🧠 Derin düşünme. Seçilen mod sen kapatana kadar açık kalır.
- **Format dönüştürme:** Her belge diğer formatlarda da indirilebilir: sunum ⇄ Word ⇄ PDF, tablo → PDF / Word / CSV.
- **Web arama:** Çoklu arama motoru, sayfa okuma, döviz kuru için canlı veri (açık erişimli open.er-api); güncel bilgi isteyen sorular otomatik aranır.
- **Kod:** Eksiksiz kod, blok başına indirme, HTML/SVG için güvenli canlı önizleme.
- **🖥️ Dahili terminal:** Claude gibi, asistanın kendi Python 3.13 terminali var (kullanıcının tarayıcısında, ücretsiz). **Linux benzeri bash kabuğu** (|, >, ls, cd, grep, find, sed, zip, tar, pip, python… — apt/gcc/node/internet yok) ve Python kullanır. Kodu yazar, çalıştırır, çıktıya/hataya bakar, düzeltip tekrar dener, sonra cevap verir. Her çalıştırma açılır-kapanır bir adım olarak görünür; üretilen dosyalar (MP4, PNG, WAV, CSV, XLSX…) önizleme ve indirme butonuyla gelir. Eklenen dosyalar terminalin klasörüne konur.
- **🖼️ Görsel oluştur / 🎬 Video oluştur:** Terminali kullanan modlar: poster, logo, sosyal medya görseli, grafik; yazılı ve müzikli animasyonlu MP4.
- **Koruma:** Her API'de IP başına hız limiti (dakika/saat/gün), başka sitelerin API'yi kullanmasını engelleyen origin kontrolü, istek boyutu limitleri, güvenlik başlıkları. İsteğe bağlı `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` ile limitler tüm sunucularda ortak sayılır.
- **Diğer:** Dosya analizi (PDF/Word/PowerPoint/Excel/görsel), sesli giriş/okuma, yanıtı durdurma, cevapları Word/PDF/Excel olarak dışa aktarma, sohbet geçmişi, açık/koyu tema.

Kurulum: Vercel'de projeyi içe aktar, `GROQ_API_KEY` ortam değişkenini ekle ve yayınla.

## Ajan özellikleri (v4)

- **Kendi kendine araştırma:** Model web'de kendisi arar, gereken sayfaları açıp okur, kaynaklı cevap verir.
- **Terminal:** Python 3.13 ve Linux benzeri kabuk tarayıcıda çalışır; hesap, veri analizi, görsel, MP4 video, yüklenen Word/Excel/PowerPoint dosyasını kendi formatında düzenleme.
- **JavaScript testi:** Kod kullanıcıya verilmeden önce yalıtılmış ortamda çalıştırılıp denenir.
- **Canlı uygulama paneli:** HTML veya React uygulamaları yanda açılır (sürümler, kod, indirme, tam ekran). Her uygulama gizli bir tarayıcı çerçevesinde test edilir, hata çıkarsa otomatik düzeltilir.
- **Görev listesi, hafıza, uzun sohbet özeti, belge öz-kontrolü, görsel kalite kontrolü, Mermaid diyagram, KaTeX formül** ve her üründen yeni ürün yapan **"Bundan yap"** düğmeleri.
- Hepsi ücretsiz; senin `GROQ_API_KEY` dışında anahtar ya da sınırlı dış servis yok.
