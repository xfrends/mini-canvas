/**
 * The agent and model a new design starts with (the Settings page). Every design keeps its own
 * choice after that (the pill in the Chat panel); this is only where it begins.
 *
 * Stored in data/agents.json. Read synchronously: it is one small file, and a new design is
 * made in places that cannot wait.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { AGENT_IDS, MODEL_RE } from './agents.ts';
import { dataPath, writeJsonAtomic } from './store.ts';

export const agentDefaultSchema = z.object({
  agent: z.enum(AGENT_IDS).default('claude'),
  /** null = the agent's own default model. */
  model: z.string().regex(MODEL_RE).nullable().default(null),
});
export type AgentDefault = z.infer<typeof agentDefaultSchema>;

const file = () => dataPath('agents.json');

export function readAgentDefault(): AgentDefault {
  try {
    return agentDefaultSchema.parse(JSON.parse(readFileSync(file(), 'utf8')));
  } catch {
    return agentDefaultSchema.parse({});
  }
}

export async function saveAgentDefault(next: AgentDefault): Promise<AgentDefault> {
  const value = agentDefaultSchema.parse(next);
  await writeJsonAtomic(file(), value);
  return value;
}
