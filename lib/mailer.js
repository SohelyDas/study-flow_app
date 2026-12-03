/**
 * Password-reset email via SMTP (nodemailer).
 * Configured entirely from environment variables:
 *   APP_URL, SMTP_HOST, SMTP_PORT (default 587), SMTP_USER, SMTP_PASS, SMTP_FROM
 * nodemailer is loaded lazily so the rest of the API works even if it is absent.
 */
const escapeHtml = value => String(value).replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function isMailConfigured(env = process.env) {
  return !!(env.APP_URL && env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && env.SMTP_FROM);
}

let cached = { key: '', transporter: null };
function getTransporter(env) {
  const key = [env.SMTP_HOST, env.SMTP_PORT, env.SMTP_USER, env.SMTP_PASS].join('|');
  if (cached.key !== key) {
    const nodemailer = require('nodemailer');
    const port = Number(env.SMTP_PORT) || 587;
    cached = {
      key,
      transporter: nodemailer.createTransport({
        host: env.SMTP_HOST,
        port,
        secure: port === 465,                 // 465 = implicit TLS, 587 = STARTTLS
        auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000
      })
    };
  }
  return cached.transporter;
}

function buildResetLink(env, email, token) {
  const base = String(env.APP_URL).replace(/\/+$/, '');
  return `${base}/?reset_token=${encodeURIComponent(token)}&email=${encodeURIComponent(email)}`;
}

async function sendPasswordResetEmail({ to, name, link, env = process.env, minutes = 15 }) {
  const safeName = escapeHtml(name || 'there');
  await getTransporter(env).sendMail({
    from: env.SMTP_FROM,
    to,
    subject: 'Reset your StudyFlow password',
    text:
`Hi ${name || 'there'},

Use this link to choose a new StudyFlow password. It works once and expires in ${minutes} minutes:

${link}

If you did not ask for this, you can ignore this email; your password will not change.`,
    html:
`<p>Hi ${safeName},</p>
<p>Use the button below to choose a new StudyFlow password. The link works once and expires in ${minutes} minutes.</p>
<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#4f46e5;color:#fff;border-radius:8px;text-decoration:none">Reset password</a></p>
<p>If the button doesn't work, copy this address into your browser:<br>${escapeHtml(link)}</p>
<p>If you did not ask for this, you can ignore this email; your password will not change.</p>`
  });
}

module.exports = { isMailConfigured, buildResetLink, sendPasswordResetEmail };
