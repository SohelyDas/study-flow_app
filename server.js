/**
 * StudyFlow — Backend Server
 * Local Node.js server for authentication, data persistence, and static files.
 * Run with: npm start
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { createAuthApi } = require('./lib/auth-api');
const { createJsonStore } = require('./lib/json-store');
const { Pool } = require('pg');
const { createPgStore } = require('./lib/pg-store');
const { verifyGoogleCredential } = require('./lib/google-auth');

const ENV_PATH = path.join(__dirname, '.env');
if (fs.existsSync(ENV_PATH)) {
  for (const line of fs.readFileSync(ENV_PATH, 'utf-8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)?\s*$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    let value = (match[2] || '').trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'database.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

if (!fs.existsSync(DB_PATH)) {
  fs.writeFileSync(DB_PATH, JSON.stringify({ users: [], sessions: {} }, null, 2), 'utf-8');
}

function readDB() {
  try {
    return JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
  } catch (error) {
    console.error('Error reading database:', error);
    return { users: [], sessions: {} };
  }
}

function writeDB(data) {
  try {
    fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch (error) {
    console.error('Error writing database:', error);
    return false;
  }
}

let store;

if (process.env.DATABASE_URL) {
  console.log('Using Neon PostgreSQL database');

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });

  store = createPgStore(pool);
} else {
  console.log('Using local JSON database');

  store = createJsonStore({ readDB, writeDB });
}

const handleApi = createAuthApi({
  store,
  verifyGoogleCredential
});

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf'
};

// ONLY these files/folders are public. Everything else (server.js, lib/, data/,
// node_modules/, package.json, README.md, .env ...) is never sent to browsers.
// Add a new frontend file here (or put it inside assets/) to make it public.
const PUBLIC_FILES = new Set([
  '/index.html',
  '/app.js',
  '/style.css',
  '/italic-sweep-scroll-text.js',
  '/italic-sweep-scroll-text.css',
  '/favicon.ico'
]);
const PUBLIC_DIRS = ['/assets/'];

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY'
};

function sendText(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
  res.end(message);
}

function isPublicPath(pathname) {
  return PUBLIC_FILES.has(pathname) || PUBLIC_DIRS.some(dir => pathname.startsWith(dir));
}

const server = http.createServer(async (req, res) => {
  try {
    if (await handleApi(req, res)) return;
  } catch (error) {
    console.error('Unhandled API error:', error);
    return sendText(res, 500, 'Server Error');
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendText(res, 405, 'Method Not Allowed');
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch (error) {
    return sendText(res, 400, 'Invalid request path');
  }
  if (pathname.includes('\0') || pathname.includes('..')) {
    return sendText(res, 400, 'Invalid request path');
  }

  // Never serve dotfiles/folders (.env, .git ...), except /.well-known
  if (pathname.split('/').some(seg => seg.startsWith('.') && seg !== '.well-known')) {
    return sendText(res, 404, 'Not Found');
  }

  if (pathname === '/') pathname = '/index.html';

  let filePath;
  if (isPublicPath(pathname)) {
    filePath = path.resolve(__dirname, `.${pathname}`);
    if (!filePath.startsWith(`${__dirname}${path.sep}`)) return sendText(res, 403, 'Access Denied');
  } else if (!path.extname(pathname)) {
    // Extension-less URLs (deep links): single-page app fallback
    filePath = path.join(__dirname, 'index.html');
  } else {
    return sendText(res, 404, 'Not Found');
  }

  fs.readFile(filePath, (readError, content) => {
    if (readError) return sendText(res, readError.code === 'ENOENT' ? 404 : 500, 'Not Found');
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      ...SECURITY_HEADERS
    });
    res.end(req.method === 'HEAD' ? undefined : content);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('=======================================================');
  console.log('StudyFlow server is running');
  console.log(`Web application: http://localhost:${PORT}`);
  console.log(`Database file:   ${DB_PATH}`);
  console.log(`Google sign-in:  ${process.env.GOOGLE_CLIENT_ID ? 'configured' : 'not configured (email login only)'}`);
  console.log('=======================================================');
});
