/** GET /app/enter?ticket=... -> the mobile app's web view trades its ticket for a session cookie. */
import type { APIRoute } from 'astro';
import { isHttps, redeemTicket, sessionCookie } from '../../lib/auth.ts';

export const prerender = false;

export const GET: APIRoute = async ({ request, url }) => {
  const user = redeemTicket(url.searchParams.get('ticket') ?? '');
  const headers = new Headers({ location: user ? '/' : '/login', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  if (user) headers.set('set-cookie', await sessionCookie(user, isHttps(request, url)));
  return new Response(null, { status: 303, headers });
};
