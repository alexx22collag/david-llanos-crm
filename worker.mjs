import { authApi } from './auth-api.mjs';
import { normalizeEmail } from './auth.mjs';
import { d1Store } from './d1-store.mjs';

const videoLimit = 25 * 1024 * 1024;
const videoPath = /^\/api\/videos\/([\da-f-]{36}\.mp4)$/;
const privateHeaders = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

function json(data, status) {
  return Response.json(data, { status, headers: privateHeaders });
}

async function serveApi(handler, request, url) {
  const headers = new Headers();
  let status = 200;
  let output;
  const response = {
    setHeader(name, value) { headers.set(name, value); },
    writeHead(code, values) {
      status = code;
      for (const [name, value] of Object.entries(values)) headers.set(name, value);
      return this;
    },
    end(body) { output = body; }
  };
  const input = {
    headers: Object.fromEntries(request.headers),
    method: request.method,
    socket: { remoteAddress: request.headers.get('CF-Connecting-IP') || 'local' },
    async *[Symbol.asyncIterator]() {
      if (request.body) yield* request.body;
    }
  };
  await handler(input, response, url);
  return new Response(output, { status, headers });
}

async function serveVideo(request, url, env, store, secure) {
  const cookie = secure ? '__Host-dl-session' : 'dl-session';
  const token = (request.headers.get('Cookie') || '').split(';').map(part => part.trim())
    .find(part => part.startsWith(cookie + '='))?.slice(cookie.length + 1);
  const session = await store.read(token);
  if (!session?.user) return json({ error: 'Inicia sesión para acceder a los vídeos.' }, 401);
  if (session.passwordChange) return json({ error: 'Cambia primero tu contraseña temporal.' }, 403);

  if (url.pathname === '/api/videos' && request.method === 'POST') {
    if (session.user.role !== 'coach' || request.headers.get('Origin') !== url.origin) {
      return json({ error: 'Solo el entrenador puede subir vídeos.' }, 403);
    }
    const length = Number(request.headers.get('Content-Length'));
    if (!Number.isSafeInteger(length) || length < 12 || length > videoLimit ||
        request.headers.get('Content-Type') !== 'video/mp4') {
      return json({ error: 'Selecciona un MP4 de hasta 25 MiB.' }, 400);
    }
    const body = await request.arrayBuffer();
    const header = new TextDecoder().decode(body.slice(4, 8));
    if (body.byteLength !== length || header !== 'ftyp') return json({ error: 'El archivo no es un MP4 válido.' }, 400);
    const key = crypto.randomUUID() + '.mp4';
    await env.VIDEOS.put(key, body, { httpMetadata: { contentType: 'video/mp4' } });
    return json({ link: '/api/videos/' + key }, 201);
  }

  const key = url.pathname.match(videoPath)?.[1];
  if (!key || !['GET', 'HEAD'].includes(request.method)) return json({ error: 'Ruta no encontrada.' }, 404);
  if (session.user.role !== 'coach' &&
      !session.data.resources.some(resource => resource.type === 'video' && resource.link === url.pathname)) {
    return json({ error: 'Vídeo no encontrado.' }, 404);
  }
  const metadata = await env.VIDEOS.head(key);
  if (!metadata) return json({ error: 'Vídeo no encontrado.' }, 404);
  const headers = new Headers({ ...privateHeaders, 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' });
  if (request.method === 'HEAD') {
    headers.set('Content-Length', metadata.size);
    return new Response(null, { headers });
  }
  const range = request.headers.get('Range');
  let offset = 0;
  let end = metadata.size - 1;
  if (range) {
    const bounds = range.match(/^bytes=(\d*)-(\d*)$/);
    if (bounds?.[1]) {
      offset = Number(bounds[1]);
      if (bounds[2]) end = Math.min(end, Number(bounds[2]));
    } else if (bounds?.[2]) {
      offset = Math.max(0, metadata.size - Number(bounds[2]));
    } else {
      offset = metadata.size;
    }
    if (offset > end) {
      headers.set('Content-Range', 'bytes */' + metadata.size);
      return new Response(null, { status: 416, headers });
    }
    headers.set('Content-Range', 'bytes ' + offset + '-' + end + '/' + metadata.size);
  }
  const length = end - offset + 1;
  const object = await env.VIDEOS.get(key, range ? { range: { offset, length } } : undefined);
  if (!object) return json({ error: 'Vídeo no encontrado.' }, 404);
  headers.set('Content-Length', length);
  return new Response(object.body, { status: range ? 206 : 200, headers });
}

export default {
  async scheduled(_event, env) {
    await d1Store(env.DB).cleanAgenda();
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const secure = url.protocol === 'https:';
    const adminEmail = normalizeEmail(env.CRM_ADMIN_EMAIL);
    if ((!secure && !['localhost', '127.0.0.1'].includes(url.hostname)) ||
        (env.CRM_ORIGIN && env.CRM_ORIGIN !== url.origin)) {
      return json({ error: 'Origen de la solicitud no permitido.' }, 403);
    }
    if (!env.DB || !env.VIDEOS || !adminEmail || !env.CRM_ADMIN_PASSWORD_HASH) {
      return json({ error: 'El servidor aún no está configurado.' }, 503);
    }
    try {
      const store = d1Store(env.DB, adminEmail, env.CRM_ADMIN_PASSWORD_HASH);
      if (url.pathname === '/api/training-history' && request.method === 'GET') {
        const clientId = url.searchParams.get('client');
        const entry = url.searchParams.get('entry');
        if (!clientId || (entry !== null && !/^-?\d{1,15}$/.test(entry))) {
          return json({ error: 'Solicitud de historial no válida.' }, 400);
        }
        const cookieName = secure ? '__Host-dl-session' : 'dl-session';
        const token = (request.headers.get('Cookie') || '').split(';').map(part => part.trim())
          .find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
        const { status, ...history } = await store.history(token, clientId, entry, url.searchParams.has('previous'));
        return json(status === 200 ? history : { error: 'No se pudo consultar el historial.' }, status);
      }
      if (url.pathname === '/api/videos' || url.pathname.startsWith('/api/videos/')) {
        return await serveVideo(request, url, env, store, secure);
      }
      const handler = authApi({ origin: url.origin, secure, googleLogin: false, mode: 'cloudflare', adminPassword: true, adminName: env.CRM_ADMIN_NAME?.trim().slice(0, 100) }, store);
      return await serveApi(handler, request, url);
    } catch (error) {
      console.error('Error en el Worker de DLTraining', error?.name);
      return json({ error: 'No se pudo completar la solicitud.' }, 500);
    }
  }
};
