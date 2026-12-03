/**
 * StudyFlow — API handler (auth + user data)
 *
 * createAuthApi({ store, verifyGoogleCredential }) returns an async
 * (req, res) => boolean function. It returns true when it handled the request
 * (any path under /api/), false otherwise, so server.js can fall through to
 * static files. The same handler is used by server.js (local JSON store) and
 * by api/[...path].js on Vercel (PostgreSQL store).
 *
 * Store interface (all async):
 *   getUserByEmail(email), getUserById(id), getUserByGoogleSub(sub)
 *   createUser(user), updateUser(id, patch), saveUserData(id, data)
 *   createSession(tokenHash, userId, expiresAt), getSession(tokenHash)
 *   deleteSession(tokenHash)
 */

const crypto = require('crypto');
const mailer = require('./mailer');

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 15 * 60 * 1000;      // reset links expire after 15 minutes
const MAX_BODY_BYTES = 1024 * 1024;       // request body cap
const MAX_DATA_BYTES = 900 * 1024;        // saved study data cap
const DATA_KEYS = ['profile', 'goals', 'tasks', 'sessions', 'reminders',
  'streak', 'lastActiveDate', 'currentFilter', 'currentPlannerTab'];
const ARRAY_KEYS = ['goals', 'tasks', 'sessions', 'reminders'];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- helpers ----------

function sendJson(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers
  });
  res.end(payload);
}

async function readJson(req) {
  // Vercel pre-parses JSON bodies into req.body
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      try { return JSON.parse(req.body); } catch { throw new HttpError(400, 'Invalid JSON body.'); }
    }
    if (Buffer.isBuffer(req.body)) {
      try { return JSON.parse(req.body.toString('utf-8')); } catch { throw new HttpError(400, 'Invalid JSON body.'); }
    }
    return req.body;
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request body is too large.');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf-8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON body.');
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// Used so "unknown email" costs the same time as "wrong password"
const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString('hex'));

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');
const newId = () => crypto.randomUUID();

function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function cleanText(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    type: user.type || 'college',
    institution: user.institution || ''
  };
}

function sanitizeData(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'Study data must be a JSON object.');
  }
  const data = {};
  for (const key of DATA_KEYS) {
    if (input[key] === undefined) continue;
    if (ARRAY_KEYS.includes(key) && !Array.isArray(input[key])) {
      throw new HttpError(400, `"${key}" must be a list.`);
    }
    data[key] = input[key];
  }
  if (Buffer.byteLength(JSON.stringify(data)) > MAX_DATA_BYTES) {
    throw new HttpError(413, 'Study data is too large to save.');
  }
  return data;
}

// ---------- simple in-memory login throttle (per process) ----------
function createLimiter({ max, windowMs }) {
  const hits = new Map();
  return {
    check(key) {
      const now = Date.now();
      const entry = hits.get(key);
      if (!entry || entry.reset < now) return true;
      return entry.count < max;
    },
    fail(key) {
      const now = Date.now();
      const entry = hits.get(key);
      if (!entry || entry.reset < now) hits.set(key, { count: 1, reset: now + windowMs });
      else entry.count += 1;
      if (hits.size > 5000) {
        for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
      }
    },
    clear(key) { hits.delete(key); }
  };
}

// ---------- factory ----------

function createAuthApi({
  store,
  verifyGoogleCredential,
  env = process.env,
  // Injectable so tests never send real email. Receives { to, name, link }.
  sendResetEmail = ({ to, name, link }) => mailer.sendPasswordResetEmail({ to, name, link, env, minutes: RESET_TTL_MS / 60000 })
} = {}) {
  if (!store) throw new Error('createAuthApi requires a store');
  const loginLimiter = createLimiter({ max: 8, windowMs: 15 * 60 * 1000 });
  const forgotIpLimiter = createLimiter({ max: 10, windowMs: 60 * 60 * 1000 });
  const forgotEmailLimiter = createLimiter({ max: 3, windowMs: 60 * 60 * 1000 });
  const resetLimiter = createLimiter({ max: 10, windowMs: 15 * 60 * 1000 });

  function clientIp(req) {
    // Behind Vercel's proxy the socket address is the proxy, so use its forwarded client IP
    const forwarded = env.VERCEL ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
    return forwarded || req.socket?.remoteAddress || 'unknown';
  }

  async function startSession(user) {
    const token = newToken();
    await store.createSession(sha256(token), user.id, Date.now() + SESSION_TTL_MS);
    return token;
  }

  async function authenticate(req) {
    const header = req.headers['authorization'] || '';
    const match = header.match(/^Bearer\s+(\S+)$/i);
    if (!match) throw new HttpError(401, 'Please log in to continue.');
    const tokenHash = sha256(match[1]);
    const session = await store.getSession(tokenHash);
    if (!session || Number(session.expiresAt) < Date.now()) {
      if (session) await store.deleteSession(tokenHash);
      throw new HttpError(401, 'Your session has expired. Please log in again.');
    }
    const user = await store.getUserById(session.userId);
    if (!user) throw new HttpError(401, 'Account not found. Please log in again.');
    return { user, tokenHash };
  }

  function applyCors(req, res) {
    // Same-origin in production. In development allow Live Server etc.
    if (env.NODE_ENV === 'production') return false;
    const origin = req.headers.origin;
    // "null" is what browsers send for a page opened straight from disk (file://)
    if (!origin || (origin !== 'null' && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) return false;
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    return true;
  }

  const routes = {
    'GET /api/config': async () => ({
      status: 200,
      body: { googleClientId: env.GOOGLE_CLIENT_ID || '' }
    }),

    'POST /api/auth/register': async req => {
      const body = await readJson(req);
      const name = cleanText(body.name, 80);
      const email = normalizeEmail(body.email);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!name) throw new HttpError(400, 'Please enter your full name.');
      if (!email) throw new HttpError(400, 'Please enter a valid email address.');
      if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters long.');
      if (password.length > 128) throw new HttpError(400, 'Password is too long.');

      if (await store.getUserByEmail(email)) {
        throw new HttpError(409, 'An account with this email already exists. Please log in.');
      }
      const user = {
        id: newId(),
        name,
        email,
        passwordHash: hashPassword(password),
        googleSub: null,
        type: body.type === 'school' ? 'school' : 'college',
        institution: cleanText(body.institution, 120),
        data: null,
        createdAt: new Date().toISOString()
      };
      try {
        await store.createUser(user);
      } catch (error) {
        if (error && error.code === 'DUPLICATE_EMAIL') {
          throw new HttpError(409, 'An account with this email already exists. Please log in.');
        }
        throw error;
      }
      const token = await startSession(user);
      return { status: 201, body: { token, user: publicUser(user), data: null } };
    },

    'POST /api/auth/login': async (req) => {
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      const password = typeof body.password === 'string' ? body.password : '';
      const ip = clientIp(req);
      const key = `${ip}|${email || ''}`;
      if (!loginLimiter.check(key)) {
        throw new HttpError(429, 'Too many login attempts. Please wait a few minutes and try again.');
      }

      const user = email ? await store.getUserByEmail(email) : null;
      // Run a hash comparison either way so timing doesn't reveal which emails exist
      const ok = verifyPassword(password, user?.passwordHash || DUMMY_HASH) && !!user?.passwordHash;
      if (!ok) {
        loginLimiter.fail(key);
        throw new HttpError(401, 'Incorrect email or password.');
      }
      loginLimiter.clear(key);
      const token = await startSession(user);
      return { status: 200, body: { token, user: publicUser(user), data: user.data || null } };
    },

    'POST /api/auth/forgot-password': async req => {
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      if (!email) throw new HttpError(400, 'Please enter a valid email address.');
      if (!mailer.isMailConfigured(env)) {
        throw new HttpError(503, 'Password reset email is not configured on this server yet.');
      }
      const ip = clientIp(req);
      if (!forgotIpLimiter.check(ip)) {
        throw new HttpError(429, 'Too many reset requests. Please try again later.');
      }
      forgotIpLimiter.fail(ip);

      // Same answer whether or not the account exists, so emails can't be discovered
      const generic = { message: 'If an account exists for that email, a password reset link has been sent.' };
      if (!forgotEmailLimiter.check(email)) return { status: 200, body: generic };
      forgotEmailLimiter.fail(email);

      const user = await store.getUserByEmail(email);
      if (!user) return { status: 200, body: generic };

      const token = newToken();
      await store.setResetToken(user.id, sha256(token), Date.now() + RESET_TTL_MS);
      try {
        await sendResetEmail({ to: user.email, name: user.name, link: mailer.buildResetLink(env, user.email, token) });
      } catch (error) {
        // Don't tell the visitor (that would reveal the account exists); fix it from the server log
        console.error('Could not send password reset email:', error.message);
        await store.clearResetToken(user.id);
      }
      return { status: 200, body: generic };
    },

    'POST /api/auth/reset-password': async req => {
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      const token = typeof body.token === 'string' ? body.token : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters long.');
      if (password.length > 128) throw new HttpError(400, 'Password is too long.');

      const ip = clientIp(req);
      if (!resetLimiter.check(ip)) {
        throw new HttpError(429, 'Too many attempts. Please request a new reset link later.');
      }
      const invalid = () => {
        resetLimiter.fail(ip);
        return new HttpError(400, 'This reset link is invalid or has expired. Please request a new one.');
      };
      if (!email || !token) throw invalid();

      const user = await store.getUserByEmail(email);
      const record = user ? await store.getResetToken(user.id) : null;
      if (!record || record.expiresAt < Date.now()) {
        if (record) await store.clearResetToken(user.id);
        throw invalid();
      }
      const given = Buffer.from(sha256(token), 'hex');
      const wanted = Buffer.from(record.tokenHash, 'hex');
      if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) throw invalid();

      await store.updatePassword(user.id, hashPassword(password));
      await store.clearResetToken(user.id);           // single use
      await store.deleteSessionsForUser(user.id);     // log out every device
      return { status: 200, body: { ok: true } };
    },

    'POST /api/auth/google': async req => {
      if (!env.GOOGLE_CLIENT_ID || typeof verifyGoogleCredential !== 'function') {
        throw new HttpError(503, 'Google sign-in is not configured on this server.');
      }
      const body = await readJson(req);
      if (typeof body.credential !== 'string' || !body.credential) {
        throw new HttpError(400, 'Missing Google credential.');
      }
      let profile;
      try {
        profile = await verifyGoogleCredential(body.credential);
      } catch (error) {
        throw new HttpError(error.status || 401, error.status ? error.message : 'Google sign-in could not be verified.');
      }
      const email = normalizeEmail(profile.email);
      if (!email) throw new HttpError(401, 'Google account has no usable email.');

      let user = (await store.getUserByGoogleSub(profile.sub)) || (await store.getUserByEmail(email));
      if (!user) {
        user = {
          id: newId(),
          name: cleanText(profile.name || email.split('@')[0], 80),
          email,
          passwordHash: null,
          googleSub: profile.sub,
          type: 'college',
          institution: '',
          data: null,
          createdAt: new Date().toISOString()
        };
        await store.createUser(user);
      } else if (!user.googleSub) {
        await store.updateUser(user.id, { googleSub: profile.sub });
        user.googleSub = profile.sub;
      }
      const token = await startSession(user);
      return { status: 200, body: { token, user: publicUser(user), data: user.data || null } };
    },

    'POST /api/auth/logout': async req => {
      const { tokenHash } = await authenticate(req);
      await store.deleteSession(tokenHash);
      return { status: 200, body: { ok: true } };
    },

    'GET /api/user/me': async req => {
      const { user } = await authenticate(req);
      return { status: 200, body: { user: publicUser(user), data: user.data || null } };
    },

    'PUT /api/user/data': async req => {
      const { user } = await authenticate(req);
      const data = sanitizeData(await readJson(req));
      await store.saveUserData(user.id, data);
      return { status: 200, body: { ok: true } };
    }
  };

  return async function handleApi(req, res) {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '');
    } catch {
      return false;
    }
    if (pathname !== '/api' && !pathname.startsWith('/api/')) return false;

    // Development only: show each API call in the terminal so you can see requests arriving
    if (env.NODE_ENV !== 'production' && env.NODE_ENV !== 'test' && !env.VERCEL) {
      const started = Date.now();
      res.on('finish', () => console.log(`[api] ${req.method} ${pathname} -> ${res.statusCode} (${Date.now() - started} ms)`));
    }

    try {
      const corsOn = applyCors(req, res);
      if (req.method === 'OPTIONS') {
        res.writeHead(corsOn ? 204 : 403);
        res.end();
        return true;
      }
      const route = routes[`${req.method} ${pathname}`];
      if (!route) {
        const known = Object.keys(routes).some(k => k.endsWith(` ${pathname}`));
        throw new HttpError(known ? 405 : 404, known ? 'Method not allowed.' : 'API route not found.');
      }
      const { status, body } = await route(req);
      sendJson(res, status, body);
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.message });
      } else {
        console.error('API error:', error);
        sendJson(res, 500, { error: 'Something went wrong on the server. Please try again.' });
      }
    }
    return true;
  };
}

module.exports = { createAuthApi, HttpError, hashPassword, verifyPassword };
