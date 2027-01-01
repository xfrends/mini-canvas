/**
 * The connection to KontenRutin of the user who is signed in, and the design they have open (lib/kontenrutin.ts).
 *
 * GET  /api/social                        -> { connected, service, offer, design, job, account?, notice? }
 * POST /api/social { token }              -> connect: tries the token, then stores it. As GET
 * POST /api/social { disconnect: true }   -> as GET
 *
 * The token itself is never sent back.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { currentUserId } from '../../../lib/context.ts';
import { getActiveDesign, readDesignCanvas } from '../../../lib/designs.ts';
import { json, readJsonBody } from '../../../lib/http.ts';
import { type Account, DisconnectedError, PostError, connect, disconnect, mediaOf, readAccount, runningPost, serviceUrl, tokenOf, tokenSchema } from '../../../lib/kontenrutin.ts';

export const prerender = false;

async function view(account: Account | null, notice?: string) {
  const { id, title } = await getActiveDesign();
  const canvas = await readDesignCanvas(id);
  if (!canvas) return json({ error: 'Design not found.' }, 404);
  return json({
    connected: account !== null,
    service: serviceUrl(),
    // The page of KontenRutin for people who come from Mini Canvas.
    offer: `${serviceUrl()}/apps/mini-canvas`,
    design: { id, title, ...mediaOf(canvas) },
    job: runningPost(currentUserId(), id),
    ...(account && { account }),
    ...(notice && { notice }),
  });
}

const failed = (err: unknown) => {
  if (err instanceof PostError) return json({ error: err.message }, err.status);
  throw err;
};

export const GET: APIRoute = async () => {
  const userId = currentUserId();
  const token = await tokenOf(userId);
  try {
    return await view(token ? await readAccount(userId, token) : null);
  } catch (err) {
    return err instanceof DisconnectedError ? view(null, err.message) : failed(err);
  }
};

const bodySchema = z.union([z.object({ disconnect: z.literal(true) }), z.object({ token: z.string().max(200) })]);

export const POST: APIRoute = async ({ request }) => {
  const body = bodySchema.safeParse(await readJsonBody(request));
  if (!body.success) return json({ error: 'Invalid parameters.' }, 400);
  const userId = currentUserId();
  try {
    if ('disconnect' in body.data) {
      await disconnect(userId);
      return await view(null);
    }
    const token = tokenSchema.safeParse(body.data.token);
    if (!token.success) return json({ error: token.error.issues[0]!.message }, 400);
    return await view(await connect(userId, token.data));
  } catch (err) {
    return failed(err);
  }
};
