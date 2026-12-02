/**
 * POST /api/v1/designs/:id/chat
 *   { message, agent?, model?, attachments?, stream? }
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
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { createClaudeTranslator, type AgentEvent } from '../../../../../lib/agents.ts';
import { activate, canvasView, findDesign, notFound, originOf, designView } from '../../../../../lib/api-v1.ts';
import { readCanvas } from '../../../../../lib/canvas.ts';
import {
  ChatRejected,
  chatEventStream,
  chatInputSchema,
  prepareChat,
  runChat,
  type ChatEventName,
} from '../../../../../lib/chat-runner.ts';
import { json, readJsonBody } from '../../../../../lib/http.ts';
import { getDesigns } from '../../../../../lib/designs.ts';

export const prerender = false;

/** Attachments may be written in short form as a `src` string. */
const bodySchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== 'object') return value;
    const body = value as { attachments?: unknown };
    if (!Array.isArray(body.attachments)) return value;
    return { ...body, attachments: body.attachments.map((item) => (typeof item === 'string' ? { src: item } : item)) };
  },
  chatInputSchema.extend({ stream: z.boolean().optional() }),
);

export const POST: APIRoute = async ({ params, request, url }) => {
  const found = await findDesign(params.id);
  if (!found) return notFound();
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid body.', details: parsed.error.issues }, 400);
  const { stream, ...input } = parsed.data;

  const refused = await activate(found.design.id, found.activeId);
  if (refused) return refused;

  let chat;
  try {
    chat = await prepareChat(input);
  } catch (err) {
    if (err instanceof ChatRejected) return json({ error: err.message }, err.status);
    throw err;
  }

  // Every CLI is translated to a uniform shape, so clients don't need to know which agent answered.
  const translateClaude = createClaudeTranslator();
  const toAgentEvents = (event: ChatEventName, data: unknown): AgentEvent[] => {
    if (event === 'agent') return [data as AgentEvent];
    if (event === 'error') return [{ kind: 'error', message: (data as { message: string }).message }];
    if (event !== 'claude') return [];
    try {
      return translateClaude(JSON.parse(data as string));
    } catch {
      return [];
    }
  };
  const canvasNow = async () => canvasView(originOf(request, url), chat.design.id, await readCanvas());

  if (stream || request.headers.get('accept')?.includes('text/event-stream')) {
    return chatEventStream(chat, request, (event, data) => {
      if (event === 'design') return [{ event: 'start', data: { designId: chat.design.id, agent: chat.agent.id } }];
      if (event === 'done') return [{ event: 'done', data }];
      return toAgentEvents(event, data).map(({ kind, ...rest }) => ({ event: kind, data: rest }));
    });
  }

  // Normal mode: collect everything, respond once after the agent finishes.
  const paragraphs: string[] = [];
  let current = '';
  const steps = new Map<string, { tool: string; ok: boolean }>();
  const errors: string[] = [];
  let code: number | null = null;
  const closeParagraph = () => {
    if (current.trim()) paragraphs.push(current.trim());
    current = '';
  };

  await runChat(chat, request.signal, (event, data) => {
    if (event === 'done') code = (data as { code: number | null }).code;
    for (const item of toAgentEvents(event, data)) {
      if (item.kind === 'text') {
        current += item.text;
        if (item.final) closeParagraph();
      } else if (item.kind === 'tool') {
        closeParagraph();
        steps.set(item.id, { tool: item.name, ok: item.state !== 'error' });
      } else {
        errors.push(item.message);
      }
    }
  });
  closeParagraph();

  const store = await getDesigns();
  const design = store.designs.find((s) => s.id === chat.design.id) ?? chat.design;
  return json({
    ok: code === 0 && errors.length === 0,
    reply: paragraphs.join('\n\n'),
    steps: [...steps.values()],
    errors,
    design: designView(design, store.activeId),
    canvas: await canvasNow(),
  });
};
