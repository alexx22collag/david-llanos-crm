import { getAccess, normalizeEmail, randomToken, tokenHash } from './auth.mjs';
import { updateWorkspace, view } from './workspace-state.mjs';

export function d1Store(db, adminEmail, adminHash) {
  function query(sql, ...params) {
    return db.prepare(sql).bind(...params);
  }
  async function snapshot() {
    const { results } = await query(
      'SELECT revision, data FROM workspace CROSS JOIN workspace_parts WHERE id=1 ORDER BY part'
    ).all();
    return { data: JSON.parse(results.map(row => row.data).join('')), revision: results[0].revision };
  }
  async function credential(email) {
    email = normalizeEmail(email);
    if (email === adminEmail) return { email, client_id: '', hash: adminHash, must_change: 0, expires: 0 };
    return query('SELECT * FROM credentials WHERE email=?', email).first();
  }
  async function sessionFor(token) {
    if (!token) return null;
    const key = tokenHash(token);
    const row = await query('SELECT * FROM sessions WHERE key=? AND expires>?', key, Date.now()).first();
    if (!row) return null;
    const [current, saved] = await Promise.all([snapshot(), credential(row.email)]);
    const access = getAccess(row.email, current.data.clients, adminEmail);
    if (!access || !saved || saved.hash !== row.hash || row.client_id !== (access.clientId || '') ||
        row.client_id !== saved.client_id || (saved.expires && saved.expires <= Date.now())) return null;
    if (saved.must_change) access.passwordChange = true;
    return { ...current, access, key, credentialHash: saved.hash };
  }
  return {
    credential,
    async unchanged(token, revision) {
      if (!token || !/^\d{1,15}$/.test(revision)) return false;
      const now = Date.now();
      const session = await query(
        `SELECT 1 FROM sessions s CROSS JOIN workspace w
          WHERE s.key=? AND s.expires>? AND w.revision=?
            AND s.email=? AND s.client_id='' AND s.hash=?`,
        tokenHash(token), now, Number(revision), adminEmail, adminHash
      ).first();
      return Boolean(session);
    },
    async allowPasswordAttempt(address, email) {
      const now = Date.now();
      const bucket = Math.floor(now / 900_000);
      const increment = key => query(
        'INSERT INTO login_attempts VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1 RETURNING attempts',
        tokenHash(JSON.stringify([bucket, ...key])), (bucket + 1) * 900_000
      );
      const [, ip, pair] = await db.batch([
        query('DELETE FROM login_attempts WHERE expires<=?', now),
        increment(['ip', address]),
        increment(['login', address, email])
      ]);
      return ip.results[0].attempts <= 60 && pair.results[0].attempts <= 12;
    },
    async read(token) {
      const session = await sessionFor(token);
      if (session?.access.passwordChange) {
        return { user: session.access, passwordChange: true, revision: session.revision };
      }
      return session ? view(session) : null;
    },
    async issuePassword(email, age, verifiedHash) {
      const current = await snapshot();
      const access = getAccess(email, current.data.clients, adminEmail);
      const saved = await credential(email);
      const now = Date.now();
      if (!access || saved?.hash !== verifiedHash || saved.client_id !== (access.clientId || '') ||
          (saved.expires && saved.expires <= now)) return null;
      const token = randomToken();
      await db.batch([
        query('DELETE FROM sessions WHERE expires<=?', now),
        query('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)',
          tokenHash(token), email, saved.client_id, verifiedHash, now + age * 1000)
      ]);
      return token;
    },
    async signOut(token) {
      if (token) await query('DELETE FROM sessions WHERE key=?', tokenHash(token)).run();
    },
    async saveCredential(clientId, email, hash, { mustChange, expires }) {
      const current = await snapshot();
      const access = getAccess(email, current.data.clients, adminEmail);
      if (access?.role !== 'client' || access.clientId !== clientId) return false;
      const [, inserted] = await db.batch([
        query('DELETE FROM credentials WHERE (email=? OR client_id=?) AND EXISTS (SELECT 1 FROM workspace WHERE revision=?)',
          email, clientId, current.revision),
        query('INSERT INTO credentials SELECT ?, ?, ?, ?, ? FROM workspace WHERE revision=?',
          email, clientId, hash, Number(mustChange), expires, current.revision)
      ]);
      return inserted.meta.changes === 1;
    },
    async changePassword(token, hash, verifiedHash) {
      const session = await sessionFor(token);
      if (session?.access.role !== 'client' || session.credentialHash !== verifiedHash) return false;
      const [updated] = await db.batch([
        query(`UPDATE credentials SET hash=?, must_change=0, expires=0
          WHERE email=? AND client_id=? AND hash=? AND EXISTS
          (SELECT 1 FROM sessions WHERE key=? AND expires>?)`,
          hash, session.access.email, session.access.clientId, verifiedHash, session.key, Date.now()),
        query(`UPDATE sessions SET hash=? WHERE key=? AND EXISTS
          (SELECT 1 FROM credentials WHERE email=? AND hash=?)`,
          hash, session.key, session.access.email, hash)
      ]);
      return updated.meta.changes === 1;
    },
    async write(token, incoming, expectedRevision) {
      const session = await sessionFor(token);
      if (!session) return { status: 401 };
      if (session.access.passwordChange) return { status: 403 };
      if (session.revision !== expectedRevision) return { status: 409 };
      const next = updateWorkspace(session, incoming, adminEmail);
      const split = value => JSON.stringify(value).match(/[\s\S]{1,24000}/gu);
      const parts = split(next);
      const previousParts = split(session.data);
      const guard = 'EXISTS (SELECT 1 FROM workspace WHERE revision=?)';
      const statements = [
        query('DELETE FROM workspace_parts WHERE part>=? AND ' + guard, parts.length, expectedRevision),
        ...parts.flatMap((data, index) => data === previousParts[index] ? [] : [query(
          'INSERT OR REPLACE INTO workspace_parts SELECT ?, ? WHERE ' + guard, index, data, expectedRevision
        )])
      ];
      // Each part ends at a Unicode code point boundary.
      if (session.access.role === 'coach') {
        const suspended = next.clients.filter(item => item.subscription?.paymentStatus === 'unpaid').map(item => item.email);
        if (suspended.length) statements.push(query(
          'DELETE FROM sessions WHERE ' + guard + ' AND email IN (SELECT value FROM json_each(?))',
          expectedRevision, JSON.stringify(suspended)
        ));
        statements.push(query(`DELETE FROM credentials WHERE ${guard} AND NOT EXISTS (
          SELECT 1 FROM json_each(?) AS client WHERE json_extract(client.value, '$.id')=credentials.client_id
          AND json_extract(client.value, '$.email')=credentials.email)`,
          expectedRevision, JSON.stringify(next.clients.filter(client => client.accessEnabled).map(({ id, email }) => ({ id, email })))));
      }
      statements.push(query('UPDATE workspace SET revision=revision+1 WHERE revision=?', expectedRevision));
      const results = await db.batch(statements);
      return results.at(-1).meta.changes
        ? { status: 200, ...view({ data: next, access: session.access, revision: expectedRevision + 1 }) }
        : { status: 409 };
    }
  };
}
