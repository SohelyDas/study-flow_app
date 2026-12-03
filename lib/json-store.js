/**
 * Local development store backed by data/database.json.
 * Every method reads and writes synchronously with no `await` in between, so
 * concurrent requests in one Node process cannot interleave and lose updates.
 * Do NOT use this on Vercel: its filesystem is read-only/ephemeral.
 */
function createJsonStore({ readDB, writeDB }) {
  function load() {
    const db = readDB() || {};
    if (!Array.isArray(db.users)) db.users = [];
    if (!db.sessions || typeof db.sessions !== 'object') db.sessions = {};
    return db;
  }
  function save(db) {
    if (!writeDB(db)) throw new Error('Could not write the local database file.');
  }

  return {
    async getUserByEmail(email) {
      return load().users.find(u => u.email === email) || null;
    },
    async getUserById(id) {
      return load().users.find(u => u.id === id) || null;
    },
    async getUserByGoogleSub(sub) {
      return sub ? load().users.find(u => u.googleSub === sub) || null : null;
    },
    async createUser(user) {
      const db = load();
      if (db.users.some(u => u.email === user.email)) {
        const err = new Error('duplicate email');
        err.code = 'DUPLICATE_EMAIL';
        throw err;
      }
      db.users.push(user);
      save(db);
    },
    async updateUser(id, patch) {
      const db = load();
      const user = db.users.find(u => u.id === id);
      if (!user) return;
      Object.assign(user, patch);
      save(db);
    },
    async saveUserData(id, data) {
      const db = load();
      const user = db.users.find(u => u.id === id);
      if (!user) return;
      user.data = data;
      save(db);
    },
    async setResetToken(userId, tokenHash, expiresAt) {
      const db = load();
      const user = db.users.find(u => u.id === userId);
      if (!user) return;
      user.resetTokenHash = tokenHash;
      user.resetExpires = expiresAt;
      save(db);
    },
    async getResetToken(userId) {
      const user = load().users.find(u => u.id === userId);
      return user && user.resetTokenHash
        ? { tokenHash: user.resetTokenHash, expiresAt: Number(user.resetExpires) }
        : null;
    },
    async clearResetToken(userId) {
      const db = load();
      const user = db.users.find(u => u.id === userId);
      if (!user) return;
      delete user.resetTokenHash;
      delete user.resetExpires;
      save(db);
    },
    async updatePassword(userId, passwordHash) {
      const db = load();
      const user = db.users.find(u => u.id === userId);
      if (!user) return;
      user.passwordHash = passwordHash;
      save(db);
    },
    async deleteSessionsForUser(userId) {
      const db = load();
      for (const [key, s] of Object.entries(db.sessions)) {
        if (s.userId === userId) delete db.sessions[key];
      }
      save(db);
    },
    async createSession(tokenHash, userId, expiresAt) {
      const db = load();
      const now = Date.now();
      for (const [key, s] of Object.entries(db.sessions)) {
        if (s.expiresAt < now) delete db.sessions[key]; // purge expired
      }
      db.sessions[tokenHash] = { userId, expiresAt };
      save(db);
    },
    async getSession(tokenHash) {
      return load().sessions[tokenHash] || null;
    },
    async deleteSession(tokenHash) {
      const db = load();
      delete db.sessions[tokenHash];
      save(db);
    }
  };
}

module.exports = { createJsonStore };
