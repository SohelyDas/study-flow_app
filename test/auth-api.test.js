const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createAuthApi } = require('../lib/auth-api');
const { createJsonStore } = require('../lib/json-store');

// In-memory "database file" so tests never touch the disk or PostgreSQL
function memoryStore() {
  let db = { users: [], sessions: {} };
  return createJsonStore({
    readDB: () => JSON.parse(JSON.stringify(db)),
    writeDB: next => { db = JSON.parse(JSON.stringify(next)); return true; }
  });
}

async function startServer({ env = {}, verifyGoogleCredential, store = memoryStore() } = {}) {
  const handle = createAuthApi({ store, verifyGoogleCredential, env: { NODE_ENV: 'test', ...env } });
  const server = http.createServer(async (req, res) => {
    if (!(await handle(req, res))) { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { body, token, raw } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: raw ?? (body ? JSON.stringify(body) : undefined)
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return { call, store, close: () => new Promise(r => server.close(r)) };
}

const alice = { name: 'Alice', email: 'Alice@Example.com', password: 'secret12', type: 'college', institution: 'GCECT' };

test('register, read profile, save data, log in again', async t => {
  const api = await startServer(); t.after(api.close);

  const reg = await api.call('POST', '/api/auth/register', { body: alice });
  assert.equal(reg.status, 201);
  assert.ok(reg.json.token);
  assert.equal(reg.json.user.email, 'alice@example.com');   // normalised
  assert.equal(reg.json.user.passwordHash, undefined);       // never exposed

  const saved = await api.call('PUT', '/api/user/data', { token: reg.json.token, body: { tasks: [{ id: '1', name: 'DSA' }], streak: 3 } });
  assert.equal(saved.status, 200);

  const login = await api.call('POST', '/api/auth/login', { body: { email: 'alice@example.com', password: 'secret12' } });
  assert.equal(login.status, 200);
  assert.equal(login.json.data.tasks[0].name, 'DSA');

  const me = await api.call('GET', '/api/user/me', { token: login.json.token });
  assert.equal(me.json.user.name, 'Alice');
  assert.equal(me.json.data.streak, 3);
});

test('duplicate email and bad input are rejected', async t => {
  const api = await startServer(); t.after(api.close);
  await api.call('POST', '/api/auth/register', { body: alice });
  assert.equal((await api.call('POST', '/api/auth/register', { body: { ...alice, email: 'alice@example.com' } })).status, 409);
  assert.equal((await api.call('POST', '/api/auth/register', { body: { ...alice, email: 'nope' } })).status, 400);
  assert.equal((await api.call('POST', '/api/auth/register', { body: { ...alice, email: 'b@x.com', password: '123' } })).status, 400);
  assert.equal((await api.call('POST', '/api/auth/register', { body: { ...alice, email: 'c@x.com', name: '  ' } })).status, 400);
  assert.equal((await api.call('POST', '/api/auth/register', { raw: '{not json' })).status, 400);
});

test('wrong password and unknown email give the same generic error', async t => {
  const api = await startServer(); t.after(api.close);
  await api.call('POST', '/api/auth/register', { body: alice });
  const wrong = await api.call('POST', '/api/auth/login', { body: { email: 'alice@example.com', password: 'bad-pass' } });
  const unknown = await api.call('POST', '/api/auth/login', { body: { email: 'ghost@example.com', password: 'bad-pass' } });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrong.json.error, unknown.json.error);
});

test('protected routes need a valid token; logout revokes it', async t => {
  const api = await startServer(); t.after(api.close);
  assert.equal((await api.call('GET', '/api/user/me')).status, 401);
  assert.equal((await api.call('GET', '/api/user/me', { token: 'fake' })).status, 401);
  assert.equal((await api.call('PUT', '/api/user/data', { body: {} })).status, 401);

  const { json } = await api.call('POST', '/api/auth/register', { body: alice });
  assert.equal((await api.call('POST', '/api/auth/logout', { token: json.token })).status, 200);
  assert.equal((await api.call('GET', '/api/user/me', { token: json.token })).status, 401);
});

test('expired sessions are rejected', async t => {
  const store = memoryStore();
  const api = await startServer({ store }); t.after(api.close);
  const { json } = await api.call('POST', '/api/auth/register', { body: alice });
  const crypto = require('node:crypto');
  const hash = crypto.createHash('sha256').update(json.token).digest('hex');
  const session = await store.getSession(hash);
  await store.createSession(hash, session.userId, Date.now() - 1000);   // force expiry
  assert.equal((await api.call('GET', '/api/user/me', { token: json.token })).status, 401);
});

test('saved study data is validated', async t => {
  const api = await startServer(); t.after(api.close);
  const { json } = await api.call('POST', '/api/auth/register', { body: alice });
  assert.equal((await api.call('PUT', '/api/user/data', { token: json.token, body: { tasks: 'oops' } })).status, 400);
  assert.equal((await api.call('PUT', '/api/user/data', { token: json.token, body: [] })).status, 400);
  const tooBig = { tasks: [{ name: 'x'.repeat(1_000_000) }] };
  assert.ok([413].includes((await api.call('PUT', '/api/user/data', { token: json.token, body: tooBig })).status));
  // unknown keys are dropped, not stored
  await api.call('PUT', '/api/user/data', { token: json.token, body: { tasks: [], isAdmin: true } });
  const me = await api.call('GET', '/api/user/me', { token: json.token });
  assert.equal(me.json.data.isAdmin, undefined);
});

test('users cannot see each other\'s data', async t => {
  const api = await startServer(); t.after(api.close);
  const a = await api.call('POST', '/api/auth/register', { body: alice });
  const b = await api.call('POST', '/api/auth/register', { body: { ...alice, email: 'bob@example.com', name: 'Bob' } });
  await api.call('PUT', '/api/user/data', { token: a.json.token, body: { tasks: [{ id: '1', name: 'secret' }] } });
  const me = await api.call('GET', '/api/user/me', { token: b.json.token });
  assert.equal(me.json.data, null);
});

test('login is rate limited after repeated failures', async t => {
  const api = await startServer(); t.after(api.close);
  await api.call('POST', '/api/auth/register', { body: alice });
  let last;
  for (let i = 0; i < 10; i++) last = await api.call('POST', '/api/auth/login', { body: { email: 'alice@example.com', password: 'wrong-' + i } });
  assert.equal(last.status, 429);
});

test('Google sign-in: disabled without config, creates then reuses an account', async t => {
  const off = await startServer({ env: {} }); t.after(off.close);
  assert.equal((await off.call('POST', '/api/auth/google', { body: { credential: 'x' } })).status, 503);
  assert.equal((await off.call('GET', '/api/config')).json.googleClientId, '');

  const verify = async cred => {
    if (cred !== 'good') throw new Error('bad');
    return { sub: 'g-123', email: 'Gina@Example.com', name: 'Gina' };
  };
  const on = await startServer({ env: { GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com' }, verifyGoogleCredential: verify });
  t.after(on.close);
  assert.equal((await on.call('GET', '/api/config')).json.googleClientId, 'cid.apps.googleusercontent.com');
  assert.equal((await on.call('POST', '/api/auth/google', { body: { credential: 'forged' } })).status, 401);
  const first = await on.call('POST', '/api/auth/google', { body: { credential: 'good' } });
  const second = await on.call('POST', '/api/auth/google', { body: { credential: 'good' } });
  assert.equal(first.status, 200);
  assert.equal(first.json.user.id, second.json.user.id);     // same account, not a duplicate
  assert.equal(first.json.user.email, 'gina@example.com');
});

test('Google sign-in links to an existing email account instead of duplicating it', async t => {
  const verify = async () => ({ sub: 'g-9', email: 'alice@example.com', name: 'Alice G' });
  const api = await startServer({ env: { GOOGLE_CLIENT_ID: 'cid' }, verifyGoogleCredential: verify }); t.after(api.close);
  const reg = await api.call('POST', '/api/auth/register', { body: alice });
  const g = await api.call('POST', '/api/auth/google', { body: { credential: 'good' } });
  assert.equal(g.json.user.id, reg.json.user.id);
});

test('unknown API routes and wrong methods', async t => {
  const api = await startServer(); t.after(api.close);
  assert.equal((await api.call('GET', '/api/nope')).status, 404);
  assert.equal((await api.call('GET', '/api/auth/login')).status, 405);
});

// ---------- password recovery ----------
const RESET_ENV = { APP_URL: 'https://studyflow.example', SMTP_HOST: 'smtp.example', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM: 'StudyFlow <no-reply@studyflow.example>' };

function resetServer(extra = {}) {
  const sent = [];
  const opts = { env: RESET_ENV, ...extra };
  opts.sendResetEmail = async mail => { sent.push(mail); };
  return startServerWithMailer(opts).then(api => ({ ...api, sent }));
}
async function startServerWithMailer({ env, sendResetEmail, store = memoryStore() }) {
  const handle = createAuthApi({ store, env: { NODE_ENV: 'test', ...env }, sendResetEmail });
  const server = http.createServer(async (req, res) => { if (!(await handle(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { body, token } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return { call, store, close: () => new Promise(r => server.close(r)) };
}
const tokenFromLink = link => new URL(link).searchParams.get('reset_token');

test('forgot-password reports "not configured" when SMTP/APP_URL are missing', async t => {
  const api = await startServer(); t.after(api.close);
  const res = await api.call('POST', '/api/auth/forgot-password', { body: { email: 'a@b.com' } });
  assert.equal(res.status, 503);
  assert.match(res.json.error, /not configured/i);
});

test('forgot-password gives an identical answer for known and unknown emails', async t => {
  const api = await resetServer(); t.after(api.close);
  await api.call('POST', '/api/auth/register', { body: alice });
  const known = await api.call('POST', '/api/auth/forgot-password', { body: { email: 'alice@example.com' } });
  const unknown = await api.call('POST', '/api/auth/forgot-password', { body: { email: 'nobody@example.com' } });
  assert.equal(known.status, 200);
  assert.deepEqual(known.json, unknown.json);
  assert.equal(api.sent.length, 1);                       // email only for the real account
  assert.equal(api.sent[0].to, 'alice@example.com');
  assert.equal((await api.call('POST', '/api/auth/forgot-password', { body: { email: 'bad' } })).status, 400);
});

test('reset link: sets new password, is single-use, and logs out other sessions', async t => {
  const api = await resetServer(); t.after(api.close);
  const reg = await api.call('POST', '/api/auth/register', { body: alice });
  await api.call('POST', '/api/auth/forgot-password', { body: { email: 'alice@example.com' } });
  const link = api.sent[0].link;
  assert.ok(link.startsWith('https://studyflow.example/?reset_token='));
  assert.equal(new URL(link).searchParams.get('email'), 'alice@example.com');
  const token = tokenFromLink(link);

  const ok = await api.call('POST', '/api/auth/reset-password', { body: { email: 'alice@example.com', token, password: 'brand-new-1' } });
  assert.equal(ok.status, 200);
  assert.equal((await api.call('GET', '/api/user/me', { token: reg.json.token })).status, 401);   // old session revoked
  assert.equal((await api.call('POST', '/api/auth/login', { body: { email: 'alice@example.com', password: 'secret12' } })).status, 401);
  assert.equal((await api.call('POST', '/api/auth/login', { body: { email: 'alice@example.com', password: 'brand-new-1' } })).status, 200);

  const again = await api.call('POST', '/api/auth/reset-password', { body: { email: 'alice@example.com', token, password: 'another-pass' } });
  assert.equal(again.status, 400);                        // single use
});

test('reset rejects wrong, tampered, expired tokens and short passwords', async t => {
  const store = memoryStore();
  const api = await resetServer({ store }); t.after(api.close);
  await api.call('POST', '/api/auth/register', { body: alice });
  await api.call('POST', '/api/auth/forgot-password', { body: { email: 'alice@example.com' } });
  const token = tokenFromLink(api.sent[0].link);
  const body = extra => ({ body: { email: 'alice@example.com', token, password: 'brand-new-1', ...extra } });

  assert.equal((await api.call('POST', '/api/auth/reset-password', body({ token: 'nope' }))).status, 400);
  assert.equal((await api.call('POST', '/api/auth/reset-password', body({ token: token + 'x' }))).status, 400);
  assert.equal((await api.call('POST', '/api/auth/reset-password', body({ email: 'other@example.com' }))).status, 400);
  assert.equal((await api.call('POST', '/api/auth/reset-password', body({ password: '123' }))).status, 400);

  // force expiry
  const user = await store.getUserByEmail('alice@example.com');
  const rec = await store.getResetToken(user.id);
  await store.setResetToken(user.id, rec.tokenHash, Date.now() - 1000);
  assert.equal((await api.call('POST', '/api/auth/reset-password', body())).status, 400);
});

test('requesting a new link invalidates the previous one', async t => {
  const api = await resetServer(); t.after(api.close);
  await api.call('POST', '/api/auth/register', { body: alice });
  await api.call('POST', '/api/auth/forgot-password', { body: { email: 'alice@example.com' } });
  await api.call('POST', '/api/auth/forgot-password', { body: { email: 'alice@example.com' } });
  const [first, second] = api.sent.map(m => tokenFromLink(m.link));
  const tryReset = tok => api.call('POST', '/api/auth/reset-password', { body: { email: 'alice@example.com', token: tok, password: 'brand-new-1' } });
  assert.equal((await tryReset(first)).status, 400);
  assert.equal((await tryReset(second)).status, 200);
});

test('reset tokens are stored hashed, never in plain text', async t => {
  const store = memoryStore();
  const api = await resetServer({ store }); t.after(api.close);
  await api.call('POST', '/api/auth/register', { body: alice });
  await api.call('POST', '/api/auth/forgot-password', { body: { email: 'alice@example.com' } });
  const token = tokenFromLink(api.sent[0].link);
  const user = await store.getUserByEmail('alice@example.com');
  assert.notEqual((await store.getResetToken(user.id)).tokenHash, token);
});

test('an email-sending failure does not reveal anything and leaves no usable token', async t => {
  const store = memoryStore();
  const api = await startServerWithMailer({ env: RESET_ENV, store, sendResetEmail: async () => { throw new Error('SMTP down'); } });
  t.after(api.close);
  await api.call('POST', '/api/auth/register', { body: alice });
  const res = await api.call('POST', '/api/auth/forgot-password', { body: { email: 'alice@example.com' } });
  assert.equal(res.status, 200);
  assert.equal(await store.getResetToken((await store.getUserByEmail('alice@example.com')).id), null);
});

test('forgot-password is throttled per email', async t => {
  const api = await resetServer(); t.after(api.close);
  await api.call('POST', '/api/auth/register', { body: alice });
  for (let i = 0; i < 6; i++) await api.call('POST', '/api/auth/forgot-password', { body: { email: 'alice@example.com' } });
  assert.equal(api.sent.length, 3);                       // 4th+ request sends nothing
});

test('CORS: pages opened from file:// or Live Server may call the API in development, strangers may not', async t => {
  const handle = createAuthApi({ store: memoryStore(), env: { NODE_ENV: 'development' } });
  const prod = createAuthApi({ store: memoryStore(), env: { NODE_ENV: 'production' } });
  const mk = h => http.createServer(async (req, res) => { if (!(await h(req, res))) { res.writeHead(404); res.end(); } });
  const dev = mk(handle), live = mk(prod);
  await Promise.all([dev, live].map(sv => new Promise(r => sv.listen(0, '127.0.0.1', r))));
  t.after(() => { dev.close(); live.close(); });
  const preflight = (sv, origin) => fetch(`http://127.0.0.1:${sv.address().port}/api/auth/register`, {
    method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } });

  for (const origin of ['null', 'http://localhost:5500', 'http://127.0.0.1:3000']) {
    const r = await preflight(dev, origin);
    assert.equal(r.status, 204, origin);
    assert.equal(r.headers.get('access-control-allow-origin'), origin);
  }
  assert.equal((await preflight(dev, 'https://evil.example')).status, 403);
  assert.equal((await preflight(live, 'null')).status, 403);           // never in production
});
