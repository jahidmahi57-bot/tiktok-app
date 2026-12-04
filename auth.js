const crypto = require('node:crypto');
const { promisify } = require('node:util');
const db = require('./db');
const { HttpError } = require('./util');

const scrypt = promisify(crypto.scrypt);
const MONTH = 30 * 24 * 3600 * 1000;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = await scrypt(password, salt, 64);
  return salt + ':' + key.toString('hex');
}

async function checkPassword(password, stored) {
  const [salt, hex] = stored.split(':');
  const key = await scrypt(password, salt, 64);
  return crypto.timingSafeEqual(key, Buffer.from(hex, 'hex'));
}

function readToken(req) {
  const m = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
}

function cookie(req, value, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `sid=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}

function startSession(req, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.run('DELETE FROM sessions WHERE expires < ?', Date.now());
  db.run('INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)', sha(token), userId, Date.now() + MONTH);
  return cookie(req, token, MONTH / 1000);
}

function endSession(req) {
  const t = readToken(req);
  if (t) db.run('DELETE FROM sessions WHERE token = ?', sha(t));
  return cookie(req, '', 0);
}

function isAdmin(user) {
  const a = (process.env.ADMIN_USERNAME || '').toLowerCase();
  return !!user && !!a && user.username === a;
}

function currentUser(req) {
  const t = readToken(req);
  if (!t) return null;
  const u = db.get(
    `SELECT u.id, u.username, u.bio FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires > ?`, sha(t), Date.now());
  return u ? { ...u, admin: isAdmin(u) } : null;
}

function requireUser(req) {
  const u = currentUser(req);
  if (!u) throw new HttpError(401, 'আগে লগইন করুন');
  return u;
}

module.exports = { hashPassword, checkPassword, startSession, endSession, currentUser, requireUser };
