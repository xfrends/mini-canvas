/**
 * GET  /api/agents -> [{ id, label, command, available, models }]
 *   The supported agent CLIs and which ones are installed on this computer.
 * POST /api/agents { agent, model } -> { agent, model }
 *   Set the agent and model a new design starts with (the Settings page); model null = the
 *   CLI's own default. Designs that exist keep their own choice.
 */
import type { APIRoute } from 'astro';
import { agentDefaultSchema, saveAgentDefault } from '../../lib/agent-settings.ts';
import { listAgents } from '../../lib/agents.ts';
import { json, readJsonBody } from '../../lib/http.ts';

export const prerender = false;

export const GET: APIRoute = async () => json(await listAgents());

export const POST: APIRoute = async ({ request }) => {
  const parsed = agentDefaultSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Unknown agent or model.' }, 400);
  return json(await saveAgentDefault(parsed.data));
};
