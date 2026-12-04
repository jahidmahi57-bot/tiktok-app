const db = require('./db');
const auth = require('./auth');
const rt = require('./realtime');
const videos = require('./videos');
const { HttpError, send, readJson, text, clientIp, rateLimit } = require('./util');

const routes = [];
const route = (method, pattern, handler) => routes.push({ method, pattern, handler });

const VIDEO_SELECT = `
SELECT v.id, v.caption, v.views, v.created, u.id AS userId, u.username,
  (SELECT COUNT(*) FROM likes l WHERE l.video_id = v.id) AS likes,
  (SELECT COUNT(*) FROM comments c WHERE c.video_id = v.id) AS comments,
  EXISTS(SELECT 1 FROM likes l WHERE l.video_id = v.id AND l.user_id = ?) AS liked,
  EXISTS(SELECT 1 FROM follows f WHERE f.followed_id = v.user_id AND f.follower_id = ?) AS following
FROM videos v JOIN users u ON u.id = v.user_id`;

const findVideo = (id) => {
  const v = db.get('SELECT * FROM videos WHERE id = ?', id);
  if (!v) throw new HttpError(404, 'ভিডিও নেই');
  return v;
};
const findUser = (name) => {
  const u = db.get('SELECT id, username, bio FROM users WHERE username = ?', name.toLowerCase());
  if (!u) throw new HttpError(404, 'ব্যবহারকারী নেই');
  return u;
};

function notify(userId, actor, type, videoId = null) {
  if (userId === actor.id) return;
  db.run('INSERT INTO notifications (user_id, actor_id, type, video_id, created) VALUES (?, ?, ?, ?, ?)',
    userId, actor.id, type, videoId, Date.now());
  rt.toUser(userId, 'notification', { type, from: actor.username });
}

// ---------- account ----------
route('POST', /^\/api\/register$/, async (req, res) => {
  rateLimit('reg:' + clientIp(req), 10, 3600000);
  const body = await readJson(req);
  const username = text(body.username, 30).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  if (!/^[a-z0-9_.]{3,20}$/.test(username)) throw new HttpError(400, 'ইউজারনেম ৩-২০ অক্ষর (a-z, 0-9, _ .)');
  if (password.length < 8 || password.length > 100) throw new HttpError(400, 'পাসওয়ার্ড কমপক্ষে ৮ অক্ষর');
  const hash = await auth.hashPassword(password);
  let id;
  try {
    id = Number(db.run('INSERT INTO users (username, pass, created) VALUES (?, ?, ?)', username, hash, Date.now()).lastInsertRowid);
  } catch {
    throw new HttpError(409, 'এই ইউজারনেম আগে থেকেই আছে');
  }
  send(res, 201, { ok: true }, { 'Set-Cookie': auth.startSession(req, id) });
});

route('POST', /^\/api\/login$/, async (req, res) => {
  rateLimit('login:' + clientIp(req), 20, 900000);
  const body = await readJson(req);
  const u = db.get('SELECT * FROM users WHERE username = ?', text(body.username, 30).toLowerCase());
  const ok = u && typeof body.password === 'string' && await auth.checkPassword(body.password.slice(0, 100), u.pass);
  if (!ok) throw new HttpError(401, 'ইউজারনেম বা পাসওয়ার্ড ভুল');
  send(res, 200, { ok: true }, { 'Set-Cookie': auth.startSession(req, u.id) });
});

route('POST', /^\/api\/logout$/, (req, res) => {
  send(res, 200, { ok: true }, { 'Set-Cookie': auth.endSession(req) });
});

route('GET', /^\/api\/me$/, (req, res) => {
  const user = auth.currentUser(req);
  const unread = user ? db.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND seen = 0', user.id).n : 0;
  send(res, 200, { user, unread });
});

route('POST', /^\/api\/profile$/, async (req, res) => {
  const me = auth.requireUser(req);
  const body = await readJson(req);
  db.run('UPDATE users SET bio = ? WHERE id = ?', text(body.bio, 160), me.id);
  send(res, 200, { ok: true });
});

route('GET', /^\/api\/events$/, (req, res) => {
  const u = auth.currentUser(req);
  rt.connect(req, res, u ? u.id : 0);
});

// ---------- videos ----------
route('GET', /^\/api\/feed$/, (req, res, _m, url) => {
  const me = auth.currentUser(req);
  const uid = me ? me.id : 0;
  const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
  let where = 'WHERE v.id < ?';
  const params = [uid, uid, before];
  if (url.searchParams.get('type') === 'following') {
    auth.requireUser(req);
    where += ' AND v.user_id IN (SELECT followed_id FROM follows WHERE follower_id = ?)';
    params.push(uid);
  }
  send(res, 200, { videos: db.all(`${VIDEO_SELECT} ${where} ORDER BY v.id DESC LIMIT 8`, ...params) });
});

route('GET', /^\/api\/videos\/(\d+)$/, (req, res, m) => {
  const uid = auth.currentUser(req)?.id || 0;
  const v = db.get(`${VIDEO_SELECT} WHERE v.id = ?`, uid, uid, Number(m[1]));
  if (!v) throw new HttpError(404, 'ভিডিও নেই');
  send(res, 200, { video: v });
});

route('POST', /^\/api\/videos$/, async (req, res, _m, url) => {
  const me = auth.requireUser(req);
  rateLimit('upload:' + me.id, 20, 3600000);
  const caption = text(url.searchParams.get('caption'), 300);
  const { file, mime } = await videos.saveUpload(req);
  const id = Number(db.run('INSERT INTO videos (user_id, file, mime, caption, created) VALUES (?, ?, ?, ?, ?)',
    me.id, file, mime, caption, Date.now()).lastInsertRowid);
  rt.broadcast('video', { id, userId: me.id, username: me.username });
  send(res, 201, { id });
});

route('GET', /^\/media\/(\d+)$/, (req, res, m) => videos.streamVideo(req, res, Number(m[1])));

route('DELETE', /^\/api\/videos\/(\d+)$/, async (req, res, m) => {
  const me = auth.requireUser(req);
  const v = findVideo(Number(m[1]));
  if (v.user_id !== me.id && !me.admin) throw new HttpError(403, 'অনুমতি নেই');
  db.run('DELETE FROM videos WHERE id = ?', v.id);
  await videos.removeFile(v.file);
  rt.broadcast('removed', { id: v.id });
  send(res, 200, { ok: true });
});

route('POST', /^\/api\/videos\/(\d+)\/view$/, (req, res, m) => {
  const id = Number(m[1]);
  rateLimit(`view:${clientIp(req)}:${id}`, 1, 600000);
  db.run('UPDATE videos SET views = views + 1 WHERE id = ?', id);
  send(res, 200, { ok: true });
});

route('POST', /^\/api\/videos\/(\d+)\/like$/, (req, res, m) => {
  const me = auth.requireUser(req);
  rateLimit('like:' + me.id, 120, 60000);
  const v = findVideo(Number(m[1]));
  const removed = db.run('DELETE FROM likes WHERE user_id = ? AND video_id = ?', me.id, v.id).changes;
  if (!removed) {
    db.run('INSERT INTO likes (user_id, video_id) VALUES (?, ?)', me.id, v.id);
    notify(v.user_id, me, 'like', v.id);
  }
  const likes = db.get('SELECT COUNT(*) AS n FROM likes WHERE video_id = ?', v.id).n;
  rt.broadcast('likes', { id: v.id, likes });
  send(res, 200, { liked: !removed, likes });
});

route('GET', /^\/api\/videos\/(\d+)\/comments$/, (req, res, m) => {
  send(res, 200, { comments: db.all(
    `SELECT c.id, c.body, c.created, u.username FROM comments c JOIN users u ON u.id = c.user_id
     WHERE c.video_id = ? ORDER BY c.id DESC LIMIT 100`, Number(m[1])) });
});

route('POST', /^\/api\/videos\/(\d+)\/comments$/, async (req, res, m) => {
  const me = auth.requireUser(req);
  rateLimit('comment:' + me.id, 20, 60000);
  const body = text((await readJson(req)).body, 500);
  if (!body) throw new HttpError(400, 'কমেন্ট খালি');
  const v = findVideo(Number(m[1]));
  db.run('INSERT INTO comments (video_id, user_id, body, created) VALUES (?, ?, ?, ?)', v.id, me.id, body, Date.now());
  notify(v.user_id, me, 'comment', v.id);
  const count = db.get('SELECT COUNT(*) AS n FROM comments WHERE video_id = ?', v.id).n;
  rt.broadcast('comment', { id: v.id, count });
  send(res, 201, { ok: true });
});

route('POST', /^\/api\/videos\/(\d+)\/report$/, async (req, res, m) => {
  const me = auth.requireUser(req);
  const reason = text((await readJson(req)).reason, 300) || 'কারণ দেওয়া হয়নি';
  const v = findVideo(Number(m[1]));
  db.run('INSERT OR REPLACE INTO reports (user_id, video_id, reason, created) VALUES (?, ?, ?, ?)', me.id, v.id, reason, Date.now());
  send(res, 201, { ok: true });
});

route('GET', /^\/api\/reports$/, (req, res) => {
  const me = auth.requireUser(req);
  if (!me.admin) throw new HttpError(403, 'অনুমতি নেই');
  send(res, 200, { reports: db.all(
    `SELECT r.video_id AS videoId, r.reason, u.username FROM reports r JOIN users u ON u.id = r.user_id
     ORDER BY r.created DESC LIMIT 200`) });
});

// ---------- users ----------
route('GET', /^\/api\/users$/, (req, res, _m, url) => {
  const q = text(url.searchParams.get('q'), 20).toLowerCase().replace(/[^a-z0-9_.]/g, '');
  send(res, 200, { users: q ? db.all('SELECT username, bio FROM users WHERE instr(username, ?) > 0 LIMIT 30', q) : [] });
});

route('GET', /^\/api\/users\/([a-zA-Z0-9_.]+)$/, (req, res, m) => {
  const uid = auth.currentUser(req)?.id || 0;
  const u = findUser(m[1]);
  const count = (sql) => db.get(sql, u.id).n;
  send(res, 200, {
    user: u,
    followers: count('SELECT COUNT(*) AS n FROM follows WHERE followed_id = ?'),
    following: count('SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?'),
    isFollowing: !!db.get('SELECT 1 FROM follows WHERE follower_id = ? AND followed_id = ?', uid, u.id),
    videos: db.all(`${VIDEO_SELECT} WHERE v.user_id = ? ORDER BY v.id DESC LIMIT 100`, uid, uid, u.id)
  });
});

route('POST', /^\/api\/users\/([a-zA-Z0-9_.]+)\/follow$/, (req, res, m) => {
  const me = auth.requireUser(req);
  rateLimit('follow:' + me.id, 60, 60000);
  const u = findUser(m[1]);
  if (u.id === me.id) throw new HttpError(400, 'নিজেকে ফলো করা যায় না');
  const removed = db.run('DELETE FROM follows WHERE follower_id = ? AND followed_id = ?', me.id, u.id).changes;
  if (!removed) {
    db.run('INSERT INTO follows (follower_id, followed_id) VALUES (?, ?)', me.id, u.id);
    notify(u.id, me, 'follow');
  }
  send(res, 200, { following: !removed });
});

// ---------- notifications and messages ----------
route('GET', /^\/api\/notifications$/, (req, res) => {
  const me = auth.requireUser(req);
  const items = db.all(
    `SELECT n.type, n.video_id AS videoId, n.created, u.username FROM notifications n
     JOIN users u ON u.id = n.actor_id WHERE n.user_id = ? ORDER BY n.id DESC LIMIT 50`, me.id);
  db.run('UPDATE notifications SET seen = 1 WHERE user_id = ?', me.id);
  send(res, 200, { items });
});

route('GET', /^\/api\/chats$/, (req, res) => {
  const me = auth.requireUser(req);
  send(res, 200, { chats: db.all(
    `SELECT u.username, m.body, m.created FROM messages m
     JOIN users u ON u.id = CASE WHEN m.from_id = ? THEN m.to_id ELSE m.from_id END
     WHERE m.id IN (SELECT MAX(id) FROM messages WHERE from_id = ? OR to_id = ?
       GROUP BY CASE WHEN from_id = ? THEN to_id ELSE from_id END)
     ORDER BY m.id DESC`, me.id, me.id, me.id, me.id) });
});

route('GET', /^\/api\/chats\/([a-zA-Z0-9_.]+)$/, (req, res, m) => {
  const me = auth.requireUser(req);
  const u = findUser(m[1]);
  const rows = db.all(
    `SELECT id, from_id AS fromId, body, created FROM messages
     WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?) ORDER BY id DESC LIMIT 100`,
    me.id, u.id, u.id, me.id);
  send(res, 200, { messages: rows.reverse() });
});

route('POST', /^\/api\/chats\/([a-zA-Z0-9_.]+)$/, async (req, res, m) => {
  const me = auth.requireUser(req);
  rateLimit('msg:' + me.id, 40, 60000);
  const body = text((await readJson(req)).body, 1000);
  const u = findUser(m[1]);
  if (!body || u.id === me.id) throw new HttpError(400, 'মেসেজ পাঠানো যায়নি');
  db.run('INSERT INTO messages (from_id, to_id, body, created) VALUES (?, ?, ?, ?)', me.id, u.id, body, Date.now());
  rt.toUser(u.id, 'message', { from: me.username });
  send(res, 201, { ok: true });
});

module.exports = routes;
