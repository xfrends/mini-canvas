/**
 * GET  /api/agents -> [{ id, label, command, available, models }]
 *   The supported agent CLIs and which ones are installed on this computer.
 * POST /api/agents { agent, model } -> { agent, model }
 *   Set the agent and model a new design starts with (the Settings page); model null = the
 *   CLI's own default. Main user only. Designs that exist keep their own choice.
 */
import type { APIRoute } from 'astro';
import { agentDefaultSchema, saveAgentDefault } from '../../lib/agent-settings.ts';
import { AGENTS, listAgents } from '../../lib/agents.ts';
import { isMainUser, requireMainUser } from '../../lib/context.ts';
import { json, readJsonBody } from '../../lib/http.ts';

export const prerender = false;

export const GET: APIRoute = async () => {
  const agents = await listAgents();
  return json(isMainUser() ? agents : agents.filter((agent) => !AGENTS[agent.id].mainUserOnly));
};

export const POST: APIRoute = async ({ request }) => {
  requireMainUser();
  const parsed = agentDefaultSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Unknown agent or model.' }, 400);
  return json(await saveAgentDefault(parsed.data));
};
