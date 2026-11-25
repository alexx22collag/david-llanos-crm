import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { authApi } from '../auth-api.mjs';
import { accountStore } from '../account-store.mjs';
import { hashPassword, oauthConfig, passwordProblem, randomTempPassword, verifyPassword } from '../auth.mjs';
import { seed } from '../dist/model.js';

test('las contraseñas se guardan con hash, la temporal es aleatoria y la política rechaza las débiles', async () => {
  const hash = await hashPassword('Correcta-2026');
  assert.match(hash, /^scrypt\$/);
  assert.ok(!hash.includes('Correcta-2026'));
  assert.equal(await verifyPassword('Correcta-2026', hash), true);
  assert.equal(await verifyPassword('correcta-2026', hash), false);
  assert.equal(await verifyPassword('x', 'basura'), false);
  assert.notEqual(hash, await hashPassword('Correcta-2026'));
  const first = randomTempPassword();
  assert.match(first, /^[A-HJ-NP-Za-km-z2-9]{12}$/);
  assert.notEqual(first, randomTempPassword());
  assert.match(passwordProblem('corta'), /al menos 10/);
  assert.match(passwordProblem('aaaaaaaaaaaa'), /repetitiva/);
  assert.match(passwordProblem('lucia@example.com', 'Lucia@Example.com'), /correo/);
  assert.equal(passwordProblem('Una-frase-larga-123', 'a@b.co'), null);
});

test('el administrador da acceso con contraseña temporal y el cliente debe crear la suya', async t => {
  const adminEmail = 'coach@example.com';
  const store = accountStore(':memory:', adminEmail);
  let handler;
  const server = createServer((req, res) => handler(req, res, new URL(req.url, 'http://localhost')));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); store.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const config = oauthConfig({ CRM_MODE: 'google', CRM_ORIGIN: origin, CRM_ADMIN_EMAIL: adminEmail,
    GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-placeholder' });
  handler = authApi(config, store, { exchange: async () => ({ email: adminEmail, subject: 'owner' }) });
  const cookieFrom = (response, name) => response.headers.getSetCookie().find(item => item.startsWith(name + '='))?.split(';')[0];
  const post = (path, body, cookie, source = origin) => fetch(origin + path, {
    method: 'POST', headers: { origin: source, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body)
  });
  const read = cookie => fetch(origin + '/api/session', { headers: { cookie } }).then(response => response.json());
  const passwordLogin = (email, password) => post('/api/auth/password', { email, password });

  const start = await fetch(origin + '/api/auth/google', { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const done = await fetch(origin + '/api/auth/google/callback?code=x&state=' + state,
    { redirect: 'manual', headers: { cookie: cookieFrom(start, 'dl-flow') } });
  const owner = cookieFrom(done, 'dl-session');
  assert.ok(owner);
  const session = await read(owner);
  assert.equal(session.passwordLogin, true);

  const data = { ...seed(), resources: [] };
  const [lucia, carlos] = data.clients;
  assert.equal(lucia.email, 'lucia@example.com');
  lucia.accessEnabled = true;
  assert.equal((await post('/api/state', { data, revision: 0 }, owner)).status, 200);

  // Solo el administrador genera contraseñas, y solo para fichas con acceso.
  assert.equal((await post('/api/admin/credentials', { clientId: lucia.id })).status, 403);
  assert.equal((await post('/api/admin/credentials', { clientId: lucia.id }, owner, 'https://otro.test')).status, 403);
  assert.equal((await post('/api/admin/credentials', { clientId: carlos.id }, owner)).status, 409);
  assert.equal((await post('/api/admin/credentials', { clientId: 'no-existe' }, owner)).status, 409);
  const issued = await post('/api/admin/credentials', { clientId: lucia.id }, owner);
  assert.equal(issued.status, 200);
  assert.equal(issued.headers.get('cache-control'), 'no-store');
  const { password: temporary, expires } = await issued.json();
  assert.match(temporary, /^[A-HJ-NP-Za-km-z2-9]{12}$/);
  assert.ok(expires > Date.now() + 6 * 24 * 3600 * 1000 && expires < Date.now() + 8 * 24 * 3600 * 1000);
  const stored = store.credential('lucia@example.com');
  assert.ok(!stored.hash.includes(temporary));
  assert.equal(stored.must_change, 1);

  // Mismo mensaje con cuenta inexistente que con contraseña errónea; el administrador no entra por contraseña.
  const wrong = await passwordLogin('lucia@example.com', 'Incorrecta-123');
  const unknown = await passwordLogin('nadie@example.com', 'Incorrecta-123');
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.deepEqual(await wrong.json(), await unknown.json());
  assert.equal((await passwordLogin(adminEmail, temporary)).status, 401);
  assert.equal((await passwordLogin('carlos@example.com', temporary)).status, 401);
  assert.equal((await post('/api/auth/password', { email: 'lucia@example.com', password: temporary }, undefined, 'https://otro.test')).status, 403);

  // La contraseña temporal solo sirve para crear la propia.
  const first = await passwordLogin('Lucia@Example.com', temporary);
  assert.equal(first.status, 200);
  const limited = cookieFrom(first, 'dl-session');
  const pending = await read(limited);
  assert.equal(pending.passwordChange, true);
  assert.equal(pending.user.role, 'client');
  assert.equal(pending.data, undefined);
  assert.equal((await post('/api/state', { data, revision: 1 }, limited)).status, 403);
  assert.equal((await post('/api/auth/password/change', { password: 'corta' }, limited)).status, 400);
  assert.equal((await post('/api/auth/password/change', { password: temporary }, limited)).status, 400);
  assert.equal((await post('/api/auth/password/change', { password: 'Mi-clave-nueva-77' })).status, 401);
  assert.equal((await post('/api/auth/password/change', { password: 'Mi-clave-nueva-77' }, limited)).status, 200);

  const full = await read(limited);
  assert.equal(full.passwordChange, undefined);
  assert.equal(full.user.role, 'client');
  assert.deepEqual(full.data.clients.map(item => item.email), ['lucia@example.com']);
  assert.equal(full.data.clients[0].coachNotes, undefined);
  assert.equal((await passwordLogin('lucia@example.com', temporary)).status, 401);
  const second = await passwordLogin('lucia@example.com', 'Mi-clave-nueva-77');
  assert.equal(second.status, 200);
  const secondCookie = cookieFrom(second, 'dl-session');
  assert.equal((await read(secondCookie)).passwordChange, undefined);
  // Cambio voluntario: exige la contraseña actual.
  assert.equal((await post('/api/auth/password/change', { password: 'Otra-clave-nueva-88', current: 'mal' }, secondCookie)).status, 400);
  assert.equal((await post('/api/auth/password/change', { password: 'Otra-clave-nueva-88', current: 'Mi-clave-nueva-77' }, secondCookie)).status, 200);
  assert.equal((await read(limited)).user, null);

  // Caducidad de la temporal y renovación por el administrador (invalida sesiones previas).
  assert.ok(store.saveCredential(lucia.id, 'lucia@example.com', await hashPassword('Temporal-9999-x'), { mustChange: true, expires: Date.now() - 1000 }));
  assert.equal((await read(secondCookie)).user, null);
  const expired = await passwordLogin('lucia@example.com', 'Temporal-9999-x');
  assert.equal(expired.status, 401);
  assert.match((await expired.json()).error, /caducado/);

  // Revocar el acceso borra la contraseña; al volver a habilitarlo no se reutiliza.
  const latest = await read(owner);
  latest.data.clients.find(item => item.id === lucia.id).accessEnabled = false;
  assert.equal((await post('/api/state', latest, owner)).status, 200);
  assert.equal(store.credential('lucia@example.com'), null);
  const restored = await read(owner);
  restored.data.clients.find(item => item.id === lucia.id).accessEnabled = true;
  assert.equal((await post('/api/state', restored, owner)).status, 200);
  assert.equal((await passwordLogin('lucia@example.com', 'Otra-clave-nueva-88')).status, 401);
  assert.equal((await passwordLogin('lucia@example.com', 'Temporal-9999-x')).status, 401);

  // Bloqueo tras varios intentos fallidos, también con la contraseña correcta; un acceso correcto reinicia la cuenta.
  const issuedAgain = await (await post('/api/admin/credentials', { clientId: lucia.id }, owner)).json();
  assert.equal((await passwordLogin('lucia@example.com', issuedAgain.password)).status, 200);
  for (let attempt = 0; attempt < 8; attempt += 1) assert.equal((await passwordLogin('lucia@example.com', 'Intento-' + attempt + '-xx')).status, 401);
  assert.equal((await passwordLogin('lucia@example.com', 'Intento-final-xx')).status, 429);
  assert.equal((await passwordLogin('lucia@example.com', issuedAgain.password)).status, 429);
  assert.equal((await passwordLogin('nadie@example.com', 'Intento-final-xx')).status, 401);
});
