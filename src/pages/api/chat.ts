/**
 * POST /api/chat  { message, agent?, model?, attachments? }  ->  text/event-stream
 *
 * Used by the Chat panel in the browser. Messages always go to the ACTIVE design: its conversation
 * continues in that design's agent CLI, and the agent edits the canvas that belongs to that design.
 * `agent` (claude | codex | antigravity) changes the design's agent; the conversation starts fresh.
 *
 * The SSE events are described in lib/chat-runner.ts (design, claude, agent, error, done).
 * For other apps there is /api/v1/designs/:id/chat.
 */
import type { APIRoute } from 'astro';
import { ChatRejected, chatEventStream, chatInputSchema, prepareChat } from '../../lib/chat-runner.ts';
import { json, readJsonBody } from '../../lib/http.ts';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const parsed = chatInputSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Body must be { message: string }.' }, 400);
  try {
    return chatEventStream(await prepareChat(parsed.data), request);
  } catch (err) {
    if (err instanceof ChatRejected) return json({ error: err.message }, err.status);
    throw err;
  }
};
