/**
 * Vercel serverless entry for every /api/* route.
 * Needs DATABASE_URL (and optionally GOOGLE_CLIENT_ID) in Vercel env vars.
 */
const { Pool } = require('pg');
const { createAuthApi } = require('../lib/auth-api');
const { createPgStore } = require('../lib/pg-store');
const { verifyGoogleCredential } = require('../lib/google-auth');

let handler;

function getHandler() {
  if (!handler) {
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 1,                      // one connection per serverless instance
      idleTimeoutMillis: 10000
    });
    handler = createAuthApi({ store: createPgStore(pool), verifyGoogleCredential });
  }
  return handler;
}

module.exports = async (req, res) => {
  if (!process.env.DATABASE_URL) {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      error: 'Server is not configured: DATABASE_URL is missing. Add it in the Vercel project settings and redeploy.'
    }));
  }
  const handled = await getHandler()(req, res);
  if (!handled) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'API route not found.' }));
  }
};
