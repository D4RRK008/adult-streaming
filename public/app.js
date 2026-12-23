const $ = s => document.querySelector(s);
const view = $('#view'), dialog = $('#dialog');
// Builds DOM nodes; strings are always inserted as text, so user content can't inject HTML.
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter(k => k != null && k !== false));
  return e;
}
async function api(path, body) {
  const r = await fetch('/api' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const d = await r.json().catch(() => ({ error: 'Something went wrong' }));
  if (!r.ok) throw new Error(d.error);
  return d;
}
let toastTimer;
function toast(msg) {
  $('#toast').textContent = msg; $('#toast').classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('on'), 3500);
}
const attempt = fn => async e => { e?.preventDefault?.(); try { await fn(e); } catch (x) { toast(x.message); } };

let me = {}, cleanup = () => {}, filter = 'all';
async function refresh() { me = await api('/me'); nav(); }
function go(path) { history.pushState(null, '', path); route(); }
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-link]');
  if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); go(a.getAttribute('href')); }
});
addEventListener('popstate', () => route());

function nav() {
  const u = me.user;
  $('#nav').replaceChildren(...(u ? [
    h('button', { onclick: buyDialog }, h('span', { className: 'gold', id: 'balance' }, String(u.tokens)), '\u00a0tokens'),
    u.admin && h('a', { className: 'btn', href: '/admin', 'data-link': true }, 'Moderation'),
    h('a', { className: 'btn primary', href: '/broadcast', 'data-link': true }, 'Broadcast'),
    h('button', { onclick: attempt(async () => { await api('/logout', {}); await refresh(); go('/'); }) }, 'Log out'),
  ] : [
    h('button', { onclick: () => authDialog('login') }, 'Log in'),
    h('button', { className: 'primary', onclick: () => authDialog('register') }, 'Join free'),
  ]).filter(Boolean));
}
function setBalance(n) { me.user.tokens = n; const b = $('#balance'); if (b) b.textContent = n; }

// ---------- dialogs ----------
function show(...kids) { dialog.replaceChildren(...kids); if (!dialog.open) dialog.showModal(); }
const cancel = () => h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel');
function ageGate() {
  return new Promise(done => {
    const block = e => e.preventDefault();
    dialog.addEventListener('cancel', block);
    show(h('h1', {}, 'Adults only'),
      h('p', {}, 'This site has live adult content. Enter only if you are at least 18, or the age of majority where you live.'),
      h('div', { className: 'row' },
        h('button', { className: 'primary', onclick: attempt(async () => {
          await api('/age', { adult: true }); dialog.removeEventListener('cancel', block); dialog.close(); done();
        }) }, 'I am 18 or older'),
        h('button', { onclick: () => location.replace('about:blank') }, 'Leave')));
  });
}
function authDialog(mode) {
  const reg = mode === 'register';
  show(h('form', { onsubmit: attempt(async e => {
    await api('/' + mode, Object.fromEntries(new FormData(e.target)));
    dialog.close(); await refresh(); route();
  }) },
    h('h1', {}, reg ? 'Create your account' : 'Log in'),
    h('label', {}, 'Username', h('input', { name: 'name', required: true, autocomplete: 'username' })),
    h('label', {}, reg ? 'Password (10+ characters)' : 'Password', h('input', { name: 'password', type: 'password', required: true, autocomplete: reg ? 'new-password' : 'current-password' })),
    reg && h('label', {}, 'Date of birth', h('input', { name: 'dob', type: 'date', required: true })),
    h('div', { className: 'row' }, h('button', { className: 'primary' }, reg ? 'Create account' : 'Log in'), cancel())));
}
function buyDialog() {
  show(h('h1', {}, 'Get tokens'),
    h('p', {}, me.demoPayments ? 'Demo mode: tokens are free and have no value.' : 'Token purchases are not available yet.'),
    h('div', { className: 'row' }, me.demoPayments && Object.entries(me.packs).map(([pack, n]) =>
      h('button', { onclick: attempt(async () => { setBalance((await api('/tokens/demo', { pack })).tokens); dialog.close(); toast(`${n} tokens added`); }) }, `${n} tokens`)), cancel()));
}
function reportDialog(room) {
  const reasons = { underage: 'Someone may be under 18', nonconsensual: 'Someone may not be consenting', violence: 'Violence or danger', impersonation: 'Impersonation or stolen video', spam: 'Spam or scam', other: 'Something else' };
  show(h('form', { onsubmit: attempt(async e => {
    await api('/report', { room, ...Object.fromEntries(new FormData(e.target)) }); dialog.close(); toast('Report sent to moderators');
  }) }, h('h1', {}, `Report ${room}`),
    h('label', {}, 'Reason', h('select', { name: 'reason' }, Object.entries(reasons).map(([v, t]) => h('option', { value: v }, t)))),
    h('label', {}, 'Details (optional)', h('textarea', { name: 'details', rows: 3, maxLength: 1000 })),
    h('div', { className: 'row' }, h('button', { className: 'primary' }, 'Send report'), cancel())));
}

// ---------- browse ----------
let rooms = [];
function drawRooms() {
  const grid = $('#grid'); if (!grid) return;
  const q = $('#search').value.trim().toLowerCase().replace(/^#/, '');
  const list = rooms.filter(r => (filter === 'all' || (filter === 'following' ? r.followed : r.category === filter)) &&
    (!q || r.name.toLowerCase().includes(q) || r.title.toLowerCase().includes(q) || r.tags.some(t => t.includes(q))));
  grid.className = list.length ? 'grid' : 'empty';
  grid.replaceChildren(...(list.length ? list.map(r => h('a', { className: 'card', href: '/room/' + r.name, 'data-link': true },
    h('div', { className: 'pic' }, r.thumb ? h('img', { src: r.thumb, alt: '' }) : r.name[0]),
    h('div', { className: 'meta' }, h('strong', {}, r.name), h('span', { className: 'dim' }, `${r.viewers} watching`)),
    h('div', {}, r.title), h('div', { className: 'dim' }, r.tags.map(t => '#' + t).join(' '))))
    : [h('p', {}, rooms.length ? 'No live rooms match. Try another category or search.' : 'Nobody is live right now.')]));
}
$('#search').addEventListener('input', () => { if (location.pathname !== '/') { history.pushState(null, '', '/'); route(); } else drawRooms(); });
function browse() {
  const tabs = h('div', { className: 'row tabs' }, ['all', 'women', 'men', 'couples', 'trans', me.user && 'following'].filter(Boolean).map(f =>
    h('button', { 'aria-pressed': String(f === filter), onclick: () => { filter = f; route(); } }, f[0].toUpperCase() + f.slice(1))));
  view.replaceChildren(h('h1', {}, 'Live now'), tabs, h('div', { id: 'grid' }));
  const load = attempt(async () => { rooms = await api('/rooms'); drawRooms(); });
  load(); const timer = setInterval(load, 10000);
  cleanup = () => clearInterval(timer);
}

// ---------- shared room pieces ----------
function connect(onMsg, onOpen, onClose) {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = onOpen; ws.onclose = onClose;
  // Handle messages strictly in order: signaling steps are async.
  let queue = Promise.resolve();
  ws.onmessage = e => { queue = queue.then(() => onMsg(JSON.parse(e.data))).catch(console.error); };
  return { send: m => ws.readyState === 1 && ws.send(JSON.stringify(m)), close: () => { ws.onclose = null; ws.close(); } };
}
const livekit = () => import('/vendor/livekit-client.mjs');

function chatBox(send, onMute) {
  const log = h('div', { className: 'log', role: 'log' });
  const input = h('input', { placeholder: 'Say something', maxLength: 300, 'aria-label': 'Message', autocomplete: 'off' });
  const add = (cls, ...kids) => {
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    log.append(h('div', { className: cls }, ...kids));
    while (log.children.length > 300) log.firstChild.remove();
    if (stick) log.scrollTop = log.scrollHeight;
  };
  const el = h('section', { className: 'chat', 'aria-label': 'Chat' }, log, h('form', { onsubmit: e => {
    e.preventDefault(); if (!me.user) return authDialog('login');
    if (input.value.trim()) send({ t: 'chat', text: input.value }); input.value = '';
  } }, input, h('button', {}, 'Send')));
  return { el, handle(m) {
    if (m.t === 'chat') add('', onMute && !m.host
      ? h('button', { className: 'who', title: `Mute ${m.from}`, onclick: () => confirm(`Mute ${m.from} for this stream?`) && onMute(m.from) }, m.from)
      : h('span', { className: 'who' + (m.host ? ' host' : '') }, m.from), m.text);
    if (m.t === 'tip') add('tip', `${m.from} tipped ${m.amount}${m.note ? ': ' + m.note : ''}`);
    if (m.t === 'notice') add('sys', m.text);
    if (m.t === 'ended') add('sys', m.reason);
  } };
}
function goalBar(s) {
  return s.goal ? [h('div', { className: 'row', style: 'justify-content:space-between' }, h('span', {}, s.raised >= s.goal ? 'Goal reached' : 'Tip goal'), h('span', { className: 'gold' }, `${s.raised} / ${s.goal}`)),
    h('progress', { max: s.goal, value: Math.min(s.raised, s.goal), 'aria-label': 'Tip goal' })] : [];
}

// ---------- watch ----------
function watch(name) {
  let pc, lk, closed = false, retry, sock;
  const video = h('video', { autoplay: true, playsInline: true, muted: true, controls: true });
  const overlay = h('div', { className: 'msg' }, 'Connecting…');
  const title = h('h1', {}, name), sub = h('div', { className: 'dim' }), goal = h('div', { className: 'goal' }), menu = h('div', { className: 'menu' });
  const follow = h('button', { onclick: attempt(async () => {
    if (!me.user) return authDialog('login');
    follow.textContent = (await api('/follow', { room: name })).following ? 'Following' : 'Follow';
  }) }, 'Follow');
  const say = t => { overlay.hidden = !t; overlay.replaceChildren(t || ''); };
  const drop = () => { pc?.close(); pc = null; const old = lk; lk = null; old?.disconnect(); video.srcObject = null; };
  const tip = (amount, note) => { if (!me.user) return authDialog('login'); sock.send({ t: 'tip', amount, note }); };
  const tipForm = h('form', { className: 'row', onsubmit: e => { e.preventDefault(); tip(Number(amt.value), note.value); note.value = ''; } });
  const amt = h('input', { type: 'number', min: 1, max: 100000, value: 25, required: true, 'aria-label': 'Tokens', style: 'width:100px' });
  const note = h('input', { placeholder: 'Add a note', maxLength: 100, 'aria-label': 'Tip note', style: 'width:180px' });
  tipForm.append(amt, note, h('button', { className: 'primary' }, 'Send tip'));
  const chat = chatBox(m => sock.send(m));

  async function onMsg(m) {
    chat.handle(m);
    if (m.t === 'joined') follow.textContent = m.following ? 'Following' : 'Follow';
    if (m.t === 'state') {
      title.textContent = m.title || m.name;
      sub.textContent = [m.name, `${m.viewers} watching`, ...m.tags.map(t => '#' + t)].join('  ');
      goal.replaceChildren(...goalBar(m));
      menu.replaceChildren(...m.menu.map(x => h('button', { onclick: () => tip(x.amount, x.label) }, h('b', {}, String(x.amount)), x.label)));
      if (!m.live) say(`${m.name} is offline. This page will start playing when they go live.`);
      else if (!pc && !lk) say('Connecting to video…');
    }
    if (m.t === 'ended') { drop(); say(m.reason); }
    if (m.t === 'balance') setBalance(m.tokens);
    if (m.t === 'error') { if (m.fatal) say(m.error); else toast(m.error); if (m.code === 'balance') buyDialog(); }
    if (m.t === 'media') {
      const { Room, RoomEvent } = await livekit();
      if (closed) return;
      drop(); const room = lk = new Room({ adaptiveStream: true, dynacast: true });
      room.on(RoomEvent.TrackSubscribed, track => { if (room === lk) { track.attach(video); if (track.kind === 'video') say(''); } });
      room.on(RoomEvent.Disconnected, () => { if (room === lk) { lk = null; say('Video connection lost. Reload to try again.'); } });
      try { await room.connect(m.url, m.token); }
      catch (e) { if (room === lk) { lk = null; console.warn(e); say('Could not reach the video server. Reload to try again.'); } }
    }
    if (m.t === 'signal') {
      if (m.data.sdp) {
        drop(); const conn = pc = new RTCPeerConnection(me.rtc);
        conn.ontrack = e => { video.srcObject = e.streams[0]; say(''); };
        conn.onicecandidate = e => e.candidate && sock.send({ t: 'signal', data: { ice: e.candidate } });
        conn.onconnectionstatechange = () => { if (conn === pc && conn.connectionState === 'failed') say('Video connection failed. Reload to try again.'); };
        await conn.setRemoteDescription(m.data.sdp);
        await conn.setLocalDescription(await conn.createAnswer());
        sock.send({ t: 'signal', data: { sdp: conn.localDescription } });
      } else if (m.data.ice && pc) await pc.addIceCandidate(m.data.ice);
    }
  }
  const open = () => { sock = connect(onMsg, () => sock.send({ t: 'join', room: name }), () => { if (closed) return; drop(); say('Reconnecting…'); retry = setTimeout(open, 3000); }); };
  open();
  view.replaceChildren(h('div', { className: 'room' },
    h('div', {}, h('div', { className: 'stage' }, video, overlay),
      h('div', { className: 'bar' }, h('div', {}, title, sub), h('div', { className: 'row' }, follow, h('button', { onclick: () => reportDialog(name) }, 'Report'))),
      goal, h('div', { className: 'bar' }, tipForm), menu), chat.el));
  cleanup = () => { closed = true; clearTimeout(retry); drop(); sock.close(); };
}

// ---------- broadcast ----------
function apply() {
  const s = me.user.broadcaster;
  if (s === 'pending') return view.replaceChildren(h('h1', {}, 'Application in review'), h('p', {}, 'A moderator will check your ID details. You can go live once you are approved.'));
  view.replaceChildren(h('h1', {}, 'Apply to broadcast'),
    s === 'rejected' && h('p', {}, 'Your last application was not approved. You can apply again with corrected details.') || '',
    h('p', {}, 'Your legal name is seen only by moderators, never by viewers.'),
    h('form', { className: 'form', onsubmit: attempt(async e => {
      const f = new FormData(e.target);
      await api('/broadcaster/apply', { legalName: f.get('legalName'), country: f.get('country'), consent: f.has('consent') });
      await refresh(); route();
    }) },
      h('label', {}, 'Legal name, as on your ID', h('input', { name: 'legalName', required: true, maxLength: 100 })),
      h('label', {}, 'Country', h('input', { name: 'country', required: true, maxLength: 60 })),
      h('label', { className: 'check' }, h('input', { type: 'checkbox', name: 'consent', required: true }),
        'I am 18 or older. I broadcast by my own choice. Everyone who appears on my stream will be 18 or older, ID-verified and consenting.'),
      h('button', { className: 'primary' }, 'Submit application')));
}
function broadcast() {
  if (!me.user) { view.replaceChildren(h('h1', {}, 'Broadcast'), h('p', {}, 'Log in or join to apply.')); return authDialog('login'); }
  if (me.user.broadcaster !== 'approved') return apply();
  let stream, sock, lk, thumbTimer, live = false, gone = false, earned = 0; const peers = new Map();
  const video = h('video', { autoplay: true, playsInline: true, muted: true });
  const overlay = h('div', { className: 'msg' }, h('span', {}, 'Your camera is off. Viewers see nothing until you go live.'), h('button', { onclick: attempt(startCam) }, 'Turn on camera'));
  const status = h('div', { className: 'dim' }, 'Offline'), goal = h('div', { className: 'goal' });
  const start = h('button', { className: 'primary', disabled: true }, 'Go live'), stop = h('button', { className: 'danger', hidden: true, onclick: () => { sock?.send({ t: 'stop' }); } }, 'End stream');
  const chat = chatBox(m => live ? sock.send(m) : toast('Go live to chat'), name => sock.send({ t: 'mute', name }));

  async function startCam() {
    let s;
    try { s = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: true }); }
    catch { throw new Error('Could not open your camera. Check browser permissions.'); }
    if (gone) return s.getTracks().forEach(t => t.stop());
    stream = s; video.srcObject = s; overlay.hidden = true; start.disabled = false;
  }
  function snap() {
    if (!video.videoWidth) return;
    const c = h('canvas', { width: 400, height: 300 }), k = Math.max(400 / video.videoWidth, 300 / video.videoHeight);
    const w = video.videoWidth * k, t = video.videoHeight * k;
    c.getContext('2d').drawImage(video, (400 - w) / 2, (300 - t) / 2, w, t);
    sock.send({ t: 'thumb', data: c.toDataURL('image/jpeg', .6) });
  }
  function dropPeer(id) { peers.get(id)?.close(); peers.delete(id); }
  function offline() {
    live = false; clearInterval(thumbTimer); [...peers.keys()].forEach(dropPeer);
    const old = lk; lk = null; old?.disconnect(false); // keep the camera preview running
    start.hidden = false; stop.hidden = true; fields.disabled = false; status.textContent = 'Offline';
    const s = sock; sock = null; s?.close();
  }
  async function onMsg(m) {
    chat.handle(m);
    if (m.t === 'state') {
      if (!live) { live = true; snap(); thumbTimer = setInterval(snap, 20000); start.hidden = true; stop.hidden = false; fields.disabled = true; }
      status.textContent = `Live, ${m.viewers} watching, ${earned} tokens this stream`; goal.replaceChildren(...goalBar(m));
    }
    if (m.t === 'tip') earned += m.amount;
    if (m.t === 'ended') offline();
    if (m.t === 'error') { toast(m.error); if (!live) offline(); }
    if (m.t === 'media') {
      const { Room, RoomEvent, Track, VideoPresets } = await livekit();
      if (!live) return;
      const room = lk = new Room({ dynacast: true, stopLocalTrackOnUnpublish: false });
      const fail = () => { if (room !== lk) return; toast('Lost the video server. Go live again to resume.'); sock?.send({ t: 'stop' }); };
      room.on(RoomEvent.Disconnected, fail);
      try {
        await room.connect(m.url, m.token);
        // Three quality layers: each viewer gets the one that fits their connection.
        for (const t of stream.getTracks()) await room.localParticipant.publishTrack(t, t.kind === 'video'
          ? { source: Track.Source.Camera, simulcast: true, videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360] }
          : { source: Track.Source.Microphone });
      } catch (e) { console.warn(e); fail(); }
    }
    if (m.t === 'viewer-left') dropPeer(m.id);
    if (m.t === 'viewer') {
      dropPeer(m.id); const pc = new RTCPeerConnection(me.rtc); peers.set(m.id, pc);
      stream.getTracks().forEach(t => pc.addTrack(t, stream));
      pc.onicecandidate = e => e.candidate && sock?.send({ t: 'signal', to: m.id, data: { ice: e.candidate } });
      await pc.setLocalDescription(await pc.createOffer());
      sock?.send({ t: 'signal', to: m.id, data: { sdp: pc.localDescription } });
    }
    if (m.t === 'signal') {
      const pc = peers.get(m.from); if (!pc) return;
      if (m.data.sdp) await pc.setRemoteDescription(m.data.sdp); else if (m.data.ice) await pc.addIceCandidate(m.data.ice);
    }
  }
  const fields = h('fieldset', { style: 'border:0;padding:0;margin:20px 0 0' },
    h('label', {}, 'Room title', h('input', { name: 'title', maxLength: 100 })),
    h('label', {}, 'Category', h('select', { name: 'category' }, ['women', 'men', 'couples', 'trans'].map(c => h('option', { value: c }, c[0].toUpperCase() + c.slice(1))))),
    h('label', {}, 'Tags, separated by spaces (up to 6)', h('input', { name: 'tags' })),
    h('label', {}, 'Tip goal in tokens (0 for none)', h('input', { name: 'goal', type: 'number', min: 0, max: 1000000, value: 0 })),
    h('label', {}, 'Tip menu, one per line: amount then label', h('textarea', { name: 'menu', rows: 4, placeholder: '25 Song request\n50 Shout-out' })));
  const form = h('form', { className: 'form', onsubmit: e => e.preventDefault() }, fields);
  start.onclick = () => {
    const f = new FormData(form); earned = 0; start.disabled = true;
    const menu = f.get('menu').split('\n').map(l => l.trim().match(/^(\d+)\s+(.+)$/)).filter(Boolean).map(x => ({ amount: Number(x[1]), label: x[2] }));
    sock = connect(onMsg, () => { start.disabled = false; sock.send({ t: 'golive', title: f.get('title'), category: f.get('category'), tags: f.get('tags').split(/[\s,]+/), goal: Number(f.get('goal')), menu }); },
      () => { start.disabled = false; offline(); toast('Connection lost. Go live again to resume.'); });
  };
  view.replaceChildren(h('div', { className: 'room' }, h('div', {}, h('div', { className: 'stage' }, video, overlay),
    h('div', { className: 'bar' }, h('div', {}, status, h('div', {}, 'Lifetime earnings: ', h('span', { className: 'gold' }, `${me.user.earned} tokens`))), h('div', { className: 'row' }, start, stop)), goal, form), chat.el));
  cleanup = () => { gone = true; offline(); stream?.getTracks().forEach(t => t.stop()); refresh(); };
}

// ---------- moderation ----------
async function moderation() {
  if (!me.user?.admin) return view.replaceChildren(h('h1', {}, 'Page not found'));
  const d = await api('/admin'), act = (path, body, q) => attempt(async () => { if (q && !confirm(q)) return; await api(path, body); moderation(); });
  view.replaceChildren(h('h1', {}, 'Moderation'), h('h2', {}, `Open reports (${d.reports.length})`),
    ...d.reports.map(r => h('div', { className: 'item' }, h('strong', {}, `${r.room}: ${r.reason}`), h('p', {}, r.details || 'No details given'),
      h('div', { className: 'row' }, h('a', { className: 'btn', href: '/room/' + r.room, 'data-link': true }, 'View room'),
        h('button', { className: 'danger', onclick: act('/admin/ban', { name: r.room }, `End stream and suspend ${r.room}?`) }, 'Suspend account'),
        h('button', { onclick: act('/admin/report', { id: r.id }) }, 'Close report')))),
    h('h2', {}, `Broadcaster applications (${d.applications.length})`),
    ...d.applications.map(a => {
      const ref = h('input', { placeholder: 'ID-check reference', 'aria-label': 'ID-check reference', style: 'width:220px' });
      return h('div', { className: 'item' }, h('strong', {}, a.name), h('p', {}, `${a.legal_name}, born ${a.dob}, ${a.country}`),
        h('div', { className: 'row' }, ref,
          h('button', { className: 'primary', onclick: attempt(async () => { await api('/admin/application', { id: a.id, approve: true, verificationRef: ref.value }); moderation(); }) }, 'Approve'),
          h('button', { onclick: act('/admin/application', { id: a.id, approve: false }) }, 'Reject')));
    }));
}

function route() {
  cleanup(); cleanup = () => {};
  const p = location.pathname, room = p.match(/^\/room\/(\w+)$/);
  if (room) watch(room[1]);
  else if (p === '/broadcast') broadcast();
  else if (p === '/admin') moderation().catch(e => toast(e.message));
  else browse();
}
await refresh();
if (!me.ageOk) { await ageGate(); await refresh(); }
route();
