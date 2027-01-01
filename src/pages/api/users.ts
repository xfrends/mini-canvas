/**
 * The people who use this Mini Canvas (lib/users.ts).
 *
 * GET  /api/users -> { users: [{ id, username }], invites: [{ id, label, reset, expires }] } (main user only)
 * POST /api/users -> actions; all but "password" are for the main user only:
 *   { action: "invite", label }        -> { url }: a link that lets one new person in (once, for 7 days)
 *   { action: "reset", userId }        -> { url }: a link with which this user chooses a new password
 *   { action: "revoke", id }           take an unused link back
 *   { action: "remove", userId }       take a user out; their projects go to the main user
 *   { action: "password", current, next }  the user changes their own password (signs out their other sessions)
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { originOf } from '../../lib/api-v1.ts';
import { isHttps, loginEnabled, sessionCookie } from '../../lib/auth.ts';
import { currentUserId, requireMainUser } from '../../lib/context.ts';
import { handOverProjects } from '../../lib/designs.ts';
import { json, readJsonBody } from '../../lib/http.ts';
import { forgetToken } from '../../lib/kontenrutin.ts';
import { USER_ID_RE, UserError, changePassword, createInvite, listInvites, listUsers, removeUser, revokeInvite } from '../../lib/users.ts';

export const prerender = false;

const userId = z.string().regex(USER_ID_RE);
const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('invite'), label: z.string().max(200) }),
  z.object({ action: z.literal('reset'), userId }),
  z.object({ action: z.literal('revoke'), id: z.string().max(40) }),
  z.object({ action: z.literal('remove'), userId }),
  z.object({ action: z.literal('password'), current: z.string().max(500), next: z.string().max(500) }),
]);

export const GET: APIRoute = async () => {
  requireMainUser();
  return json({ users: await listUsers(), invites: await listInvites() });
};

export const POST: APIRoute = async ({ request, url }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid action or parameters.' }, 400);
  const body = parsed.data;
  try {
    if (body.action === 'password') {
      const user = await changePassword(currentUserId(), body.current, body.next);
      const res = json({ ok: true });
      // The old session ended with the old password: this browser gets a new one.
      res.headers.set('set-cookie', await sessionCookie(user.id, isHttps(request, url)));
      return res;
    }
    requireMainUser();
    if (!loginEnabled) return json({ error: 'Turn on sign-in first: set CANVAS_LOGIN_USER and CANVAS_LOGIN_PASSWORD in the .env file and restart.' }, 409);
    if (body.action === 'invite' || body.action === 'reset') {
      const token = body.action === 'invite' ? await createInvite(body.label) : await createInvite('', body.userId);
      return json({ url: `${originOf(request, url)}/join/${token}` }, 201);
    }
    if (body.action === 'revoke') await revokeInvite(body.id);
    else {
      // The projects first: if this stops halfway, nothing belongs to a user who is gone.
      await handOverProjects(body.userId);
      await removeUser(body.userId);
      await forgetToken(body.userId);
    }
    return json({ ok: true });
  } catch (err) {
    if (err instanceof UserError) return json({ error: err.message }, 400);
    throw err;
  }
};
