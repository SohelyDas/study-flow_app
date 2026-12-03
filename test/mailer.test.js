// Exercises the REAL nodemailer/SMTP code path against a tiny local fake SMTP server.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { sendPasswordResetEmail, buildResetLink, isMailConfigured } = require('../lib/mailer');

function fakeSmtp() {
  const received = [];
  const server = net.createServer(socket => {
    let data = false, buf = '', current = '';
    socket.write('220 fake ESMTP\r\n');
    socket.on('data', chunk => {
      buf += chunk.toString();
      let idx;
      while ((idx = buf.indexOf('\r\n')) !== -1) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 2);
        if (data) {
          if (line === '.') { data = false; received.push(current); current = ''; socket.write('250 queued\r\n'); }
          else current += line + '\n';
          continue;
        }
        const cmd = line.toUpperCase();
        if (cmd.startsWith('EHLO')) socket.write('250-fake\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (cmd.startsWith('AUTH')) socket.write('235 ok\r\n');
        else if (cmd.startsWith('DATA')) { data = true; socket.write('354 go\r\n'); }
        else if (cmd.startsWith('QUIT')) { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('250 ok\r\n');
      }
    });
  });
  return new Promise(res => server.listen(0, '127.0.0.1', () => res({ server, received, port: server.address().port })));
}

test('isMailConfigured needs every variable', () => {
  const full = { APP_URL: 'a', SMTP_HOST: 'h', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM: 'f' };
  assert.equal(isMailConfigured(full), true);
  for (const key of Object.keys(full)) assert.equal(isMailConfigured({ ...full, [key]: '' }), false, key);
});

test('buildResetLink encodes the email and trims trailing slashes', () => {
  const link = buildResetLink({ APP_URL: 'https://x.app//' }, 'a+b@x.com', 't/k');
  assert.equal(link, 'https://x.app/?reset_token=t%2Fk&email=a%2Bb%40x.com');
});

test('sendPasswordResetEmail delivers a message through SMTP', async t => {
  const smtp = await fakeSmtp(); t.after(() => smtp.server.close());
  const env = { APP_URL: 'https://x.app', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM: 'StudyFlow <no-reply@x.app>' };
  await sendPasswordResetEmail({ to: 'stu@example.com', name: '<b>Eve</b>', link: 'https://x.app/?reset_token=abc&email=stu%40example.com', env });
  assert.equal(smtp.received.length, 1);
  // bodies are quoted-printable: undo soft line breaks and =XX escapes before matching
  const raw = smtp.received[0].replace(/=\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  assert.match(raw, /Subject: Reset your StudyFlow password/);
  assert.match(raw, /To: stu@example\.com/);
  assert.match(raw, /reset_token=abc/);
  assert.match(raw, /<p>Hi &lt;b&gt;Eve&lt;\/b&gt;,<\/p>/);   // name is HTML-escaped in the HTML part
  assert.doesNotMatch(raw, /<p>Hi <b>/);
});
