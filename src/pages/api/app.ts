/**
 * Sign-in for the mobile app (mobile/).
 *
 * GET  /api/app                            { app: 'mini-canvas', login: boolean }: is this a Mini Canvas server?
 * POST /api/app  { username, password }    { ticket }: single use, for /app/enter?ticket=...
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { checkCredentials, createTicket, loginEnabled, recordSignIn, signInBlocked } from '../../lib/auth.ts';
import { json, readJsonBody } from '../../lib/http.ts';

export const prerender = false;

export const GET: APIRoute = () => json({ app: 'mini-canvas', login: loginEnabled });

const inputSchema = z.object({ username: z.string().max(500), password: z.string().max(500) });

export const POST: APIRoute = async ({ request }) => {
  const parsed = inputSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Body must be { username, password }.' }, 400);
  if (!loginEnabled) return json({ error: 'Sign-in is not set up on this server.' }, 409);
  if (signInBlocked(request)) return json({ error: 'Too many failed attempts. Try again in 15 minutes.' }, 429);
  const user = await checkCredentials(parsed.data.username, parsed.data.password);
  recordSignIn(request, user !== null);
  if (user) return json({ ticket: createTicket(user) });
  // A short delay so guessing the password over and over is slow.
  await new Promise((resolve) => setTimeout(resolve, 600));
  return json({ error: 'Incorrect username or password.' }, 401);
};
