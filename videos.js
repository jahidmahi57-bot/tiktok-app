const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const db = require('./db');
const { HttpError } = require('./util');

const MAX_BYTES = (Number(process.env.MAX_UPLOAD_MB) || 50) * 1024 * 1024;

// check real file content, not just the name
function detect(head) {
  if (head.length >= 12 && head.toString('ascii', 4, 8) === 'ftyp') return { ext: 'mp4', mime: 'video/mp4' };
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return { ext: 'webm', mime: 'video/webm' };
  return null;
}

async function saveUpload(req) {
  if (Number(req.headers['content-length']) > MAX_BYTES) throw new HttpError(413, 'ভিডিও খুব বড়');
  const name = crypto.randomBytes(16).toString('hex');
  const tmp = path.join(db.VIDEO_DIR, name + '.part');
  let size = 0;
  const limiter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      cb(size > MAX_BYTES ? new HttpError(413, 'ভিডিও খুব বড়') : null, chunk);
    }
  });
  try {
    await pipeline(req, limiter, fs.createWriteStream(tmp));
    const head = Buffer.alloc(12);
    const fd = await fs.promises.open(tmp, 'r');
    const { bytesRead } = await fd.read(head, 0, 12, 0);
    await fd.close();
    const type = detect(head.subarray(0, bytesRead));
    if (!type) throw new HttpError(415, 'শুধু MP4 অথবা WebM ভিডিও দিন');
    const file = `${name}.${type.ext}`;
    await fs.promises.rename(tmp, path.join(db.VIDEO_DIR, file));
    return { file, mime: type.mime };
  } catch (e) {
    await fs.promises.rm(tmp, { force: true });
    throw e;
  }
}

// supports Range requests so seeking and iPhone playback work
async function streamVideo(req, res, id) {
  const v = db.get('SELECT file, mime FROM videos WHERE id = ?', id);
  if (!v) throw new HttpError(404, 'ভিডিও নেই');
  const full = path.join(db.VIDEO_DIR, v.file);
  const { size } = await fs.promises.stat(full);
  let start = 0, end = size - 1, status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    if (m[1]) {
      start = Number(m[1]);
      if (m[2]) end = Math.min(Number(m[2]), size - 1);
    } else {
      start = Math.max(size - Number(m[2]), 0);
    }
    if (start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    status = 206;
  }
  const headers = { 'Content-Type': v.mime, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' };
  if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(status, headers);
  await pipeline(fs.createReadStream(full, { start, end }), res).catch(() => {});
}

function removeFile(file) {
  return fs.promises.rm(path.join(db.VIDEO_DIR, file), { force: true });
}

module.exports = { saveUpload, streamVideo, removeFile };
