# Nexus AI

Fast, multilingual AI assistant that runs on Vercel with a free Groq API key.

**Live:** https://nexus-ai-2-seven.vercel.app

## Features

| | |
|---|---|
| 🌍 **Automatic language** | The interface follows the browser / device language (12 UI languages, others fall back to English). The assistant always answers in the language you write in — or in your device language when it can't tell. No language switch needed. |
| 📊 **PowerPoint (.pptx)** | Designed 16:9 decks with 8 colour themes: title, section, bullets, two-column, stats, native editable **charts** (bar/line/pie/doughnut), tables, timelines, quotes, full-bleed images, speaker notes. |
| 📝 **Word (.docx)** | Cover page, styled headings, lists, tables, quotes, callouts, AI images, header & page numbers. |
| 📕 **PDF** | Vector, print-ready A4 reports (pdfmake). Scripts Roboto can't render (Arabic, CJK, Hindi…) automatically fall back to an HTML renderer. |
| 📗 **Excel (.xlsx)** | Styled header, frozen panes, filters, number / currency / percent / date formats, row formulas and automatic totals. |
| 🎨 **Image generation** | Free, **no API key** (Pollinations.ai), up to 4 variations, regenerate, download. `/api/image` proxies requests when the direct call is blocked. |
| 🔎 Web search | SearXNG + Wikipedia + DuckDuckGo (+ GitHub for coding questions), full-page reading, sources box. |
| 📎 File analysis | PDF, DOCX, PPTX, XLSX/CSV, code/text and images (vision). Drag & drop and paste supported. |
| 🎙️ Voice | Speech-to-text and read-aloud in the device language. |
| ⚡ Other | Streaming with **Stop** button, export any answer to Word/PDF/Excel, chat history, dark/light theme, Google / e-mail / guest sign-in, mobile layout. |

Documents are produced **in the browser** — no server cost, nothing stored.

## How document & image creation works

The model replies with a fenced block that the front-end turns into a real file:

````
```nexus-doc
{"type":"pptx","title":"…","theme":"ocean","slides":[{"layout":"title","title":"…"}, …]}
```
````

````
```nexus-image
{"prompt":"a red fox in the snow, cinematic","width":1344,"height":768,"count":2}
```
````

The schema is described in the system prompt (`assets/js/app.js → systemPrompt()`), the builders are in `assets/js/creators.js`.
Use the ✨ button next to the message box to force a format (Image / Presentation / Word / PDF / Excel).

## Project structure

```
index.html              UI markup
assets/css/app.css      styles
assets/js/i18n.js       UI translations + device-language detection
assets/js/creators.js   PPTX / DOCX / PDF / XLSX builders, image helpers
assets/js/app.js        chat, streaming, files, search, auth, settings
api/chat.js             Groq chat proxy (streaming, model fallback)
api/models.js           live list of available Groq models
api/vision.js           image understanding (Groq multimodal)
api/search.js           web search aggregator
api/image.js            free image generation proxy (Pollinations)
vercel.json             function limits & cache headers
```

## Deploy

1. Import the repository in [Vercel](https://vercel.com/new).
2. Add the environment variable **`GROQ_API_KEY`** (free at [console.groq.com](https://console.groq.com/keys)).
3. Optional:
   - `GROQ_VISION_MODEL` — override the vision model.
   - `POLLINATIONS_TOKEN` — lifts the anonymous image rate limit.
4. Deploy. For Google sign-in, put your own OAuth Client ID in `assets/js/app.js` (`GOOGLE_CLIENT_ID`) and add your domain to its authorised JavaScript origins.

Local development: `npx vercel dev`.

---

# Nexus AI (Türkçe)

Vercel üzerinde ücretsiz Groq anahtarıyla çalışan, hızlı ve çok dilli yapay zekâ asistanı.

- **Otomatik dil:** Arayüz tarayıcı/cihaz diline göre açılır; asistan yazdığın dilde (anlaşılamazsa cihaz dilinde) cevap verir. Dil seçimi yok.
- **Belge oluşturma:** Tasarımlı PowerPoint sunumları (grafik, tablo, zaman çizelgesi, görsel), Word raporları, PDF ve biçimli Excel tabloları — hepsi tarayıcıda üretilir.
- **Görsel üretimi:** Ücretsiz ve API anahtarsız; varyasyon, yeniden üretme ve indirme.
- **Diğer:** Web arama, dosya analizi (PDF/Word/PowerPoint/Excel/görsel), sesli giriş/okuma, yanıtı durdurma, cevapları Word/PDF/Excel olarak dışa aktarma, sohbet geçmişi, açık/koyu tema.

Kurulum: Vercel'de projeyi içe aktar, `GROQ_API_KEY` ortam değişkenini ekle ve yayınla.
