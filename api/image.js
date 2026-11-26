// /api/image — retired. The free third-party image service had strict rate limits,
// so Nexus now draws images itself with Python in the browser (no external service).
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.status(410).json({ error: { message: 'Image generation endpoint was removed.' } });
}
