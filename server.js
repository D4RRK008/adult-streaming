const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { promisify } = require('node:util');
const express = require('express');
const { WebSocketServer } = require('ws');
const { tx, get, all, run } = require('./db');
const media = require('./media');

const PORT = process.env.PORT || 3000;
const PROD = process.env.NODE_ENV === 'production';
const DEMO_PAYMENTS = process.env.DEMO_PAYMENTS === '1' && !PROD;
const MAX_VIEWERS = Number(process.env.MAX_VIEWERS || (media.enabled ? 1000 : 25));
const PACKS = { small: 100, medium: 500, large: 1200 };
const GENDERS = ['women', 'men', 'couples', 'trans'];
const REASONS = ['underage', 'nonconsensual', 'violence', 'impersonation', 'spam', 'other'];
const SESSION_MS = 30 * 864e5;
const scrypt = promisify(crypto.scrypt);
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

// ---------- helpers ----------
class Bad extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);

function isAdult(dob) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return false;
  const d = new Date(dob + 'T00:00:00Z');
  if (isNaN(d) || d.toISOString().slice(0, 10) !== dob || d.getUTCFullYear() < 1900) return false;
  const cutoff = new Date();
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 18);
  return d <= cutoff;
}
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(c => {
    const i = c.indexOf('='); return [c.slice(0, i).trim(), c.slice(i + 1).trim()];
  }));
}
function userFrom(req) {
  const sid = cookies(req).sid;
  if (!sid) return null;
  return get(`SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id
              WHERE s.hash=? AND s.expires>? AND u.banned=0`, sha(sid), Date.now()) || null;
}
// Single place that decides whether a visitor may see adult content.
// Replace the cookie check with your age-assurance provider's signed result.
const ageOk = req => cookies(req).age_ok === '1';

// Some hosts put the visitor's address in their own header. Only set CLIENT_IP_HEADER
// when the host always overwrites it, otherwise visitors can dodge rate limits.
const IP_HEADER = process.env.CLIENT_IP_HEADER;
const clientIp = req => (IP_HEADER && req.get(IP_HEADER)) || req.ip;

const hits = new Map();
function limited(key, max, ms) {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter(t => now - t < ms);
  if (recent.length >= max) return true;
  recent.push(now); hits.set(key, recent);
  return false;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (now - v.at(-1) > 36e5) hits.delete(k);
  run('DELETE FROM sessions WHERE expires<?', now);
}, 6e5).unref();

// ---------- HTTP ----------
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY));
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': `default-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self' ws: wss: ${media.httpUrl}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Rating': 'RTA-5042-1996-1400-1577-RTA', // lets parental-control software block the site
  });
  next();
});
app.use(express.json({ limit: '20kb' }));
app.use('/api', (req, res, next) => {
  // JSON-only writes + SameSite cookies block cross-site form posts.
  if (req.method === 'POST' && !req.is('application/json')) throw new Bad('JSON required', 415);
  res.set('Cache-Control', 'no-store');
  req.user = userFrom(req);
  next();
});
const auth = (req, res, next) => { if (!req.user) throw new Bad('Log in first', 401); next(); };
const admin = (req, res, next) => { if (!req.user?.admin) throw new Bad('Not allowed', 403); next(); };
const adult = (req, res, next) => { if (!ageOk(req)) throw new Bad('Age confirmation required', 403); next(); };

const publicUser = u => u && ({
  name: u.name, tokens: u.tokens, earned: u.earned, admin: !!u.admin, broadcaster: u.broadcaster,
});
function startSession(res, id) {
  const sid = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessions VALUES (?,?,?)', sha(sid), id, Date.now() + SESSION_MS);
  res.cookie('sid', sid, { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: SESSION_MS });
}

app.post('/api/age', (req, res) => {
  if (req.body?.adult !== true) throw new Bad('You must be 18 or older');
  res.cookie('age_ok', '1', { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: SESSION_MS });
  res.json({ ok: true });
});
app.get('/api/me', (req, res) => {
  const ice = [{ urls: process.env.STUN_URL || 'stun:stun.l.google.com:19302' }];
  if (process.env.TURN_URL) {
    // Time-limited credentials (coturn "use-auth-secret").
    const username = String(Math.floor(Date.now() / 1000) + 6 * 3600);
    const credential = crypto.createHmac('sha1', process.env.TURN_SECRET || '').update(username).digest('base64');
    ice.push({ urls: process.env.TURN_URL, username, credential });
  }
  res.json({
    user: publicUser(req.user), ageOk: ageOk(req), demoPayments: DEMO_PAYMENTS, packs: PACKS,
    rtc: { iceServers: ice, iceTransportPolicy: process.env.TURN_URL ? 'relay' : 'all' },
  });
});
app.post('/api/register', async (req, res) => {
  if (limited('reg' + clientIp(req), 10, 36e5)) throw new Bad('Too many attempts, try later', 429);
  const { name, password, dob } = req.body || {};
  if (!/^[A-Za-z0-9_]{3,20}$/.test(name || '')) throw new Bad('Username: 3–20 letters, numbers or _');
  if (typeof password !== 'string' || password.length < 10 || password.length > 200) throw new Bad('Password: at least 10 characters');
  if (!isAdult(dob || '')) throw new Bad('You must be 18 or older to join');
  const salt = crypto.randomBytes(16);
  const pass = salt.toString('hex') + ':' + (await scrypt(password, salt, 64)).toString('hex');
  let id;
  try { id = run('INSERT INTO users (name,pass,dob,created) VALUES (?,?,?,?)', name, pass, dob, Date.now()).lastInsertRowid; }
  catch (e) { if (/UNIQUE/.test(e.message)) throw new Bad('That username is taken', 409); throw e; }
  startSession(res, id);
  res.json({ ok: true });
});
app.post('/api/login', async (req, res) => {
  const name = text(req.body?.name, 20), password = text(req.body?.password, 200);
  if (limited('login' + clientIp(req), 20, 9e5) || limited('login' + name.toLowerCase(), 10, 9e5)) throw new Bad('Too many attempts, try later', 429);
  const u = get('SELECT * FROM users WHERE name=?', name);
  const [salt, want] = (u?.pass || '00:' + '00'.repeat(64)).split(':');
  const given = await scrypt(typeof req.body?.password === 'string' ? req.body.password.slice(0, 200) : password, Buffer.from(salt, 'hex'), 64);
  if (!crypto.timingSafeEqual(given, Buffer.from(want, 'hex')) || !u) throw new Bad('Wrong username or password', 401);
  if (u.banned) throw new Bad('This account is suspended', 403);
  startSession(res, u.id);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => {
  run('DELETE FROM sessions WHERE hash=?', sha(cookies(req).sid || ''));
  res.clearCookie('sid'); res.json({ ok: true });
});

app.get('/api/rooms', adult, (req, res) => {
  const followed = new Set(req.user ? all('SELECT room_id FROM follows WHERE user_id=?', req.user.id).map(r => r.room_id) : []);
  res.json([...rooms.values()].filter(r => r.live).map(r => ({
    name: r.name, title: r.title, category: r.category, tags: r.tags, viewers: r.viewers.size,
    thumb: r.thumb, followed: followed.has(r.id), started: r.started,
  })).sort((a, b) => b.viewers - a.viewers));
});
app.post('/api/follow', auth, (req, res) => {
  const r = get("SELECT id FROM users WHERE name=? AND broadcaster='approved'", text(req.body?.room, 20));
  if (!r) throw new Bad('No such room', 404);
  const removed = run('DELETE FROM follows WHERE user_id=? AND room_id=?', req.user.id, r.id).changes;
  if (!removed) run('INSERT INTO follows VALUES (?,?)', req.user.id, r.id);
  res.json({ following: !removed });
});
app.post('/api/report', adult, (req, res) => {
  if (limited('report' + clientIp(req), 10, 36e5)) throw new Bad('Too many reports, try later', 429);
  const reason = req.body?.reason;
  if (!REASONS.includes(reason)) throw new Bad('Choose a reason');
  const target = get('SELECT name FROM users WHERE name=?', text(req.body.room, 20));
  if (!target) throw new Bad('No such room', 404);
  run('INSERT INTO reports (reporter_id,room,reason,details,created) VALUES (?,?,?,?,?)',
    req.user?.id ?? null, target.name, reason, text(req.body.details, 1000), Date.now());
  res.json({ ok: true });
});

// Demo purchase only. In production, credit tokens from the payment processor's
// signed webhook, never from a browser request.
app.post('/api/tokens/demo', auth, (req, res) => {
  if (!DEMO_PAYMENTS) throw new Bad('Payments are not set up yet', 501);
  const amount = Object.hasOwn(PACKS, req.body?.pack) ? PACKS[req.body.pack] : null;
  if (!amount) throw new Bad('Unknown pack');
  tx(() => {
    run('UPDATE users SET tokens=tokens+? WHERE id=?', amount, req.user.id);
    run('INSERT INTO ledger (kind,to_id,amount,note,created) VALUES (?,?,?,?,?)', 'purchase', req.user.id, amount, 'demo', Date.now());
  });
  res.json({ tokens: get('SELECT tokens FROM users WHERE id=?', req.user.id).tokens });
});

app.post('/api/broadcaster/apply', auth, (req, res) => {
  const legal = text(req.body?.legalName, 100), country = text(req.body?.country, 60);
  if (!legal || !country) throw new Bad('Legal name and country are required');
  if (req.body.consent !== true) throw new Bad('You must accept the broadcaster agreement');
  if (['pending', 'approved'].includes(req.user.broadcaster)) throw new Bad('Application already submitted');
  tx(() => {
    run('INSERT INTO applications (user_id,legal_name,country,created) VALUES (?,?,?,?)', req.user.id, legal, country, Date.now());
    run("UPDATE users SET broadcaster='pending' WHERE id=?", req.user.id);
  });
  res.json({ ok: true });
});

app.get('/api/admin', admin, (req, res) => res.json({
  applications: all(`SELECT a.id,u.name,u.dob,a.legal_name,a.country,a.created FROM applications a
                     JOIN users u ON u.id=a.user_id WHERE a.status='pending' ORDER BY a.created`),
  // The most serious reports surface first.
  reports: all(`SELECT r.id,r.room,r.reason,r.details,r.created,u.name reporter FROM reports r
                LEFT JOIN users u ON u.id=r.reporter_id WHERE r.status='open'
                ORDER BY r.reason IN ('underage','nonconsensual') DESC, r.created`),
}));
app.post('/api/admin/application', admin, (req, res) => {
  const { id, approve } = req.body || {}, ref = text(req.body?.verificationRef, 200);
  const a = get("SELECT * FROM applications WHERE id=? AND status='pending'", int(id, 1, 1e12) ?? 0);
  if (!a) throw new Bad('Not found', 404);
  if (approve === true && !ref) throw new Bad('Enter the ID-check reference before approving');
  const status = approve === true ? 'approved' : 'rejected';
  tx(() => {
    run('UPDATE applications SET status=?,verification_ref=?,reviewed_by=? WHERE id=?', status, ref || null, req.user.id, a.id);
    run('UPDATE users SET broadcaster=? WHERE id=?', status, a.user_id);
  });
  res.json({ ok: true });
});
app.post('/api/admin/report', admin, (req, res) => {
  run("UPDATE reports SET status='closed' WHERE id=?", int(req.body?.id, 1, 1e12) ?? 0);
  res.json({ ok: true });
});
app.post('/api/admin/ban', admin, (req, res) => {
  const u = get('SELECT * FROM users WHERE name=?', text(req.body?.name, 20));
  if (!u || u.admin) throw new Bad('Cannot suspend that account');
  run('UPDATE users SET banned=1 WHERE id=?', u.id);
  run('DELETE FROM sessions WHERE user_id=?', u.id);
  const room = rooms.get(u.id);
  if (room) endStream(room, 'This stream was ended by a moderator.');
  for (const ws of wss.clients) if (ws.user?.id === u.id) ws.close(4003, 'suspended');
  res.json({ ok: true });
});
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

app.get('/vendor/livekit-client.mjs', (req, res) =>
  res.sendFile(path.join(path.dirname(require.resolve('livekit-client')), 'livekit-client.esm.mjs')));
app.use(express.static(path.join(__dirname, 'public')));
app.use((req, res) => res.sendFile(path.join(__dirname, 'public/index.html')));
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500 && !(err instanceof Bad)) console.error(err);
  res.status(status).json({ error: err instanceof Bad ? err.message : status < 500 ? 'Bad request' : 'Something went wrong' });
});

// ---------- Realtime: rooms, chat, tips, WebRTC signaling ----------
const rooms = new Map(); // broadcaster user id -> room
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });

server.on('upgrade', (req, socket, head) => {
  let sameOrigin = false;
  try { sameOrigin = new URL(req.headers.origin).host === req.headers.host; } catch {}
  if (req.url !== '/ws' || !sameOrigin || !ageOk(req)) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

const send = (ws, m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
const cast = (room, m) => { for (const ws of room.viewers.values()) send(ws, m); send(room.host, m); };
const state = r => ({
  t: 'state', name: r.name, live: r.live, title: r.title, category: r.category, tags: r.tags,
  goal: r.goal, raised: r.raised, menu: r.menu, viewers: r.viewers.size,
});
// Joins and leaves are batched so a busy room does not send every viewer an update per arrival.
function castSoon(r) {
  r.timer ??= setTimeout(() => { r.timer = null; cast(r, state(r)); }, 500);
}
const mediaErr = what => e => { if (e?.status !== 404) console.error(`LiveKit ${what} failed:`, e.message); };
async function sendMedia(r, ws, host) {
  const m = r.media;
  if (!m) return;
  const access = await media.token(m, ws.id, host);
  // The viewer may have left, or the stream ended, while the token was being signed.
  if (r.media === m && (host ? r.host === ws : ws.room === r)) send(ws, { t: 'media', ...access });
}
function getRoom(u) {
  if (!rooms.has(u.id)) rooms.set(u.id, {
    id: u.id, name: u.name, live: false, title: '', category: '', tags: [], goal: 0, raised: 0,
    menu: [], viewers: new Map(), muted: new Set(), host: null, thumb: null, started: 0,
    media: null, timer: null,
  });
  return rooms.get(u.id);
}
function endStream(room, reason) {
  if (room.media) media.close(room.media).catch(mediaErr('close room')); // disconnects everyone
  Object.assign(room, { live: false, thumb: null, media: null });
  cast(room, { t: 'ended', reason: reason || 'The broadcaster has gone offline.' });
  if (room.host) room.host.hosting = null;
  room.host = null;
  if (!room.viewers.size) rooms.delete(room.id);
}
function leave(ws) {
  const r = ws.room;
  if (!r) return;
  ws.room = null;
  r.viewers.delete(ws.id);
  if (r.media) media.kick(r.media, ws.id).catch(mediaErr('remove viewer'));
  else send(r.host, { t: 'viewer-left', id: ws.id });
  if (!r.live && !r.viewers.size) rooms.delete(r.id); else castSoon(r);
}

const handlers = {
  join(ws, m) {
    leave(ws);
    const u = get("SELECT id,name FROM users WHERE name=? AND broadcaster='approved' AND banned=0", text(m.room, 20));
    if (!u) return send(ws, { t: 'error', error: 'No such room', fatal: true });
    const r = getRoom(u);
    if (r.viewers.size >= MAX_VIEWERS) return send(ws, { t: 'error', error: 'This room is full right now. Try again soon.', fatal: true });
    r.viewers.set(ws.id, ws); ws.room = r;
    const following = !!(ws.user && get('SELECT 1 x FROM follows WHERE user_id=? AND room_id=?', ws.user.id, r.id));
    send(ws, { t: 'joined', following });
    send(ws, state(r));
    castSoon(r);
    if (!r.live) return;
    if (media.enabled) return sendMedia(r, ws, false);
    send(r.host, { t: 'viewer', id: ws.id });
  },
  async golive(ws, m) {
    const u = ws.user && get("SELECT * FROM users WHERE id=? AND broadcaster='approved' AND banned=0", ws.user.id);
    if (!u) return send(ws, { t: 'error', error: 'Your account is not approved to broadcast' });
    const existing = rooms.get(u.id);
    if (existing?.host || ws.starting) return send(ws, { t: 'error', error: 'You are already live' });
    let mediaRoom = null;
    if (media.enabled) {
      mediaRoom = `${u.id}-${crypto.randomUUID()}`; // new room per stream: old tokens are useless
      ws.starting = true;
      try { await media.open(mediaRoom); }
      catch (e) { mediaErr('open room')(e); return send(ws, { t: 'error', error: 'The video server is unavailable. Try again shortly.' }); }
      finally { ws.starting = false; }
      // While waiting: the tab closed, another tab went live, or the account was suspended.
      if (ws.readyState !== 1 || rooms.get(u.id)?.host || get('SELECT banned FROM users WHERE id=?', u.id).banned) {
        media.close(mediaRoom).catch(mediaErr('close room'));
        return send(ws, { t: 'error', error: 'Could not start the stream' });
      }
    }
    const r = getRoom(u);
    Object.assign(r, {
      live: true, host: ws, media: mediaRoom, started: Date.now(), raised: 0,
      title: text(m.title, 100) || `${u.name}'s room`,
      category: GENDERS.includes(m.category) ? m.category : 'women',
      tags: (Array.isArray(m.tags) ? m.tags : []).map(t => text(t, 20).toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean).slice(0, 6),
      goal: int(m.goal, 0, 1e6) ?? 0,
      menu: (Array.isArray(m.menu) ? m.menu : []).slice(0, 12)
        .map(x => ({ label: text(x?.label, 60), amount: int(x?.amount, 1, 1e5) })).filter(x => x.label && x.amount),
    });
    ws.hosting = r;
    cast(r, state(r));
    if (mediaRoom) {
      await Promise.all([sendMedia(r, ws, true), ...[...r.viewers.values()].map(v => sendMedia(r, v, false))]);
    } else for (const id of r.viewers.keys()) send(ws, { t: 'viewer', id });
  },
  stop(ws) { if (ws.hosting) endStream(ws.hosting); },
  chat(ws, m) {
    const r = ws.hosting || ws.room, body = text(m.text, 300);
    if (!r || !body) return;
    if (!ws.user) return send(ws, { t: 'error', error: 'Log in to chat' });
    if (r.muted.has(ws.user.id)) return send(ws, { t: 'error', error: 'You are muted in this room' });
    if (limited('chat' + ws.user.id, 6, 8000)) return send(ws, { t: 'error', error: 'Slow down a little' });
    cast(r, { t: 'chat', from: ws.user.name, host: r.id === ws.user.id, text: body });
  },
  tip(ws, m) {
    const r = ws.room, amount = int(m.amount, 1, 1e5);
    if (!ws.user) return send(ws, { t: 'error', error: 'Log in to tip' });
    if (!r?.live) return send(ws, { t: 'error', error: 'This room is offline' });
    if (!amount) return send(ws, { t: 'error', error: 'Enter a whole number of tokens' });
    if (ws.user.id === r.id) return send(ws, { t: 'error', error: 'You cannot tip yourself' });
    const note = r.muted.has(ws.user.id) ? '' : text(m.note, 100);
    const paid = tx(() => {
      // Conditional update: a balance can never go negative, even with parallel tips.
      if (!run('UPDATE users SET tokens=tokens-? WHERE id=? AND tokens>=? AND banned=0', amount, ws.user.id, amount).changes) return false;
      run('UPDATE users SET earned=earned+? WHERE id=?', amount, r.id);
      run('INSERT INTO ledger (kind,from_id,to_id,amount,note,created) VALUES (?,?,?,?,?,?)', 'tip', ws.user.id, r.id, amount, note, Date.now());
      return true;
    });
    if (!paid) return send(ws, { t: 'error', error: 'Not enough tokens', code: 'balance' });
    r.raised += amount;
    send(ws, { t: 'balance', tokens: get('SELECT tokens FROM users WHERE id=?', ws.user.id).tokens });
    cast(r, { t: 'tip', from: ws.user.name, amount, note });
    cast(r, state(r));
  },
  mute(ws, m) {
    const r = ws.hosting, u = r && get('SELECT id,name FROM users WHERE name=?', text(m.name, 20));
    if (!u || u.id === r.id) return;
    r.muted.add(u.id);
    cast(r, { t: 'notice', text: `${u.name} was muted` });
  },
  thumb(ws, m) {
    if (ws.hosting && typeof m.data === 'string' && m.data.length < 80000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(m.data)) ws.hosting.thumb = m.data;
  },
  signal(ws, m) {
    if (media.enabled) return; // peers must never exchange network addresses
    if (ws.hosting) send(ws.hosting.viewers.get(m.to), { t: 'signal', data: m.data });
    else if (ws.room) send(ws.room.host, { t: 'signal', from: ws.id, data: m.data });
  },
};

wss.on('connection', (ws, req) => {
  ws.id = crypto.randomUUID();
  ws.user = userFrom(req);
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('message', async raw => {
    if (limited('ws' + ws.id, 300, 10000)) return ws.close(4008, 'rate limit');
    try {
      const m = JSON.parse(raw);
      if (m && Object.hasOwn(handlers, m.t)) await handlers[m.t](ws, m);
    } catch (e) { if (!(e instanceof SyntaxError)) console.error(e); }
  });
  ws.on('close', () => { leave(ws); if (ws.hosting) endStream(ws.hosting); });
});
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
}, 30000).unref();

if (require.main === module) server.listen(PORT, () => console.log(`Afterglow on http://localhost:${PORT}${DEMO_PAYMENTS ? ' (demo payments on)' : ''}, video: ${media.enabled ? 'LiveKit' : 'peer to peer'}`));
module.exports = { server, isAdult };
