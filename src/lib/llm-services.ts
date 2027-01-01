/**
 * One conversation with an LLM service, in that service's own format. Three formats:
 *
 * - Claude             the Messages API
 * - OpenAI             the Responses API (its newest models take tools only there)
 * - other services     Chat Completions, which OpenRouter, Gemini, Ollama and many others also speak
 *
 * What the service answered is kept and sent back exactly as it came: the models' hidden reasoning
 * is in it, and the services refuse a history that was edited. So a conversation only ever grows;
 * lib/llm-agent.ts starts a new one when it gets too long.
 */
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { LlmService } from './llm-settings.ts';

export interface Picture {
  mime: string;
  /** base64 */
  data: string;
}
export interface Tool {
  name: string;
  description: string;
  schema: Record<string, unknown>;
}
export interface ToolCall {
  id: string;
  name: string;
  /** null = the service sent something that is not a JSON object. */
  input: Record<string, unknown> | null;
}
export interface ToolAnswer {
  call: ToolCall;
  text: string;
  pictures: Picture[];
  failed: boolean;
}
export interface Usage {
  /** Everything the model read, with what came from the cache. */
  input: number;
  cached: number;
  output: number;
}
export interface Answer {
  calls: ToolCall[];
  usage: Usage;
  /** The service wants the same conversation again, to go on with its own web search. */
  again?: boolean;
  /** Why the answer is not complete; shown to the user. */
  stopped?: string;
  /** False = the conversation cannot be continued from here (a call in it will never be answered). */
  resumable: boolean;
}
export interface Listener {
  text(delta: string): void;
  /** The end of a paragraph of the answer. */
  textEnd(): void;
  /** The service's own web search. */
  search(id: string, state: 'start' | 'ok' | 'error'): void;
}
export interface Request {
  model: string;
  system: string;
  tools: Tool[];
  /** Offer the service's own web search. */
  webSearch: boolean;
  signal: AbortSignal;
  on: Listener;
}
export interface Conversation {
  /** In the service's format; goes to disk as it is. */
  readonly messages: unknown[];
  ask(text: string, pictures: Picture[]): void;
  answer(results: ToolAnswer[], note: string): void;
  next(request: Request): Promise<Answer>;
}

/** Room for one answer, thinking included. */
const MAX_OUTPUT = 32_000;
/** Searches the service may do for one answer of its own. */
const SEARCHES_PER_ANSWER = 5;
const CUT_OFF = 'The answer was cut off: it got longer than the model may write at once.';
const REFUSED = 'The model declined this request for safety reasons. Word it differently, or choose another model.';

const dataUrl = ({ mime, data }: Picture) => `data:${mime};base64,${data}`;

function parseInput(json: string): ToolCall['input'] {
  try {
    const value: unknown = JSON.parse(json || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ---------- Claude ----------

// The address and every way to sign in are given explicitly: the SDKs would otherwise take what they find in the environment.
export const anthropicClient = ({ apiKey, url }: LlmService, options: { timeout?: number; maxRetries?: number } = {}) => new Anthropic({ apiKey, authToken: null, baseURL: url, ...options });

const claudePicture = ({ mime, data }: Picture): Anthropic.Beta.BetaImageBlockParam => ({
  type: 'image',
  source: { type: 'base64', media_type: mime as Anthropic.Beta.BetaBase64ImageSource['media_type'], data },
});

/** Claude 5.5 and later, and every Fable: they hand their progress notes over separately, and can pass a declined request on to another model. */
const handsOverNotes = (model: string) => /^claude-(fable|mythos)-5|^claude-(opus|sonnet)-5-[5-9]/.test(model);
/** Models from before the newest web search. */
const isOldClaude = (model: string) => /^claude-(3|[a-z]+-4-([0-5]$|[0-5]-|20))/.test(model);

function claude(service: LlmService, messages: Anthropic.Beta.BetaMessageParam[]): Conversation {
  const client = anthropicClient(service);
  return {
    messages,
    ask(text, pictures) {
      messages.push({ role: 'user', content: [...pictures.map(claudePicture), { type: 'text', text }] });
    },
    answer(results, note) {
      messages.push({
        role: 'user',
        content: [
          ...results.map(
            ({ call, text, pictures, failed }): Anthropic.Beta.BetaToolResultBlockParam => ({
              type: 'tool_result',
              tool_use_id: call.id,
              // An empty text block is refused, and pictures go only with a tool that worked.
              content: [{ type: 'text', text: text || '(no output)' }, ...(failed ? [] : pictures.map(claudePicture))],
              ...(failed ? { is_error: true } : {}),
            }),
          ),
          ...(note ? [{ type: 'text' as const, text: note }] : []),
        ],
      });
    },
    async next({ model, system, tools, webSearch, signal, on }) {
      const notes = service.official && handsOverNotes(model);
      const stream = client.beta.messages.stream(
        {
          model,
          max_tokens: MAX_OUTPUT,
          // Two cache points: the instructions with the tools (shared by all designs), and the conversation so far.
          system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
          cache_control: { type: 'ephemeral' },
          tools: [
            ...tools.map(({ name, description, schema }): Anthropic.Beta.BetaTool => ({ name, description, input_schema: schema as Anthropic.Beta.BetaTool.InputSchema })),
            ...(webSearch
              ? [
                  isOldClaude(model)
                    ? { type: 'web_search_20250305' as const, name: 'web_search' as const, max_uses: SEARCHES_PER_ANSWER }
                    : // "direct": without the code the newer search can run to filter its results, which needs a container of its own.
                      { type: 'web_search_20260318' as const, name: 'web_search' as const, max_uses: SEARCHES_PER_ANSWER, allowed_callers: ['direct' as const] },
                ]
              : []),
          ],
          messages,
          ...(notes
            ? { thinking: { type: 'adaptive' as const, display: 'updates' as const }, fallbacks: 'default' as const, betas: ['thinking-display-updates-2026-08-18', 'server-side-fallback-2026-07-01'] }
            : /^claude-(opus|sonnet)-4-[6-9]/.test(model)
              ? { thinking: { type: 'adaptive' as const } }
              : {}),
        },
        { signal },
      );
      let writing = false;
      for await (const event of stream) {
        if (event.type === 'content_block_start' && event.content_block.type === 'server_tool_use') on.search(event.content_block.id, 'start');
        else if (event.type === 'content_block_start' && event.content_block.type === 'web_search_tool_result') {
          on.search(event.content_block.tool_use_id, Array.isArray(event.content_block.content) ? 'ok' : 'error');
        } else if (event.type === 'content_block_delta') {
          // With display "updates" the text of a thinking block is a note for the user, not the reasoning.
          const text = event.delta.type === 'text_delta' ? event.delta.text : notes && event.delta.type === 'thinking_delta' ? event.delta.thinking : '';
          if (text) {
            writing = true;
            on.text(text);
          }
        } else if (event.type === 'content_block_stop' && writing) {
          writing = false;
          on.textEnd();
        }
      }
      const message = await stream.finalMessage();
      const { stop_reason: reason } = message;
      const asked = message.content.filter((block) => block.type === 'tool_use');
      if (message.content.length > 0) messages.push({ role: 'assistant', content: message.content as Anthropic.Beta.BetaContentBlockParam[] });
      const usage = {
        input: message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0),
        cached: message.usage.cache_read_input_tokens ?? 0,
        output: message.usage.output_tokens,
      };
      // Only then are the calls complete; at any other stop one may have been cut off.
      if (reason === 'tool_use') return { calls: asked.map(({ id, name, input }) => ({ id, name, input: input as ToolCall['input'] })), usage, resumable: true };
      if (reason === 'pause_turn') return { calls: [], usage, again: true, resumable: true };
      const fine = reason === 'end_turn' || reason === 'stop_sequence';
      return {
        calls: [],
        usage,
        resumable: fine && asked.length === 0 && message.content.length > 0,
        ...(fine ? {} : { stopped: reason === 'refusal' ? REFUSED : reason === 'max_tokens' ? CUT_OFF : `The model stopped early (${reason}).` }),
      };
    },
  };
}

// ---------- OpenAI ----------

export const openaiClient = ({ apiKey, url }: LlmService, options: { timeout?: number; maxRetries?: number } = {}) =>
  new OpenAI({ apiKey: apiKey || 'none', adminAPIKey: null, organization: null, project: null, baseURL: url, ...options });

const inputPicture = (picture: Picture): OpenAI.Responses.ResponseInputImageContent & { detail: 'auto' } => ({ type: 'input_image', image_url: dataUrl(picture), detail: 'auto' });

function openai(service: LlmService, messages: OpenAI.Responses.ResponseInputItem[]): Conversation {
  const client = openaiClient(service);
  return {
    messages,
    ask(text, pictures) {
      messages.push({ role: 'user', content: [...pictures.map(inputPicture), { type: 'input_text', text }] });
    },
    answer(results, note) {
      for (const { call, text, pictures } of results) {
        messages.push({ type: 'function_call_output', call_id: call.id, output: pictures.length > 0 ? [{ type: 'input_text', text }, ...pictures.map(inputPicture)] : text });
      }
      if (note) messages.push({ role: 'user', content: [{ type: 'input_text', text: note }] });
    },
    async next({ model, system, tools, webSearch, signal, on }) {
      const stream = await client.responses.create(
        {
          model,
          instructions: system,
          input: messages,
          max_output_tokens: MAX_OUTPUT,
          tools: [
            ...tools.map(({ name, description, schema }): OpenAI.Responses.FunctionTool => ({ type: 'function', name, description, parameters: schema, strict: false })),
            ...(webSearch ? [{ type: 'web_search' as const }] : []),
          ],
          ...(webSearch ? { max_tool_calls: SEARCHES_PER_ANSWER } : {}),
          // Nothing is kept there: the conversation is stored here, and sent in full each time.
          store: false,
          stream: true,
        },
        { signal },
      );
      let response: OpenAI.Responses.Response | undefined;
      for await (const event of stream) {
        if (event.type === 'response.output_text.delta') on.text(event.delta);
        else if (event.type === 'response.output_text.done') on.textEnd();
        else if (event.type === 'response.output_item.added' && event.item.type === 'web_search_call') on.search(event.item.id, 'start');
        else if (event.type === 'response.output_item.done' && event.item.type === 'web_search_call') on.search(event.item.id, event.item.status === 'failed' ? 'error' : 'ok');
        else if (event.type === 'response.completed' || event.type === 'response.incomplete') response = event.response;
        else if (event.type === 'response.failed') throw new LlmError(event.response.error?.message ?? 'The service could not answer.', event.response.error?.code === 'server_error');
        else if (event.type === 'error') throw new LlmError(event.message, event.code === 'server_error');
      }
      if (!response) throw new LlmError('The connection to the service was lost.', true);
      messages.push(...(response.output as OpenAI.Responses.ResponseInputItem[]));
      const asked = response.output.filter((item) => item.type === 'function_call');
      const usage = { input: response.usage?.input_tokens ?? 0, cached: response.usage?.input_tokens_details?.cached_tokens ?? 0, output: response.usage?.output_tokens ?? 0 };
      if (response.status === 'incomplete') {
        return { calls: [], usage, resumable: false, stopped: response.incomplete_details?.reason === 'content_filter' ? REFUSED : CUT_OFF };
      }
      return { calls: asked.map((item) => ({ id: item.call_id, name: item.name, input: parseInput(item.arguments) })), usage, resumable: true };
    },
  };
}

// ---------- Services that speak Chat Completions ----------

/** What a service may add to a message or a call, and wants back: Gemini's signatures, the reasoning of OpenRouter and DeepSeek. */
type ChatDelta = OpenAI.Chat.ChatCompletionChunk.Choice.Delta & { reasoning_details?: unknown[]; reasoning_content?: string };
type ChatCall = { id: string; type: 'function'; function: { name: string; arguments: string }; extra_content?: unknown };

function compatible(service: LlmService, messages: OpenAI.Chat.ChatCompletionMessageParam[]): Conversation {
  const client = openaiClient(service);
  const picture = (item: Picture): OpenAI.Chat.ChatCompletionContentPartImage => ({ type: 'image_url', image_url: { url: dataUrl(item) } });
  return {
    messages,
    ask(text, pictures) {
      messages.push({ role: 'user', content: pictures.length > 0 ? [{ type: 'text', text }, ...pictures.map(picture)] : text });
    },
    answer(results, note) {
      for (const { call, text } of results) messages.push({ role: 'tool', tool_call_id: call.id, content: text || '(no output)' });
      // A tool message holds only text here: the pictures follow in a message of their own.
      const parts = results.flatMap(({ call, pictures }) =>
        pictures.length > 0 ? [{ type: 'text' as const, text: `[Pictures returned by the tool ${call.name}, not sent by the user:]` }, ...pictures.map(picture)] : [],
      );
      if (note) parts.push({ type: 'text', text: note });
      if (parts.length > 0) messages.push({ role: 'user', content: parts });
    },
    async next({ model, system, tools, signal, on }) {
      const stream = await client.chat.completions.create(
        {
          model,
          messages: [{ role: 'system', content: system }, ...messages],
          // An empty list is refused.
          ...(tools.length > 0 ? { tools: tools.map(({ name, description, schema }) => ({ type: 'function' as const, function: { name, description, parameters: schema } })) } : {}),
          stream: true,
          stream_options: { include_usage: true },
        },
        { signal },
      );
      let text = '';
      let reason: string | null = null;
      let reasoning = '';
      const details: unknown[] = [];
      const calls: ChatCall[] = [];
      const usage: Usage = { input: 0, cached: 0, output: 0 };
      for await (const chunk of stream) {
        if (chunk.usage) Object.assign(usage, { input: chunk.usage.prompt_tokens, cached: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0, output: chunk.usage.completion_tokens });
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        reason = choice.finish_reason ?? reason;
        const delta = (choice.delta ?? {}) as ChatDelta;
        if (delta.content) {
          text += delta.content;
          on.text(delta.content);
        }
        reasoning += delta.reasoning_content ?? '';
        if (Array.isArray(delta.reasoning_details)) details.push(...delta.reasoning_details);
        for (const part of (delta.tool_calls ?? []) as (OpenAI.Chat.ChatCompletionChunk.Choice.Delta.ToolCall & { extra_content?: unknown })[]) {
          // Some services leave out the index and send each call in one piece.
          const at = part.index ?? calls.length;
          const call = (calls[at] ??= { id: part.id || `call_${messages.length}_${at}`, type: 'function', function: { name: '', arguments: '' } });
          call.function.name ||= part.function?.name ?? '';
          call.function.arguments += part.function?.arguments ?? '';
          if (part.extra_content) call.extra_content = part.extra_content;
        }
      }
      if (text) on.textEnd();
      if (reason === null) throw new LlmError('The connection to the service was lost.', true);
      const asked = calls.filter(Boolean);
      // Broken arguments are refused when they are sent back.
      const inputs = asked.map((call) => parseInput(call.function.arguments));
      asked.forEach((call, i) => (call.function.arguments = JSON.stringify(inputs[i] ?? {})));
      messages.push({
        role: 'assistant',
        content: text || null,
        ...(asked.length > 0 ? { tool_calls: asked, ...(reasoning ? { reasoning_content: reasoning } : {}) } : {}),
        ...(details.length > 0 ? { reasoning_details: details } : {}),
      } as OpenAI.Chat.ChatCompletionAssistantMessageParam);
      if (reason === 'length' || reason === 'content_filter') return { calls: [], usage, resumable: false, stopped: reason === 'length' ? CUT_OFF : REFUSED };
      return { calls: asked.map((call, i) => ({ id: call.id, name: call.function.name, input: inputs[i]! })), usage, resumable: asked.length > 0 || text !== '' };
    },
  };
}

/** Go on with the conversation in `messages` (empty = a new one). */
export function openConversation(service: LlmService, messages: unknown[] = []): Conversation {
  if (service.id === 'anthropic') return claude(service, messages as Anthropic.Beta.BetaMessageParam[]);
  if (service.id === 'openai') return openai(service, messages as OpenAI.Responses.ResponseInputItem[]);
  return compatible(service, messages as OpenAI.Chat.ChatCompletionMessageParam[]);
}

// ---------- Errors ----------

/** Something went wrong with the service; the message is for the user. */
export class LlmError extends Error {
  constructor(
    message: string,
    /** Asking again may work. */
    readonly passing = false,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Any failure of a request as an LlmError, without the key in its message. */
export function llmError(error: unknown, service: LlmService, model = service.model): LlmError {
  if (error instanceof LlmError) return error;
  if (!(error instanceof Anthropic.APIError || error instanceof OpenAI.APIError)) {
    return new LlmError(`${service.label} could not be used: ${error instanceof Error ? error.message : String(error)}`, true);
  }
  const { status } = error;
  const code = 'code' in error ? error.code : undefined;
  const say = (message: string) => new LlmError(message, false, status);
  if (status === undefined) return new LlmError(`${service.label} could not be reached at ${service.url}, or the connection was lost.`, true);
  const detail = (service.apiKey ? error.message.replaceAll(service.apiKey, '…') : error.message).replace(/\s+/g, ' ').slice(0, 400);
  if (status === 401) return say(`${service.label} refused the API key. The owner can set another one in Settings, under LLM API.`);
  if (status === 402 || code === 'insufficient_quota') return say(`The credit at ${service.label} is used up. Add credit there, then try again.`);
  if (status === 403) return say(`${service.label} does not allow this with this key: ${detail}`);
  if (status === 404) return say(`${service.label} does not know the model "${model}", or this key may not use it. Choose another model.`);
  if (status === 429) return say(`The rate limit of ${service.label} is reached. Wait a moment, then try again. (${detail})`);
  if (status >= 500) return new LlmError(`${service.label} has a problem at the moment (${status}). Try again in a moment.`, true, status);
  return say(`${service.label} refused the request: ${detail}`);
}

// ---------- Models, and one question ----------

/** Models that can work as the agent, as far as their names tell. */
const OPENAI_AGENT_MODEL = /^(gpt-[5-9]|o\d)(?!.*(audio|image|realtime|transcribe|tts|search|chat-latest))/;

/** The models the service offers, newest first where it says. Throws an LlmError. */
export async function llmModels(service: LlmService): Promise<{ id: string; label: string }[]> {
  const quick = { timeout: 8000, maxRetries: 0 };
  try {
    if (service.id === 'anthropic') {
      const page = await anthropicClient(service, quick).models.list({ limit: 100 });
      return page.data.map(({ id, display_name }) => ({ id, label: display_name || id }));
    }
    const { data } = await openaiClient(service, quick).models.list();
    const models = service.id === 'openai' && service.official ? data.filter(({ id }) => OPENAI_AGENT_MODEL.test(id)) : data;
    return [...models].sort((a, b) => (b.created ?? 0) - (a.created ?? 0)).map(({ id }) => ({ id, label: id }));
  } catch (error) {
    throw llmError(error, service);
  }
}

/** One question, one text answer, without tools. Throws an LlmError. */
export async function askLlm(service: LlmService, question: string, model = service.model, signal = AbortSignal.timeout(3 * 60_000)): Promise<string> {
  const conversation = openConversation(service);
  conversation.ask(question, []);
  let answer = '';
  try {
    const { stopped } = await conversation.next({ model, system: 'You write texts for Mini Canvas, a design app. Answer with the text that is asked for and nothing else.', tools: [], webSearch: false, signal, on: { text: (delta) => (answer += delta), textEnd: () => undefined, search: () => undefined } });
    if (stopped) throw new LlmError(stopped);
  } catch (error) {
    throw llmError(error, service, model);
  }
  return answer;
}
