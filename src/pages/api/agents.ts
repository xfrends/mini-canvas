/**
 * GET  /api/agents -> [{ id, label, command, available, models }]
 *   The supported agents and which ones can be used: a CLI that is installed, the LLM API if it is set up.
 * POST /api/agents { agent, model } -> { agent, model }
 *   Set the agent and model a new design starts with (the Settings page); model null = the
 *   CLI's own default. Main user only. Designs that exist keep their own choice.
 */
import type { APIRoute } from 'astro';
import { agentDefaultSchema, saveAgentDefault } from '../../lib/agent-settings.ts';
import { listAgents, mayUseAgent } from '../../lib/agents.ts';
import { requireMainUser } from '../../lib/context.ts';
import { json, readJsonBody } from '../../lib/http.ts';

export const prerender = false;

export const GET: APIRoute = async () => json((await listAgents()).filter((agent) => mayUseAgent(agent.id)));

export const POST: APIRoute = async ({ request }) => {
  requireMainUser();
  const parsed = agentDefaultSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Unknown agent or model.' }, 400);
  return json(await saveAgentDefault(parsed.data));
};
