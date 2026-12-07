import { DatabaseSync } from 'node:sqlite';
import { blankData, updateWorkspace, view } from './workspace-state.mjs';
export { clientChange, clientProjection } from './workspace-state.mjs';
import { getAccess, normalizeEmail, randomToken, tokenHash } from './auth.mjs';

export function accountStore(file, adminEmail) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
  db.exec(
    'CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK (id=1), data TEXT NOT NULL, revision INTEGER NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS sessions (key TEXT PRIMARY KEY, email TEXT NOT NULL, subject TEXT NOT NULL, expires INTEGER NOT NULL, method TEXT NOT NULL DEFAULT \'google\');' +
    'CREATE TABLE IF NOT EXISTS flows (key TEXT PRIMARY KEY, nonce TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS email_links (key TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, client_id TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS credentials (email TEXT PRIMARY KEY, client_id TEXT UNIQUE NOT NULL, hash TEXT NOT NULL, must_change INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL);'
  );
  if (!db.prepare('PRAGMA table_info(sessions)').all().some(column => column.name === 'method')) {
    db.exec("ALTER TABLE sessions ADD COLUMN method TEXT NOT NULL DEFAULT 'google'");
  }
  db.prepare('INSERT OR IGNORE INTO workspace VALUES (1, ?, 0)').run(JSON.stringify(blankData));
  const snapshot = () => {
    const { data, revision } = db.prepare('SELECT data, revision FROM workspace WHERE id=1').get();
    return { data: JSON.parse(data), revision };
  };
  function permitted(identity, clients) {
    const access = getAccess(identity.email, clients, adminEmail);
    if (identity.method === 'email' || identity.method === 'password') return access?.role === 'client' ? access : null;
    if (access?.role !== 'client') return access;
    const member = clients.find(item => item.id === access.clientId);
    return !member.googleSubject || member.googleSubject === identity.subject ? access : null;
  }
  function getSession(token) {
    if (!token) return null;
    const identity = db.prepare('SELECT email, subject, method FROM sessions WHERE key=? AND expires>?').get(tokenHash(token), Date.now());
    const current = snapshot();
    let access = identity && permitted(identity, current.data.clients);
    if (access && identity.method === 'password') {
      // La sesión por contraseña solo vale mientras exista su credencial; si es temporal, queda limitada a cambiarla.
      const credential = db.prepare('SELECT must_change FROM credentials WHERE email=? AND client_id=?').get(access.email, access.clientId);
      access = credential ? (credential.must_change ? { ...access, passwordChange: true } : access) : null;
    }
    return access ? { ...current, access } : null;
  }
  function issueSession(identity, age, method) {
    const token = randomToken();
    db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO sessions (key,email,subject,expires,method) VALUES (?, ?, ?, ?, ?)')
      .run(tokenHash(token), identity.email, identity.subject, Date.now() + age * 1000, method);
    return token;
  }
  return {
    newFlow() {
      const flow = { state: randomToken(), nonce: randomToken(), verifier: randomToken() };
      db.prepare('DELETE FROM flows WHERE expires<=?').run(Date.now());
      db.prepare('INSERT INTO flows VALUES (?, ?, ?, ?)').run(tokenHash(flow.state), flow.nonce, flow.verifier, Date.now() + 600_000);
      return flow;
    },
    takeFlow(state) {
      if (!state) return null;
      return db.prepare('DELETE FROM flows WHERE key=? AND expires>? RETURNING nonce, verifier').get(tokenHash(state), Date.now()) || null;
    },
    signIn(identity, age) {
      const current = snapshot();
      const access = permitted(identity, current.data.clients);
      if (!access) return null;
      if (access.role === 'client') {
        const member = current.data.clients.find(item => item.id === access.clientId);
        if (!member.googleSubject) {
          member.googleSubject = identity.subject;
          db.prepare('UPDATE workspace SET data=?, revision=revision+1 WHERE id=1').run(JSON.stringify(current.data));
        }
      }
      return issueSession(identity, age, 'google');
    },
    issueEmail(email) {
      const access = getAccess(email, snapshot().data.clients, adminEmail);
      if (access?.role !== 'client') return null;
      const now = Date.now();
      db.prepare('DELETE FROM email_links WHERE expires<=?').run(now);
      const previous = db.prepare('SELECT created FROM email_links WHERE email=?').get(access.email);
      if (previous && now - previous.created < 60_000) return null;
      const token = randomToken();
      db.prepare('INSERT OR REPLACE INTO email_links VALUES (?, ?, ?, ?, ?)')
        .run(tokenHash(token), access.email, access.clientId, now, now + 900_000);
      return token;
    },
    discardEmail(token) {
      db.prepare('DELETE FROM email_links WHERE key=?').run(tokenHash(token));
    },
    useEmail(token, age) {
      const link = db.prepare('DELETE FROM email_links WHERE key=? AND expires>? RETURNING email, client_id')
        .get(tokenHash(token), Date.now());
      if (!link) return null;
      const access = getAccess(link.email, snapshot().data.clients, adminEmail);
      if (access?.role !== 'client' || access.clientId !== link.client_id) return null;
      return issueSession({ email: access.email, subject: access.clientId }, age, 'email');
    },
    signOut(token) {
      if (token) db.prepare('DELETE FROM sessions WHERE key=?').run(tokenHash(token));
    },
    read(token) {
      const session = getSession(token);
      if (session?.access.passwordChange) return { user: session.access, passwordChange: true, revision: session.revision };
      return session ? view(session) : null;
    },
    credential(email) {
      return db.prepare('SELECT email, client_id, hash, must_change, expires FROM credentials WHERE email=?').get(normalizeEmail(email)) || null;
    },
    saveCredential(clientId, email, hash, { mustChange = false, expires = 0 } = {}) {
      const access = getAccess(email, snapshot().data.clients, adminEmail);
      if (access?.role !== 'client' || access.clientId !== clientId) return false;
      db.prepare('DELETE FROM credentials WHERE client_id=? OR email=?').run(clientId, access.email);
      db.prepare('INSERT INTO credentials VALUES (?, ?, ?, ?, ?, ?)')
        .run(access.email, clientId, hash, mustChange ? 1 : 0, expires, Date.now());
      db.prepare("DELETE FROM sessions WHERE email=? AND method='password'").run(access.email);
      return true;
    },
    issuePassword(email, age) {
      const access = getAccess(email, snapshot().data.clients, adminEmail);
      if (access?.role !== 'client' || !db.prepare('SELECT 1 FROM credentials WHERE email=? AND client_id=?').get(access.email, access.clientId)) return null;
      return issueSession({ email: access.email, subject: access.clientId }, age, 'password');
    },
    changePassword(token, hash) {
      const session = getSession(token);
      const stored = token && db.prepare('SELECT method FROM sessions WHERE key=?').get(tokenHash(token));
      if (!session || stored?.method !== 'password' || session.access.role !== 'client') return false;
      const result = db.prepare('UPDATE credentials SET hash=?, must_change=0, expires=0, updated=? WHERE email=? AND client_id=?')
        .run(hash, Date.now(), session.access.email, session.access.clientId);
      if (!result.changes) return false;
      db.prepare('DELETE FROM sessions WHERE email=? AND key<>?').run(session.access.email, tokenHash(token));
      return true;
    },
    write(token, incoming, expectedRevision) {
      const session = getSession(token);
      if (!session) return { status: 401 };
      if (session.access.passwordChange) return { status: 403 };
      if (session.revision !== expectedRevision) return { status: 409 };
      const { access } = session;
      const next = updateWorkspace(session, incoming, adminEmail);
      const result = db.prepare('UPDATE workspace SET data=?, revision=revision+1 WHERE id=1 AND revision=?')
        .run(JSON.stringify(next), expectedRevision);
      if (result.changes && access.role === 'coach') {
        for (const item of next.clients) {
          if (item.subscription?.paymentStatus === 'unpaid') db.prepare('DELETE FROM sessions WHERE email=?').run(item.email);
        }
        const enabled = new Map(next.clients.filter(item => item.accessEnabled).map(item => [item.id, item.email]));
        for (const link of db.prepare('SELECT key, email, client_id FROM email_links').all()) {
          if (enabled.get(link.client_id) !== link.email) db.prepare('DELETE FROM email_links WHERE key=?').run(link.key);
        }
        // Revocar el acceso o cambiar el correo borra la contraseña: al volver a habilitarlo hay que generar otra.
        for (const row of db.prepare('SELECT email, client_id FROM credentials').all()) {
          if (enabled.get(row.client_id) !== row.email) db.prepare('DELETE FROM credentials WHERE email=?').run(row.email);
        }
      }
      return result.changes ? { status: 200, ...view({ data: next, access, revision: expectedRevision + 1 }) } : { status: 409 };
    },
    close() { db.close(); }
  };
}
