/**
 * Safeguards for the local server. The /api/chat endpoint can run an agent,
 * so other sites that happen to be open in the browser must not be able to call it.
 *
 * - The Host header must be loopback or listed in CANVAS_ALLOWED_HOSTS (a reverse proxy domain)
 *   -> blocks DNS rebinding. On a listed host the UI is served only when sign-in is configured.
 * - An Origin header must match Host, and state-changing requests must carry one -> blocks CSRF.
 * - Exception: /api/v1 (for other applications) doesn't check Origin, but requires an API key.
 * - If a sign-in account is set in env (lib/auth.ts), the UI and /api other than /api/v1 require
 *   a session cookie.
 * - Exception: /s/<token> (share links) is read-only and needs no sign-in; its guard is the
 *   random token in the address. It may also be opened via a host in CANVAS_ALLOWED_HOSTS.
 */
import { defineMiddleware } from 'astro:middleware';
import './lib/env.ts';
import { isAuthorized } from './lib/api-key.ts';
import { hasSession, loginEnabled } from './lib/auth.ts';

/** What may be opened without signing in: the login/logout pages and their static assets. */
const isPublicPath = (pathname: string) =>
  pathname === '/login' || pathname === '/logout' || pathname.startsWith('/_astro/') || pathname === '/favicon.svg' || pathname === '/frendi-logo.png';

/**
 * CORS headers for /api/v1. Any origin is allowed, because the guard is the API
 * key: other sites can't read it, and without the key the request is rejected.
 */
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, x-api-key, mcp-protocol-version',
  'access-control-expose-headers': 'content-disposition',
  'access-control-max-age': '600',
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Extra hosts the server answers to (e.g. a reverse proxy domain), from
 * CANVAS_ALLOWED_HOSTS="canvas.example.com,other.example.com". Empty = loopback only.
 * On these hosts /api/v1 (API key) and /s/ share links always work; the UI and the rest of
 * /api work only when sign-in is configured (CANVAS_LOGIN_USER + CANVAS_LOGIN_PASSWORD),
 * because without it anyone who can reach the domain could run the agent.
 */
const EXTRA_API_HOSTS = new Set(
  (process.env.CANVAS_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase().replace(/:\d+$/, ''))
    .filter(Boolean),
);

export const onRequest = defineMiddleware(async ({ request, url }, next) => {
  const host = request.headers.get('host') ?? url.host;
  const hostname = host.replace(/:\d+$/, '');
  const isApi = url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/');
  const isShare = url.pathname.startsWith('/s/');
  // Non-loopback hosts must be listed by the server owner. Even then, the UI is served there
  // only behind sign-in; /api/v1 and /s/ have their own guards (API key, link token).
  if (!LOOPBACK_HOSTS.has(hostname)) {
    if (!EXTRA_API_HOSTS.has(hostname.toLowerCase())) {
      return new Response('Forbidden: local access only', { status: 403 });
    }
    if (!isApi && !isShare && !loginEnabled) {
      return new Response(
        'Forbidden: set CANVAS_LOGIN_USER and CANVAS_LOGIN_PASSWORD to open the UI on this host',
        { status: 403 },
      );
    }
  }

  // Share links: read-only, no sign-in.
  if (isShare) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    return next();
  }

  // API for other applications: cross-origin is allowed, but an API key is required.
  if (isApi) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (!(await isAuthorized(request))) {
      return new Response(JSON.stringify({ error: 'API key missing or wrong (Authorization: Bearer <key>).' }), {
        status: 401,
        headers: { 'content-type': 'application/json; charset=utf-8', ...CORS_HEADERS },
      });
    }
    const response = await next();
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }

  // Cross-site protection (Astro's own form check is off, see astro.config.mjs: behind a proxy
  // it cannot know the public origin). An Origin header, when present, must match Host; requests
  // that change state must carry one, and must not be marked cross-site by the browser.
  const origin = request.headers.get('origin');
  const unsafe = request.method !== 'GET' && request.method !== 'HEAD';
  if (origin || unsafe) {
    let originHost: string | null = null;
    try {
      originHost = origin ? new URL(origin).host : null;
    } catch {
      /* invalid origin (e.g. "null") -> rejected below */
    }
    const site = request.headers.get('sec-fetch-site');
    if (originHost !== host || (site && site !== 'same-origin' && site !== 'none')) {
      return new Response('Forbidden: unknown origin', { status: 403 });
    }
  }

  if (loginEnabled && !isPublicPath(url.pathname) && !hasSession(request)) {
    if (url.pathname.startsWith('/api/')) {
      return new Response(JSON.stringify({ error: 'Not signed in.' }), {
        status: 401,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
    const target = url.pathname + url.search;
    const location = target === '/' ? '/login' : `/login?next=${encodeURIComponent(target)}`;
    return new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store' } });
  }

  return next();
});
