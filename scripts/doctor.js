/**
 * StudyFlow doctor — run with:  npm run doctor
 * Finds out why "Could not connect to StudyFlow" appears. Uses only Node built-ins.
 */
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let failures = 0;
const pass = msg => console.log(`  PASS  ${msg}`);
const warn = msg => console.log(`  WARN  ${msg}`);
const fail = (msg, fix) => { failures++; console.log(`  FAIL  ${msg}`); if (fix) console.log(`        FIX: ${fix}`); };
const get = (port, urlPath, headers = {}, method = 'GET') => new Promise(resolve => {
  const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers, timeout: 4000 }, res => {
    let body = ''; res.on('data', c => body += c); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', e => resolve({ error: e.code || e.message })); req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); }); req.end();
});

function readPort() {
  let port = process.env.PORT;
  const envFile = path.join(ROOT, '.env');
  if (!port && fs.existsSync(envFile)) {
    const m = fs.readFileSync(envFile, 'utf8').split(/\r?\n/).map(l => l.match(/^\s*PORT\s*=\s*["']?(\d+)["']?\s*$/)).find(Boolean);
    if (m) port = m[1];
  }
  return Number(port) || 3000;
}

(async () => {
  console.log(`\nStudyFlow doctor — checking ${ROOT}\n`);

  // 1. Node version
  const major = Number(process.versions.node.split('.')[0]);
  major >= 20 ? pass(`Node ${process.versions.node}`) : fail(`Node ${process.versions.node} is too old`, 'Install Node 20 or newer from nodejs.org, then run npm install again.');

  // 2. Files in the right place
  const required = ['server.js', 'index.html', 'app.js', 'style.css', 'lib/auth-api.js', 'lib/json-store.js', 'lib/google-auth.js', 'lib/mailer.js', 'lib/pg-store.js'];
  const missing = required.filter(f => !fs.existsSync(path.join(ROOT, f)));
  if (missing.length) {
    fail(`Missing files: ${missing.join(', ')}`, 'Copy these from studyflow-complete.zip into this folder (next to server.js).');
    const nested = fs.readdirSync(ROOT).filter(n => fs.existsSync(path.join(ROOT, n, 'lib', 'auth-api.js')));
    if (nested.length) fail(`The backend files are in a sub-folder: "${nested[0]}/"`, `Move everything inside "${nested[0]}/" up one level so lib/ sits next to server.js.`);
  } else pass('All app and backend files are present');

  // 3. Dependencies
  fs.existsSync(path.join(ROOT, 'node_modules', 'pg')) && fs.existsSync(path.join(ROOT, 'node_modules', 'nodemailer'))
    ? pass('Dependencies installed (pg, nodemailer)')
    : fail('Dependencies are not installed', 'Run: npm install');

  // 4. Backend modules load
  if (!missing.length) {
    try { require(path.join(ROOT, 'lib/auth-api')); require(path.join(ROOT, 'lib/json-store')); require(path.join(ROOT, 'lib/google-auth')); pass('Backend modules load without errors'); }
    catch (e) { fail(`Backend code fails to load: ${e.message.split('\n')[0]}`, 'Fix the error above (usually a missing file or a typo), then run this again.'); }
  }

  // 5. .env
  const envFile = path.join(ROOT, '.env');
  if (fs.existsSync(envFile)) pass('.env found'); else warn('.env not found (fine: defaults to port 3000, email login only)');
  if (fs.existsSync(path.join(ROOT, '.env.txt'))) fail('Found ".env.txt" (Windows hid the real extension)', 'Rename it to exactly ".env".');

  const port = readPort();
  console.log(`\n  Using port ${port}\n`);
  if (failures) return finish();

  // 6. Is something already on that port?
  const busy = await new Promise(resolve => { const s = net.createServer(); s.once('error', e => resolve(e.code === 'EADDRINUSE')); s.once('listening', () => s.close(() => resolve(false))); s.listen(port); });
  let runningPort = port, child = null;
  if (busy) {
    const probe = await get(port, '/api/config');
    if (probe.status === 200 && /googleClientId/.test(probe.body || '')) {
      pass(`StudyFlow is already running on port ${port}`);
    } else {
      fail(`Port ${port} is used by another program (not StudyFlow)`, `Close that program, or put PORT=3001 in .env and open http://localhost:3001`);
      return finish();
    }
  } else {
    // 7. Start a temporary copy and test it
    child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d);
    await new Promise(r => setTimeout(r, 1500));
    if (child.exitCode !== null) { fail('server.js crashed on start', 'Error was:\n' + out.split('\n').filter(Boolean).slice(0, 6).map(l => '          ' + l).join('\n')); return finish(); }
    pass('server.js starts');
  }

  // 8. The checks that match what the browser does
  const cfg = await get(runningPort, '/api/config');
  cfg.status === 200 ? pass(`API answers:  GET http://localhost:${runningPort}/api/config`) : fail(`API did not answer (${cfg.status || cfg.error})`);
  const page = await get(runningPort, '/');
  page.status === 200 && /StudyFlow/.test(page.body) ? pass('Website is served') : fail(`Website not served (${page.status || page.error})`);
  const pre = await get(runningPort, '/api/auth/register', { Origin: 'null', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }, 'OPTIONS');
  pre.status === 204 ? pass('Works even if index.html is opened by double-click (file://)') : warn(`file:// pages are blocked (preflight ${pre.status}); open http://localhost:${runningPort} instead`);
  const leak = await get(runningPort, '/data/database.json');
  leak.status === 404 ? pass('Private files are not downloadable') : fail('Private files are exposed!', 'Use the server.js from this project.');

  if (child) child.kill();
  finish(runningPort);

  function finish(p) {
    console.log(failures
      ? `\n  ${failures} problem(s) found. Fix the FAIL lines above, then run "npm run doctor" again.\n`
      : `\n  Everything is fine. Start the app with:  npm start\n  then open:  http://localhost:${p || port}   (not the index.html file itself)\n`);
    if (child) child.kill();
    process.exit(failures ? 1 : 0);
  }
})();
