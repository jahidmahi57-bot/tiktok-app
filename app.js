'use strict';
const view = document.getElementById('view');
const sheet = document.getElementById('sheet');
const badge = document.getElementById('badge');
let me = null;
let live = null;      // SSE connection
let observer = null;  // feed autoplay
let chatWith = null;
let reloadChat = null;
let muted = true;
let renderId = 0;

// safe DOM builder: user text is never parsed as HTML
function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) node.append(kid);
  return node;
}

let toastTimer;
function toast(message) {
  const t = document.getElementById('toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3000);
}

async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'সমস্যা হয়েছে');
  return data;
}

// run an action and show any error
const safe = (fn) => async (...args) => {
  try { await fn(...args); } catch (e) { toast(e.message); }
};

function needLogin() {
  if (me) return false;
  sheet.hidden = true;
  location.hash = '#/login';
  return true;
}

function setBadge(n) {
  badge.textContent = n;
  badge.hidden = !n;
}

async function loadMe() {
  const data = await api('/api/me');
  me = data.user;
  setBadge(data.unread);
}

function connectLive() {
  if (live) live.close();
  live = new EventSource('/api/events');
  const on = (name, fn) => live.addEventListener(name, (e) => fn(JSON.parse(e.data)));
  const setCount = (id, cls, n) => {
    const node = document.querySelector(`[data-video="${id}"] .${cls}`);
    if (node) node.textContent = n;
  };
  on('likes', (d) => setCount(d.id, 'like-count', d.likes));
  on('comment', (d) => {
    setCount(d.id, 'comment-count', d.count);
    if (!sheet.hidden && sheet.dataset.video === String(d.id)) loadComments(d.id).catch(() => {});
  });
  on('video', (d) => { if (!me || d.userId !== me.id) toast(`@${d.username} নতুন ভিডিও দিয়েছেন`); });
  on('removed', (d) => document.querySelector(`[data-video="${d.id}"]`)?.remove());
  on('notification', (d) => {
    setBadge(Number(badge.textContent || 0) + 1);
    toast(`@${d.from} ${label(d.type)}`);
  });
  on('message', (d) => {
    if (chatWith === d.from && reloadChat) reloadChat().catch(() => {});
    else toast(`@${d.from} মেসেজ পাঠিয়েছেন`);
  });
}

const label = (type) => ({ like: 'আপনার ভিডিওতে লাইক দিয়েছেন', comment: 'কমেন্ট করেছেন', follow: 'আপনাকে ফলো করছেন' }[type] || '');

// ---------- feed ----------
function slide(v) {
  let counted = false;
  const video = el('video', {
    src: `/media/${v.id}`, loop: true, playsInline: true, muted: true, preload: 'metadata',
    onclick: () => { video.paused ? video.play().catch(() => {}) : video.pause(); },
    ontimeupdate: () => {
      if (!counted && video.currentTime > 2) {
        counted = true;
        api(`/api/videos/${v.id}/view`, 'POST').catch(() => {});
      }
    }
  });

  const likeBtn = el('button', { className: v.liked ? 'on' : '' }, 'লাইক ', el('span', { className: 'like-count' }, v.likes));
  likeBtn.onclick = safe(async () => {
    if (needLogin()) return;
    const d = await api(`/api/videos/${v.id}/like`, 'POST');
    likeBtn.classList.toggle('on', d.liked);
    likeBtn.querySelector('span').textContent = d.likes;
  });

  const followBtn = el('button', {}, v.following ? 'আনফলো' : 'ফলো');
  followBtn.onclick = safe(async () => {
    if (needLogin()) return;
    const d = await api(`/api/users/${v.username}/follow`, 'POST');
    followBtn.textContent = d.following ? 'আনফলো' : 'ফলো';
  });

  const own = me && me.id === v.userId;
  const side = el('div', { className: 'side' },
    !own && followBtn,
    likeBtn,
    el('button', { onclick: safe(() => openComments(v.id)) }, 'কমেন্ট ', el('span', { className: 'comment-count' }, v.comments)),
    el('button', { onclick: safe(() => share(v.id)) }, 'শেয়ার'),
    el('button', { onclick: () => { muted = !muted; document.querySelectorAll('.slide video').forEach((x) => { x.muted = muted; }); } }, 'সাউন্ড'),
    !own && el('button', { onclick: safe(async () => {
      if (needLogin()) return;
      const reason = prompt('রিপোর্টের কারণ লিখুন');
      if (reason === null) return;
      await api(`/api/videos/${v.id}/report`, 'POST', { reason });
      toast('রিপোর্ট জমা হয়েছে');
    }) }, 'রিপোর্ট'),
    (own || me?.admin) && el('button', { onclick: safe(async () => {
      if (!confirm('ভিডিওটি মুছে ফেলবেন?')) return;
      await api(`/api/videos/${v.id}`, 'DELETE');
      location.hash = '#/me';
    }) }, 'মুছুন'));

  const node = el('section', { className: 'slide' },
    video,
    el('div', { className: 'info' },
      el('a', { href: `#/u/${v.username}` }, el('b', {}, '@' + v.username)),
      el('p', {}, v.caption),
      el('p', { className: 'muted' }, `${v.views} ভিউ`)),
    side);
  node.dataset.video = v.id;
  return node;
}

async function share(id) {
  const url = `${location.origin}/#/v/${id}`;
  if (navigator.share) await navigator.share({ url }).catch(() => {});
  else if (navigator.clipboard) { await navigator.clipboard.writeText(url); toast('লিংক কপি হয়েছে'); }
  else prompt('লিংক কপি করুন', url);
}

function watch(feed) {
  observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const video = e.target.querySelector('video');
      if (e.isIntersecting) { video.muted = muted; video.play().catch(() => {}); }
      else video.pause();
    }
  }, { root: feed, threshold: 0.7 });
}

async function feedPage(type, mine) {
  const data = await api(`/api/feed?type=${type}`);
  if (mine !== renderId) return;
  const tabs = el('div', { className: 'tabs' },
    el('a', { href: '#/', className: type === 'all' ? 'on' : '' }, 'আপনার জন্য'),
    el('a', { href: '#/following', className: type === 'following' ? 'on' : '' }, 'ফলো করা'));
  if (!data.videos.length) {
    view.replaceChildren(tabs, el('div', { className: 'empty' },
      el('p', {}, 'এখনো কোনো ভিডিও নেই'),
      el('a', { href: '#/upload' }, el('button', { className: 'primary' }, 'প্রথম ভিডিও দিন'))));
    return;
  }
  const feed = el('div', { className: 'feed' });
  watch(feed);
  let last = 0, loading = false, done = false;
  const add = (list) => {
    for (const v of list) {
      const node = slide(v);
      feed.append(node);
      observer.observe(node);
      last = v.id;
    }
  };
  add(data.videos);
  feed.addEventListener('scroll', safe(async () => {
    if (loading || done || feed.scrollTop + feed.clientHeight * 3 < feed.scrollHeight) return;
    loading = true;
    try {
      const more = await api(`/api/feed?type=${type}&before=${last}`);
      done = !more.videos.length;
      add(more.videos);
    } finally { loading = false; }
  }));
  view.replaceChildren(tabs, feed);
}

async function singlePage(id, mine) {
  const { video } = await api(`/api/videos/${id}`);
  if (mine !== renderId) return;
  const feed = el('div', { className: 'feed' });
  watch(feed);
  const node = slide(video);
  feed.append(node);
  view.replaceChildren(feed);
  observer.observe(node);
}

// ---------- comments ----------
async function loadComments(id) {
  const { comments } = await api(`/api/videos/${id}/comments`);
  const list = sheet.querySelector('.chatlog');
  if (!list || sheet.dataset.video !== String(id)) return;
  list.replaceChildren(...(comments.length
    ? comments.map((c) => el('div', { className: 'card' },
        el('a', { href: `#/u/${c.username}` }, el('b', {}, '@' + c.username)), el('p', {}, c.body)))
    : [el('p', { className: 'muted' }, 'এখনো কোনো কমেন্ট নেই')]));
}

async function openComments(id) {
  sheet.dataset.video = id;
  const input = el('input', { placeholder: 'কমেন্ট লিখুন', maxLength: 500, required: true });
  const form = el('form', { className: 'row', onsubmit: safe(async (e) => {
    e.preventDefault();
    if (needLogin()) return;
    await api(`/api/videos/${id}/comments`, 'POST', { body: input.value });
    input.value = '';
    await loadComments(id);
  }) }, input, el('button', { className: 'primary' }, 'পাঠান'));
  sheet.replaceChildren(
    el('button', { onclick: () => { sheet.hidden = true; } }, 'বন্ধ করুন'),
    el('div', { className: 'chatlog' }), form);
  sheet.hidden = false;
  await loadComments(id);
}

// ---------- pages ----------
function loginPage() {
  const user = el('input', { placeholder: 'ইউজারনেম (ইংরেজিতে)', autocomplete: 'username', required: true });
  const pass = el('input', { placeholder: 'পাসওয়ার্ড (কমপক্ষে ৮ অক্ষর)', type: 'password', autocomplete: 'current-password', required: true });
  const go = safe(async (path) => {
    await api(path, 'POST', { username: user.value, password: pass.value });
    await loadMe();
    connectLive();
    location.hash = '#/';
  });
  view.replaceChildren(el('form', { className: 'page', onsubmit: (e) => { e.preventDefault(); go('/api/login'); } },
    el('h2', {}, 'ClipBD'), user, pass,
    el('button', { className: 'primary' }, 'লগইন'),
    el('button', { type: 'button', onclick: () => go('/api/register') }, 'নতুন অ্যাকাউন্ট খুলুন')));
}

function uploadPage() {
  if (needLogin()) return;
  const file = el('input', { type: 'file', accept: 'video/mp4,video/webm', required: true });
  const caption = el('textarea', { placeholder: 'ক্যাপশন লিখুন', maxLength: 300, rows: 3 });
  const bar = el('progress', { max: 100, value: 0, hidden: true });
  const button = el('button', { className: 'primary' }, 'আপলোড করুন');
  const form = el('form', { className: 'page', onsubmit: (e) => {
    e.preventDefault();
    const xhr = new XMLHttpRequest(); // gives upload progress
    xhr.open('POST', '/api/videos?caption=' + encodeURIComponent(caption.value));
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (p) => { bar.value = (p.loaded / p.total) * 100; };
    const fail = (m) => { toast(m); button.disabled = false; bar.hidden = true; };
    xhr.onerror = () => fail('আপলোড হয়নি, ইন্টারনেট দেখুন');
    xhr.onload = () => {
      if (xhr.status === 201) { toast('আপলোড হয়েছে'); location.hash = '#/'; return; }
      let message = 'আপলোড হয়নি';
      try { message = JSON.parse(xhr.responseText).error; } catch {}
      fail(message);
    };
    button.disabled = true;
    bar.hidden = false;
    xhr.send(file.files[0]);
  } }, el('h2', {}, 'নতুন ভিডিও'), el('p', { className: 'muted' }, 'MP4 বা WebM, সর্বোচ্চ ৫০ MB'), file, caption, bar, button);
  view.replaceChildren(form);
}

function searchPage() {
  const results = el('div', { className: 'page' });
  let timer;
  const input = el('input', { placeholder: 'ইউজারনেম লিখে খুঁজুন', oninput: () => {
    clearTimeout(timer);
    timer = setTimeout(safe(async () => {
      const { users } = await api('/api/users?q=' + encodeURIComponent(input.value));
      results.replaceChildren(...users.map((u) => el('a', { className: 'card', href: `#/u/${u.username}` },
        el('b', {}, '@' + u.username), el('p', { className: 'muted' }, u.bio))));
    }), 300);
  } });
  view.replaceChildren(el('div', { className: 'page' }, input, results));
}

async function profilePage(name, mine) {
  const d = await api(`/api/users/${name}`);
  if (mine !== renderId) return;
  const own = me && me.username === d.user.username;
  const actions = own
    ? el('div', { className: 'row' },
        el('button', { onclick: safe(async () => {
          const bio = prompt('আপনার বায়ো', d.user.bio);
          if (bio === null) return;
          await api('/api/profile', 'POST', { bio });
          await render();
        }) }, 'বায়ো বদলান'),
        me.admin && el('a', { href: '#/reports' }, el('button', {}, 'রিপোর্ট দেখুন')),
        el('button', { onclick: safe(async () => {
          await api('/api/logout', 'POST');
          me = null;
          setBadge(0);
          connectLive();
          location.hash = '#/login';
        }) }, 'লগআউট'))
    : el('div', { className: 'row' },
        el('button', { className: 'primary', onclick: safe(async () => {
          if (needLogin()) return;
          await api(`/api/users/${d.user.username}/follow`, 'POST');
          await render();
        }) }, d.isFollowing ? 'আনফলো' : 'ফলো'),
        el('a', { href: `#/chat/${d.user.username}` }, el('button', {}, 'মেসেজ')));
  view.replaceChildren(el('div', { className: 'page' },
    el('h2', {}, '@' + d.user.username),
    el('p', {}, d.user.bio),
    el('p', { className: 'muted' }, `${d.followers} ফলোয়ার · ${d.following} ফলোইং · ${d.videos.length} ভিডিও`),
    actions,
    el('div', { className: 'grid' }, d.videos.map((v) =>
      el('a', { href: `#/v/${v.id}` }, el('video', { src: `/media/${v.id}#t=0.1`, preload: 'metadata', muted: true, playsInline: true }))))));
}

async function inboxPage(mine) {
  if (needLogin()) return;
  const [n, c] = await Promise.all([api('/api/notifications'), api('/api/chats')]);
  if (mine !== renderId) return;
  setBadge(0);
  view.replaceChildren(el('div', { className: 'page' },
    el('h3', {}, 'মেসেজ'),
    c.chats.length ? c.chats.map((x) => el('a', { className: 'card', href: `#/chat/${x.username}` },
      el('b', {}, '@' + x.username), el('p', { className: 'muted' }, x.body))) : el('p', { className: 'muted' }, 'কোনো মেসেজ নেই'),
    el('h3', {}, 'নোটিফিকেশন'),
    n.items.length ? n.items.map((x) => el('a', { className: 'card', href: x.videoId ? `#/v/${x.videoId}` : `#/u/${x.username}` },
      `@${x.username} ${label(x.type)}`)) : el('p', { className: 'muted' }, 'কোনো নোটিফিকেশন নেই')));
}

async function chatPage(name, mine) {
  if (needLogin()) return;
  const log = el('div', { className: 'chatlog' });
  const load = async () => {
    const { messages } = await api(`/api/chats/${name}`);
    log.replaceChildren(...messages.map((m) =>
      el('div', { className: m.fromId === me.id ? 'bubble mine' : 'bubble' }, m.body)));
    log.scrollTop = log.scrollHeight;
  };
  await load();
  if (mine !== renderId) return;
  chatWith = name.toLowerCase();
  reloadChat = load;
  const input = el('input', { placeholder: 'মেসেজ লিখুন', maxLength: 1000, required: true });
  view.replaceChildren(el('div', { className: 'page', style: 'height:100%' },
    el('h3', {}, '@' + name), log,
    el('form', { className: 'row', onsubmit: safe(async (e) => {
      e.preventDefault();
      await api(`/api/chats/${name}`, 'POST', { body: input.value });
      input.value = '';
      await load();
    }) }, input, el('button', { className: 'primary' }, 'পাঠান'))));
  log.scrollTop = log.scrollHeight;
}

async function reportsPage(mine) {
  const { reports } = await api('/api/reports');
  if (mine !== renderId) return;
  view.replaceChildren(el('div', { className: 'page' }, el('h3', {}, 'রিপোর্ট'),
    reports.map((r) => el('a', { className: 'card', href: `#/v/${r.videoId}` }, `ভিডিও ${r.videoId} · @${r.username}: ${r.reason}`))));
}

// ---------- router ----------
async function render() {
  const mine = ++renderId;
  const [page = '', arg] = location.hash.replace(/^#\//, '').split('/');
  if (observer) { observer.disconnect(); observer = null; }
  view.querySelectorAll('video').forEach((v) => v.pause());
  sheet.hidden = true;
  chatWith = null;
  reloadChat = null;
  try {
    if (page === 'login') loginPage();
    else if (page === 'following') { if (!needLogin()) await feedPage('following', mine); }
    else if (page === 'upload') uploadPage();
    else if (page === 'search') searchPage();
    else if (page === 'inbox') await inboxPage(mine);
    else if (page === 'me') { if (!needLogin()) await profilePage(me.username, mine); }
    else if (page === 'u' && arg) await profilePage(arg, mine);
    else if (page === 'v' && arg) await singlePage(arg, mine);
    else if (page === 'chat' && arg) await chatPage(arg, mine);
    else if (page === 'reports') await reportsPage(mine);
    else await feedPage('all', mine);
  } catch (e) {
    if (mine === renderId) view.replaceChildren(el('div', { className: 'empty' }, e.message));
  }
}

window.addEventListener('hashchange', render);
(async () => {
  await loadMe().catch(() => {});
  connectLive();
  await render();
})();
