class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
}

async function readJson(req, limit = 20000) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'অনুরোধটি খুব বড়');
    chunks.push(c);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (v && typeof v === 'object') return v;
  } catch {}
  throw new HttpError(400, 'ভুল ডেটা');
}

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function clientIp(req) {
  if (process.env.TRUST_PROXY === '1') {
    const f = req.headers['x-forwarded-for'];
    if (f) return f.split(',').pop().trim();
  }
  return req.socket.remoteAddress;
}

const hits = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  let h = hits.get(key);
  if (!h || h.reset < now) hits.set(key, (h = { n: 0, reset: now + windowMs }));
  if (++h.n > max) throw new HttpError(429, 'অনেকবার চেষ্টা হয়েছে, একটু পরে আবার করুন');
}
setInterval(() => {
  const now = Date.now();
  for (const [k, h] of hits) if (h.reset < now) hits.delete(k);
}, 60000).unref();

module.exports = { HttpError, send, readJson, text, clientIp, rateLimit };
