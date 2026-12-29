/**
 * The Chat panel in the browser.
 *
 * POST   /api/chat  { message, agent?, model?, attachments?, turn? }  ->  text/event-stream
 * GET    /api/chat                    the open design's latest turn: { turn: { id, designId, message, running } | null }
 * GET    /api/chat?turn=<id>&from=N   follow a turn again after a dropped connection, from event N
 * DELETE /api/chat?turn=<id>          stop it
 *
 * Messages always go to the design the user has open: its conversation continues in that design's agent CLI,
 * and the agent edits the canvas that belongs to that design. `agent` (claude | codex |
 * antigravity) changes the design's agent; the conversation starts fresh.
 *
 * A turn keeps running when the connection drops; only DELETE stops it. `turn` is an id chosen by
 * the panel. The SSE events are described in lib/chat-runner.ts (design, claude, agent, error, done).
 * For other apps there is /api/v1/designs/:id/chat.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { ChatRejected, chatInputSchema, designOfTurn, followTurn, prepareChat, startTurn, stopTurn, turnInfo } from '../../lib/chat-runner.ts';
import { currentDesignId } from '../../lib/context.ts';
import { canOpenDesign } from '../../lib/designs.ts';
import { json, readJsonBody } from '../../lib/http.ts';

export const prerender = false;

const inputSchema = chatInputSchema.extend({ turn: z.uuid().optional() });
const unknownTurn = () => json({ error: 'This chat turn is no longer known.' }, 404);

/** True if the turn exists and works on a design this user can open. */
async function mayUse(turn: string): Promise<boolean> {
  const designId = designOfTurn(turn);
  return designId !== undefined && (await canOpenDesign(designId));
}

export const POST: APIRoute = async ({ request }) => {
  const parsed = inputSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Body must be { message: string }.' }, 400);
  const { turn: id = crypto.randomUUID(), ...input } = parsed.data;
  try {
    startTurn(await prepareChat(input), id);
    return followTurn(id) ?? unknownTurn();
  } catch (err) {
    if (err instanceof ChatRejected) return json({ error: err.message }, err.status);
    throw err;
  }
};

export const GET: APIRoute = async ({ url }) => {
  const id = url.searchParams.get('turn');
  if (!id) return json({ turn: turnInfo(currentDesignId()) });
  if (!(await mayUse(id))) return unknownTurn();
  const from = Number(url.searchParams.get('from') ?? 0);
  return followTurn(id, Number.isInteger(from) && from > 0 ? from : 0) ?? unknownTurn();
};

export const DELETE: APIRoute = async ({ url }) => {
  const id = url.searchParams.get('turn') ?? '';
  if (!(await mayUse(id))) return unknownTurn();
  stopTurn(id);
  return json({ ok: true });
};
