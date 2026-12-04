const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const routes = require('./routes');
const { HttpError, send } = require('./util');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, '..', 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/manifest.json': ['manifest.json', 'application/manifest+json'],
  '/icon.svg': ['icon.svg', 'image/svg+xml']
};

// block cross-site requests that change data
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

const server = http.createServer(async (req, res) => {
  try {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'");
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && Object.hasOwn(STATIC, url.pathname)) {
      const [file, type] = STATIC[url.pathname];
      const data = await fs.promises.readFile(path.join(PUBLIC, file));
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      return res.end(data);
    }

    if (req.method !== 'GET' && !sameOrigin(req)) throw new HttpError(403, 'অনুমতি নেই');

    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.pattern.exec(url.pathname);
      if (m) return await r.handler(req, res, m, url);
    }
    throw new HttpError(404, 'পাওয়া যায়নি');
  } catch (e) {
    if (!e.status) console.error(e);
    if (res.headersSent) return res.end();
    send(res, e.status || 500, { error: e.status ? e.message : 'সার্ভারে সমস্যা হয়েছে' });
  }
});

server.requestTimeout = 10 * 60 * 1000; // slow mobile uploads
server.listen(PORT, () => console.log(`ClipBD running: http://localhost:${PORT}`));
