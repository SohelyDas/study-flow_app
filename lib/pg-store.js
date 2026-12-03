/**
 * Production store (PostgreSQL, e.g. Neon). Tables are created on first use.
 * Pass any object with .query(text, params) (a pg Pool or Client).
 */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    password_hash TEXT,
    google_sub    TEXT UNIQUE,
    type          TEXT NOT NULL DEFAULT 'college',
    institution   TEXT NOT NULL DEFAULT '',
    data          JSONB,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
  CREATE TABLE IF NOT EXISTS password_resets (
    user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL,
    expires_at BIGINT NOT NULL
  );
`;

function rowToUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.password_hash,
    googleSub: row.google_sub,
    type: row.type,
    institution: row.institution,
    data: row.data || null,
    createdAt: row.created_at
  };
}

function createPgStore(pool) {
  let ready;
  const ensureSchema = () => (ready ||= pool.query(SCHEMA).catch(err => { ready = null; throw err; }));
  const q = async (text, params) => { await ensureSchema(); return pool.query(text, params); };

  return {
    async getUserByEmail(email) {
      return rowToUser((await q('SELECT * FROM users WHERE email = $1', [email])).rows[0]);
    },
    async getUserById(id) {
      return rowToUser((await q('SELECT * FROM users WHERE id = $1', [id])).rows[0]);
    },
    async getUserByGoogleSub(sub) {
      if (!sub) return null;
      return rowToUser((await q('SELECT * FROM users WHERE google_sub = $1', [sub])).rows[0]);
    },
    async createUser(u) {
      try {
        await q(
          `INSERT INTO users (id, email, name, password_hash, google_sub, type, institution, data)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [u.id, u.email, u.name, u.passwordHash, u.googleSub, u.type, u.institution,
            u.data ? JSON.stringify(u.data) : null]
        );
      } catch (err) {
        if (err.code === '23505') {
          const dup = new Error('duplicate email');
          dup.code = 'DUPLICATE_EMAIL';
          throw dup;
        }
        throw err;
      }
    },
    async updateUser(id, patch) {
      if (patch.googleSub !== undefined) {
        await q('UPDATE users SET google_sub = $2 WHERE id = $1', [id, patch.googleSub]);
      }
    },
    async saveUserData(id, data) {
      await q('UPDATE users SET data = $2 WHERE id = $1', [id, JSON.stringify(data)]);
    },
    async setResetToken(userId, tokenHash, expiresAt) {
      await q('DELETE FROM password_resets WHERE user_id = $1', [userId]);
      await q('INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1,$2,$3)',
        [userId, tokenHash, expiresAt]);
    },
    async getResetToken(userId) {
      const row = (await q('SELECT token_hash, expires_at FROM password_resets WHERE user_id = $1', [userId])).rows[0];
      return row ? { tokenHash: row.token_hash, expiresAt: Number(row.expires_at) } : null;
    },
    async clearResetToken(userId) {
      await q('DELETE FROM password_resets WHERE user_id = $1', [userId]);
    },
    async updatePassword(userId, passwordHash) {
      await q('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, passwordHash]);
    },
    async deleteSessionsForUser(userId) {
      await q('DELETE FROM sessions WHERE user_id = $1', [userId]);
    },
    async createSession(tokenHash, userId, expiresAt) {
      await q('DELETE FROM sessions WHERE expires_at < $1', [Date.now()]);
      await q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)',
        [tokenHash, userId, expiresAt]);
    },
    async getSession(tokenHash) {
      const row = (await q('SELECT user_id, expires_at FROM sessions WHERE token_hash = $1', [tokenHash])).rows[0];
      return row ? { userId: row.user_id, expiresAt: Number(row.expires_at) } : null;
    },
    async deleteSession(tokenHash) {
      await q('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
    }
  };
}

module.exports = { createPgStore, SCHEMA };
