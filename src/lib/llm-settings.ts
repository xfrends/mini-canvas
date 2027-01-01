/**
 * The LLM API the agent "API" works with (lib/llm-agent.ts): which service, its key and model.
 * Set by the owner in the Settings page; it replaces an agent CLI on this computer.
 *
 * Stored in data/llm.json, readable by this user only. Only what is set there counts: a key in
 * .env may be meant for one of the CLIs, and using it here would bill it without being asked.
 * Read on every use, so a change counts at once.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { changesOf } from './changes.ts';
import { dataPath, writeJsonAtomic } from './store.ts';

const text = (max: number) => z.string().trim().max(max);
/** A key is sent in a header: one word, nothing outside ASCII. */
const key = text(400).regex(/^[\x21-\x7e]*$/, 'A key has no spaces or special characters.');

/** `model` = used when none is chosen; '' = the user has to name one. */
export const LLM_SERVICES = {
  anthropic: { label: 'Claude (Anthropic)', url: 'https://api.anthropic.com', model: 'claude-opus-5-6' },
  openai: { label: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-6.3-astra' },
  compatible: { label: 'Other service (OpenAI-compatible)', url: '', model: '' },
} as const;
export type LlmServiceId = keyof typeof LLM_SERVICES;

const settingsSchema = z.object({
  service: z.enum(['anthropic', 'openai', 'compatible']).default('anthropic'),
  apiKey: key.default(''),
  model: text(80).regex(/^([A-Za-z0-9][A-Za-z0-9._:/[\]-]*)?$/, 'That is not a model id.').default(''),
  apiUrl: text(400).regex(/^(https?:\/\/\S+)?$/i, 'The service address must start with https://.').default(''),
  /** Invited users may use it too. Off unless the owner turns it on: every message costs them money. */
  guests: z.boolean().default(false),
  /** Key of Tavily, for web search with a service that has none of its own. */
  searchKey: key.default(''),
});
type Settings = z.infer<typeof settingsSchema>;
/** A key left out = keep the stored one; '' = forget it. */
export const llmChangeSchema = changesOf(settingsSchema);

const file = () => dataPath('llm.json');

function stored(): Settings {
  try {
    return settingsSchema.parse(JSON.parse(readFileSync(file(), 'utf8')));
  } catch {
    return settingsSchema.parse({});
  }
}

let queue: Promise<unknown> = Promise.resolve();

export function saveLlm(change: z.infer<typeof llmChangeSchema>): Promise<void> {
  const task = queue.then(async () => {
    const before = stored();
    const next = { ...before, ...change };
    // A key belongs to one service: never send it to another.
    if ((next.service !== before.service || next.apiUrl !== before.apiUrl) && change.apiKey === undefined) next.apiKey = '';
    if (next.service !== before.service && change.model === undefined) next.model = '';
    await writeJsonAtomic(file(), next, 0o600);
  });
  queue = task.catch(() => undefined);
  return task;
}

export interface LlmService {
  id: LlmServiceId;
  label: string;
  apiKey: string;
  url: string;
  model: string;
  /** False = an address of the user's own: what only the real service has (its web search, betas) is left out. */
  official: boolean;
  searchKey: string;
}

/** The service as it can be reached, if only to ask which models it has (`model` may be ''), or why it cannot be yet. */
export function llmConnection(): LlmService | { missing: string } {
  const { service: id, apiKey, model, apiUrl, searchKey } = stored();
  const defaults = LLM_SERVICES[id];
  if (id === 'compatible') {
    // A service on the own network often needs no key.
    if (!apiUrl) return { missing: 'No service address yet.' };
  } else if (!apiKey) return { missing: 'No API key yet.' };
  return { id, label: defaults.label, apiKey, url: (apiUrl || defaults.url).replace(/\/+$/, ''), model: model || defaults.model, official: id !== 'compatible' && !apiUrl, searchKey };
}

/** The service as it is set up, or why it cannot be used yet. */
export function llmService(): LlmService | { missing: string } {
  const service = llmConnection();
  return 'missing' in service || service.model ? service : { missing: 'No model yet. Choose one under Model and save.' };
}

export const llmReady = (): boolean => !('missing' in llmService());

export const guestsMayUseLlm = (): boolean => stored().guests;

const hint = (value: string) => (value ? `…${value.slice(-4)}` : '');

/** What the browser may know: never a key itself, only its last characters. */
export function publicLlm() {
  const { service, apiKey, model, apiUrl, guests, searchKey } = stored();
  const now = llmService();
  return { service, model, apiUrl, guests, keyHint: hint(apiKey), searchKeyHint: hint(searchKey), reachable: !('missing' in llmConnection()), ready: llmReady(), missing: 'missing' in now ? now.missing : '' };
}
