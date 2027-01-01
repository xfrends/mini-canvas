/**
 * The LLM API behind the agent "API" (the Settings page; lib/llm-settings.ts). Owner only.
 *
 * GET  /api/llm -> { service, model, apiUrl, guests, keyHint, searchKeyHint, reachable, ready, missing }; a key
 *      itself is never sent back, only its last characters
 * GET  /api/llm?models -> { models: [{ id, label }] }, asked from the service
 * POST /api/llm { service?, apiKey?, model?, apiUrl?, guests?, searchKey? } -> as GET. A key left out is kept, "" forgets it.
 * POST /api/llm { action: "test" } -> { ok, answer }: one short question to the service as it is stored (costs next to nothing)
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { readAgentDefault, saveAgentDefault } from '../../lib/agent-settings.ts';
import { forgetApiModels } from '../../lib/agents.ts';
import { requireMainUser } from '../../lib/context.ts';
import { forgetModels } from '../../lib/designs.ts';
import { json, readJsonBody } from '../../lib/http.ts';
import { LlmError, askLlm, llmModels } from '../../lib/llm-services.ts';
import { llmChangeSchema, llmConnection, llmService, publicLlm, saveLlm, type LlmService } from '../../lib/llm-settings.ts';

export const prerender = false;

const testSchema = z.object({ action: z.literal('test') });

/** Ask the service something; its failure is an answer for the page, not a crash. */
async function ask<T extends object>(task: (service: LlmService) => Promise<T>, service = llmService()): Promise<Response> {
  if ('missing' in service) return json({ error: service.missing }, 400);
  try {
    return json(await task(service));
  } catch (error) {
    if (error instanceof LlmError) return json({ error: error.message }, 502);
    throw error;
  }
}

export const GET: APIRoute = ({ url }) => {
  requireMainUser();
  return url.searchParams.has('models') ? ask(async (service) => ({ models: await llmModels(service) }), llmConnection()) : json(publicLlm());
};

export const POST: APIRoute = async ({ request }) => {
  requireMainUser();
  const body = await readJsonBody(request);
  if (testSchema.safeParse(body).success) {
    return ask(async (service) => ({ ok: true, answer: (await askLlm(service, 'This is a test of the connection. Answer with the single word: ready', undefined, AbortSignal.timeout(60_000))).trim().slice(0, 200) }));
  }
  const parsed = llmChangeSchema.safeParse(body);
  if (!parsed.success) return json({ error: parsed.error.issues.find((issue) => issue.code === 'invalid_format')?.message ?? 'Invalid settings.' }, 400);
  const before = publicLlm();
  await saveLlm(parsed.data);
  const after = publicLlm();
  forgetApiModels();
  if (after.service !== before.service || after.apiUrl !== before.apiUrl) {
    // The models chosen in designs are those of the service before.
    await forgetModels('api');
    const first = readAgentDefault();
    if (first.agent === 'api' && first.model) await saveAgentDefault({ agent: 'api', model: null });
  }
  return json(publicLlm());
};
