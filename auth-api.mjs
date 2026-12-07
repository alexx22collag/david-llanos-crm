import {
  authorizeUrl, exchangeGoogleCode, hashPassword, normalizeEmail, passwordProblem, randomTempPassword, verifyPassword
} from './auth.mjs';

const sessionAge = 60 * 60 * 12;
const maxBody = 5 * 1024 * 1024;
const escapeCookie = (name, value, seconds, secure) =>
  name + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + seconds + (secure ? '; Secure' : '');
function cookie(req, name) {
  return (req.headers.cookie || '').split(';').map(part => part.trim())
    .find(part => part.startsWith(name + '='))?.slice(name.length + 1) || '';
}
function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(data));
}
function redirect(res, location, cookies) {
  res.writeHead(303, { Location: location, 'Set-Cookie': cookies, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end();
}
async function jsonBody(req, limit = maxBody) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Error('El registro supera el tamaño permitido.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function authApi(config, store, { exchange = exchangeGoogleCode, sendLogin = null } = {}) {
  const sendLimits = new Map();
  function emailRequestsAllowed(address) {
    const now = Date.now();
    for (const [key, value] of sendLimits) if (value.expires <= now) sendLimits.delete(key);
    if (!sendLimits.has(address) && sendLimits.size >= 1_000) return false;
    const entry = sendLimits.get(address) || { count: 0, expires: now + 600_000 };
    if (entry.count >= 10) return false;
    entry.count += 1;
    sendLimits.set(address, entry);
    return true;
  }
  const failures = new Map();
  const passwordHits = new Map();
  const tempPasswordLife = 7 * 24 * 3600 * 1000;
  let dummyHash;
  const locked = email => (failures.get(email)?.until ?? 0) > Date.now();
  function noteFailure(email) {
    const now = Date.now();
    for (const [key, value] of failures) if (value.reset <= now) failures.delete(key);
    if (!failures.has(email) && failures.size >= 5_000) return;
    const entry = failures.get(email) || { count: 0, until: 0, reset: now + 900_000 };
    entry.count += 1;
    if (entry.count >= 8) { entry.until = now + 900_000; entry.reset = entry.until; }
    failures.set(email, entry);
  }
  function passwordRequestsAllowed(address) {
    const now = Date.now();
    for (const [key, value] of passwordHits) if (value.expires <= now) passwordHits.delete(key);
    if (!passwordHits.has(address) && passwordHits.size >= 5_000) return false;
    const entry = passwordHits.get(address) || { count: 0, expires: now + 600_000 };
    if (entry.count >= 100) return false;
    entry.count += 1;
    passwordHits.set(address, entry);
    return true;
  }
  // Un correo desconocido tarda lo mismo que uno conocido: no se puede averiguar quién tiene cuenta.
  async function burnTime(password) {
    dummyHash ??= await hashPassword('tiempo-constante');
    await verifyPassword(password, dummyHash);
  }
  return async (req, res, url) => {
    const { pathname } = url;
    const sessionCookie = config?.secure ? '__Host-dl-session' : 'dl-session';
    const flowCookie = config?.secure ? '__Host-dl-flow' : 'dl-flow';
    const token = cookie(req, sessionCookie);

    if (pathname === '/api/session' && req.method === 'GET') {
      const since = url.searchParams.get('since');
      if (config && since !== null && store.unchanged && await store.unchanged(token, since)) {
        return res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      }
      const opened = config ? await store.read(token) : null;
      if (opened && !opened.passwordChange && since === String(opened.revision)) {
        return res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      }
      if (opened?.user.role === 'coach' && config.adminName) opened.user.name = config.adminName;
      return json(res, 200, config ? { mode: config.mode || 'google', googleLogin: config.googleLogin !== false, emailLogin: Boolean(sendLogin), passwordLogin: true, ...(opened || { user: null }) } : { mode: 'demo' });
    }
    if (!config) return json(res, 404, { error: 'Google no está configurado en este servidor.' });
    if (config.googleLogin === false && pathname.startsWith('/api/auth/google')) {
      return json(res, 404, { error: 'El acceso con Google está deshabilitado.' });
    }
    if (pathname === '/api/auth/google' && req.method === 'GET') {
      const flow = await store.newFlow();
      return redirect(res, authorizeUrl(config, flow), escapeCookie(flowCookie, flow.state, 600, config.secure));
    }
    if (pathname === '/api/auth/google/callback' && req.method === 'GET') {
      const key = url.searchParams.get('state');
      const expireFlow = escapeCookie(flowCookie, '', 0, config.secure);
      try {
        const flow = key && key === cookie(req, flowCookie) ? await store.takeFlow(key) : null;
        const code = url.searchParams.get('code');
        if (!flow || !code || url.searchParams.has('error')) return redirect(res, '/?access=cancelled', expireFlow);
        const identity = await exchange(config, flow, code);
        const newToken = await store.signIn(identity, sessionAge);
        if (!newToken) {
          await store.signOut(token);
          return redirect(res, '/?access=invite', [expireFlow, escapeCookie(sessionCookie, '', 0, config.secure)]);
        }
        await store.signOut(token);
        return redirect(res, '/', [expireFlow, escapeCookie(sessionCookie, newToken, sessionAge, config.secure)]);
      } catch {
        return redirect(res, '/?access=failed', expireFlow);
      }
    }
    if (req.method === 'POST' && req.headers.origin !== config.origin) {
      return json(res, 403, { error: 'Origen de la solicitud no permitido.' });
    }
    if (req.method === 'POST' && ['/api/auth/email', '/api/auth/email/confirm'].includes(pathname)) {
      if (!sendLogin) return json(res, 503, { error: 'El acceso por correo aún no está disponible.' });
      if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: 'Formato no permitido.' });
      let body;
      try { body = await jsonBody(req, 2048); } catch { return json(res, 400, { error: 'Solicitud no válida.' }); }
      if (pathname === '/api/auth/email') {
        const email = normalizeEmail(body?.email);
        if (email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && emailRequestsAllowed(req.socket.remoteAddress)) {
          const link = await store.issueEmail(email);
          if (link) void sendLogin(email, config.origin + '/#acceso-email=' + link).catch(() => {
            store.discardEmail(link);
            console.warn('No se pudo entregar un enlace de acceso por correo.');
          });
        }
        return json(res, 202, { ok: true });
      }
      const link = body?.token;
      const newToken = typeof link === 'string' && /^[A-Za-z0-9_-]{43}$/.test(link) && await store.useEmail(link, sessionAge);
      if (!newToken) return json(res, 400, { error: 'El enlace ya no es válido. Solicita uno nuevo.' });
      await store.signOut(token);
      res.setHeader('Set-Cookie', escapeCookie(sessionCookie, newToken, sessionAge, config.secure));
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/auth/password') {
      if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: 'Formato no permitido.' });
      let body;
      try { body = await jsonBody(req, 4096); } catch { return json(res, 400, { error: 'Solicitud no válida.' }); }
      const email = normalizeEmail(body?.email);
      const password = typeof body?.password === 'string' ? body.password : '';
      const invalid = () => json(res, 401, { error: 'Correo o contraseña incorrectos.' });
      if (store.allowPasswordAttempt ? !(await store.allowPasswordAttempt(req.socket.remoteAddress, email)) :
        !passwordRequestsAllowed(req.socket.remoteAddress) || locked(email)) {
        return json(res, 429, { error: 'Demasiados intentos. Espera unos minutos y vuelve a probar.' });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !password || password.length > 128) return invalid();
      const row = await store.credential(email);
      const valid = row ? await verifyPassword(password, row.hash) : (await burnTime(password), false);
      if (!valid) { noteFailure(email); return invalid(); }
      if (row.expires && row.expires < Date.now()) {
        return json(res, 401, { error: 'La contraseña temporal ha caducado. Pide una nueva a tu entrenador.' });
      }
      const newToken = await store.issuePassword(email, sessionAge, row.hash);
      if (!newToken) { noteFailure(email); return invalid(); }
      failures.delete(email);
      await store.signOut(token);
      res.setHeader('Set-Cookie', escapeCookie(sessionCookie, newToken, sessionAge, config.secure));
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/auth/password/change') {
      const me = await store.read(token);
      if (!me?.user || (me.user.role !== 'client' && !config.adminPassword)) return json(res, 401, { error: 'Tu acceso ya no está disponible. Vuelve a iniciar sesión.' });
      if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: 'Formato no permitido.' });
      let body;
      try { body = await jsonBody(req, 4096); } catch { return json(res, 400, { error: 'Solicitud no válida.' }); }
      const next = typeof body?.password === 'string' ? body.password : '';
      const problem = passwordProblem(next, me.user.email);
      if (problem) return json(res, 400, { error: problem });
      const row = await store.credential(me.user.email);
      if (!row) return json(res, 401, { error: 'Tu acceso ya no está disponible. Vuelve a iniciar sesión.' });
      const current = typeof body?.current === 'string' ? body.current : '';
      if (!me.passwordChange && (!current || current.length > 128 || !(await verifyPassword(current, row.hash)))) {
        return json(res, 400, { error: 'La contraseña actual no es correcta.' });
      }
      if (await verifyPassword(next, row.hash)) return json(res, 400, { error: 'Elige una contraseña distinta de la actual.' });
      if (!await store.changePassword(token, await hashPassword(next), row.hash)) {
        return json(res, 401, { error: 'Tu acceso ya no está disponible. Vuelve a iniciar sesión.' });
      }
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/admin/credentials') {
      const me = await store.read(token);
      if (me?.user?.role !== 'coach') return json(res, 403, { error: 'Solo el administrador puede generar contraseñas.' });
      if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: 'Formato no permitido.' });
      let body;
      try { body = await jsonBody(req, 2048); } catch { return json(res, 400, { error: 'Solicitud no válida.' }); }
      const client = me.data.clients.find(item => item.id === body?.clientId);
      if (!client?.accessEnabled) return json(res, 409, { error: 'Habilita primero el acceso de esta ficha.' });
      const password = randomTempPassword();
      const expires = Date.now() + tempPasswordLife;
      if (!await store.saveCredential(client.id, client.email, await hashPassword(password), { mustChange: true, expires })) {
        return json(res, 409, { error: 'Habilita primero el acceso de esta ficha.' });
      }
      return json(res, 200, { password, expires });
    }
    if (pathname === '/api/logout' && req.method === 'POST') {
      await store.signOut(token);
      res.setHeader('Set-Cookie', escapeCookie(sessionCookie, '', 0, config.secure));
      return json(res, 200, { ok: true });
    }
    if (pathname === '/api/state' && req.method === 'POST') {
      if (!(await store.read(token))) return json(res, 401, { error: 'Tu acceso ya no está disponible. Vuelve a iniciar sesión.' });
      if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: 'Formato no permitido.' });
      try {
        const payload = await jsonBody(req);
        const result = await store.write(token, Object.hasOwn(payload, 'changes') ? { changes: payload.changes } : payload.data, payload.revision);
        if (result.status === 200) return json(res, 200, result);
        return json(res, result.status, { error: result.status === 409
          ? 'Los datos cambiaron en otra sesión. Vuelve a cargar antes de continuar.'
          : result.status === 403 ? 'Primero crea tu propia contraseña para continuar.'
          : 'Tu acceso ya no está disponible. Vuelve a iniciar sesión.' });
      } catch (error) {
        return json(res, 400, { error: error.constructor === Error ? error.message : 'No se pudo guardar el registro.' });
      }
    }
    return json(res, 404, { error: 'Ruta no encontrada.' });
  };
}
