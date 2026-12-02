/** POST /logout -> clear the session cookie, then go back to the sign-in page. */
import type { APIRoute } from 'astro';
import { clearSessionCookie, isHttps } from '../lib/auth.ts';

export const prerender = false;

export const POST: APIRoute = ({ request, url }) =>
  new Response(null, {
    status: 303,
    headers: { location: '/login', 'set-cookie': clearSessionCookie(isHttps(request, url)) },
  });
