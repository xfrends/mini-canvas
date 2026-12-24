/**
 * POST /api/v1/designs/:id/chat
 *   { message, agent?, model?, attachments?, stream?, async? }
 *
 * Sends a message to the agent on design `:id` (that design is made active first).
 * `attachments` = list of `src` values from POST /api/v1/uploads (or { src, width?, height? }).
 *
 * Without `stream`: waits for the agent to finish, then responds with JSON
 *   { ok, reply, steps: [{ tool, ok }], errors, design, canvas }
 * With `stream: true` (or the Accept: text/event-stream header): Server-Sent Events
 *   event: start  { designId, agent }
 *   event: text   { text, final? }            a chunk of the reply
 *   event: tool   { id, name, state }         state = start | ok | error
 *   event: error  { message }
 *   event: done   { code }                    always last; fetch the result via GET /api/v1/designs/:id
 * With `async: true`: responds 202 { job } once the agent has started. The chat goes on without the
 * connection; ask GET /api/v1/jobs/:id for its state and, in the end, the same JSON in `result`.
 * In the other two modes closing the connection stops the agent.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { beginChat, collectChat, createEventTranslator, errorResponse, jobView, startChatJob } from '../../../../../lib/api-actions.ts';
import { originOf } from '../../../../../lib/api-v1.ts';
import { chatEventStream, chatInputSchema } from '../../../../../lib/chat-runner.ts';
import { json, readJsonBody } from '../../../../../lib/http.ts';

export const prerender = false;

/** Attachments may be written in short form as a `src` string. */
const bodySchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== 'object') return value;
    const body = value as { attachments?: unknown };
    if (!Array.isArray(body.attachments)) return value;
    return { ...body, attachments: body.attachments.map((item) => (typeof item === 'string' ? { src: item } : item)) };
  },
  chatInputSchema.extend({ stream: z.boolean().optional(), async: z.boolean().optional() }),
);

export const POST: APIRoute = async ({ params, request, url }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid body.', details: parsed.error.issues }, 400);
  const { stream, async: asJob, ...input } = parsed.data;
  const id = params.id ?? '';
  const origin = originOf(request, url);

  try {
    if (asJob) return json({ job: jobView(await startChatJob(id, input, origin), origin) }, 202);

    if (stream || request.headers.get('accept')?.includes('text/event-stream')) {
      const translate = createEventTranslator();
      return await beginChat(id, input, (chat) =>
        chatEventStream(chat, request, (event, data) => {
          if (event === 'design') return [{ event: 'start', data: { designId: chat.design.id, agent: chat.agent.id } }];
          if (event === 'done') return [{ event: 'done', data }];
          return translate(event, data).map(({ kind, ...rest }) => ({ event: kind, data: rest }));
        }),
      );
    }

    // Normal mode: collect everything, respond once after the agent finishes. The promise is
    // wrapped so that beginChat hands it back instead of waiting for it.
    const { result } = await beginChat(id, input, (chat) => ({ result: collectChat(chat, request.signal, origin) }));
    return json(await result);
  } catch (err) {
    return errorResponse(err);
  }
};
