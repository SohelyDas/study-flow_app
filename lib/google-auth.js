/**
 * Verifies a Google Identity Services ID token (the "credential" from the
 * Sign in with Google button) using Google's tokeninfo endpoint, and checks it
 * was issued for OUR client id. Requires GOOGLE_CLIENT_ID.
 */
async function verifyGoogleCredential(credential) {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) {
    const err = new Error('Google sign-in is not configured on this server.');
    err.status = 503;
    throw err;
  }

  const response = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`,
    { signal: AbortSignal.timeout(8000) }
  );
  if (!response.ok) throw new Error('Google rejected the credential.');
  const p = await response.json();

  const issuerOk = p.iss === 'accounts.google.com' || p.iss === 'https://accounts.google.com';
  const verified = p.email_verified === true || p.email_verified === 'true';
  if (p.aud !== clientId) throw new Error('Credential was issued for a different app.');
  if (!issuerOk) throw new Error('Unexpected token issuer.');
  if (Number(p.exp) * 1000 < Date.now()) throw new Error('Credential expired.');
  if (!p.sub || !p.email || !verified) throw new Error('Google email is not verified.');

  return { sub: p.sub, email: p.email, name: p.name || '', picture: p.picture || '' };
}

module.exports = { verifyGoogleCredential };
