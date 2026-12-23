process.env.DB_PATH = ':memory:';
const test = require('node:test'), assert = require('node:assert');
const { server, isAdult } = require('./server');
let base;
test.before(() => new Promise(r => server.listen(0, () => { base = `http://localhost:${server.address().port}/api`; r(); })));
test.after(() => server.close());
const post = (p, body, cookie = '') => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) });

test('age calculation', () => {
  const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - 18);
  assert(isAdult(d.toISOString().slice(0, 10)));
  d.setUTCDate(d.getUTCDate() + 1);
  assert(!isAdult(d.toISOString().slice(0, 10)));
  assert(!isAdult('1990-02-31')); assert(!isAdult('nope'));
});
test('minors cannot register', async () => {
  assert.equal((await post('/register', { name: 'kid', password: 'longpassword', dob: '2015-01-01' })).status, 400);
});
test('rooms are hidden until age is confirmed', async () => {
  assert.equal((await fetch(base + '/rooms')).status, 403);
  assert.equal((await fetch(base + '/rooms', { headers: { cookie: 'age_ok=1' } })).status, 200);
});
test('login, admin and payment guards', async () => {
  const r = await post('/register', { name: 'alice', password: 'longpassword', dob: '1990-01-01' });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  assert.equal((await post('/login', { name: 'alice', password: 'wrong' })).status, 401);
  assert.equal((await post('/login', { name: 'nobody', password: 'wrong' })).status, 401);
  assert.equal((await post('/login', { name: 'alice', password: 'longpassword' })).status, 200);
  assert.equal((await post('/admin/ban', { name: 'alice' }, cookie)).status, 403);
  assert.equal((await post('/tokens/demo', { pack: 'large' }, cookie)).status, 501); // off by default
});
