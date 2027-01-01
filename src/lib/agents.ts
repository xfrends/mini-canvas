/**
 * Agents available to the Chat panel: the CLIs Claude Code, Codex and Antigravity, and "API",
 * which is no CLI: Mini Canvas works with an LLM service itself (lib/llm-agent.ts), with the key
 * set in Settings.
 *
 * Each CLI runs as a child process (see lib/chat-runner.ts) with the same
 * canvas MCP server. What differs per CLI is summarized here:
 * - the command name and its arguments (including how to resume a conversation)
 * - how to allow the canvas tools without opening up other permissions
 * - the shape of its JSON output, which is translated into a uniform AgentEvent
 *
 * Authentication is entirely up to each CLI; no credentials of theirs are read or
 * stored here.
 */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isMainUser } from './context.ts';
import { llmModels } from './llm-services.ts';
import { guestsMayUseLlm, llmReady, llmService } from './llm-settings.ts';
import { dataDir, dataPath, writeJsonAtomic } from './store.ts';
import { uploadsDirectory } from './uploads.ts';
import './env.ts';

export const AGENT_IDS = ['claude', 'codex', 'antigravity', 'api'] as const;
export type AgentId = (typeof AGENT_IDS)[number];
/** The agents that are a program on this computer. */
export type CliId = Exclude<AgentId, 'api'>;

/** Uniform event sent to the browser for agents other than Claude Code. */
export type AgentEvent =
  | { kind: 'text'; text: string; final?: boolean }
  | { kind: 'tool'; id: string; name: string; state: 'start' | 'ok' | 'error'; /** Why it failed (state 'error'), when the CLI says. */ message?: string }
  | { kind: 'error'; message: string };

/**
 * The readable reason from a failed tool result, whatever shape the CLI reports it in:
 * a string, a list of content blocks ({ type: 'text', text }), or an object with a message.
 */
export function failureText(value: unknown): string {
  const text =
    typeof value === 'string'
      ? value
      : Array.isArray(value)
        ? value.map((block) => (typeof block === 'string' ? block : (block?.text ?? ''))).join(' ')
        : value && typeof value === 'object'
          ? String((value as { message?: unknown; text?: unknown }).message ?? (value as { text?: unknown }).text ?? '')
          : '';
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > 400 ? oneLine.slice(0, 399) + '…' : oneLine;
}

/** Model ids that may be passed to the CLI: no spaces and cannot look like an option. */
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,79}$/;

export interface ModelInfo {
  id: string;
  label: string;
}

export interface RunContext {
  message: string;
  /** Model chosen by the user, or null for the CLI's default model. */
  model: string | null;
  /**
   * Image files the user attached to this message (absolute paths in the uploads
   * folder). The agent may read only that folder, so it can look at the images.
   */
  images: string[];
  /** True if the agent should be able to read the uploads folder (attachments, or files in the upload library). */
  readUploads: boolean;
  /** Id of the previous conversation in this CLI (to resume), or null. */
  resumeId: string | null;
  /** The design the canvas tools work on. */
  designId: string;
  /**
   * True = the message comes from an invited user: leave out the settings and tools the main user
   * added to this CLI for themselves (their other MCP servers, connected apps).
   */
  guest: boolean;
  /** Who the message comes from: the canvas tools show the templates of this user. */
  userId: string;
  /** Project root: where mcp.json, mcp-server/, and the agent instruction files live. */
  root: string;
}

export interface CliAgent {
  id: CliId;
  label: string;
  /**
   * True = invited users cannot choose it: it can read any file in this folder, and there is no
   * sure way to keep it from the accounts and keys.
   */
  mainUserOnly?: boolean;
  /** Command name on PATH (can be overridden with an environment variable). */
  bin: string;
  /** CLI arguments. Always an array without a shell, so the message is never interpreted by a shell. */
  args(ctx: RunContext): string[];
  /** Models this CLI offers; an empty list if they can't be fetched. */
  models(): Promise<ModelInfo[]>;
  /** Setup before running (e.g. writing that CLI's own MCP config file). */
  prepare?(ctx: RunContext): Promise<void>;
  /** Conversation id from an output event, if any. */
  conversationId(event: any): string | undefined;
  /** True if the event shows the agent has started working/answering. */
  answered(event: any): boolean;
  /**
   * Translate an event into the uniform shape. Absent for Claude Code: its
   * raw events are passed through as is so text can stream per token.
   */
  translate?(event: any): AgentEvent[];
  /**
   * A clearer message for recognized stderr content (not signed in, tool denied);
   * null if not recognized. Used both when the CLI fails and when it exits with code 0.
   */
  stderrHint?(stderr: string): string | null;
}

/** Run a short command (no shell) and return its stdout; an empty string on failure. */
function run(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : stdout));
  });
}

/**
 * Canvas MCP server command. The data folder and the design are passed as arguments, not via env:
 * not every CLI forwards environment variables to the MCP server, and without them the server
 * could write to the wrong folder or design.
 */
const MCP_COMMAND = 'node';
export const mcpArgs = (root: string, design: string[]) => [
  '--import', 'tsx',
  path.join(root, 'mcp-server/index.ts'),
  '--data-dir', dataDir(),
  ...design,
];

/**
 * Files the agents must not read, although they are in the folder the agents run in: the accounts
 * and keys, and the designs of other users. (The canvas tools give an agent its own design.)
 */
const privateFiles = (root: string) => [
  path.join(root, '.env*'),
  ...['*.json', 'canvases/**', 'history/**', 'voice-scripts/**', 'templates/**', 'conversations/**'].map((name) => dataPath(name)),
];

// ---------- Claude Code ----------

const claude: CliAgent = {
  id: 'claude',
  label: 'Claude Code',
  bin: process.env.CLAUDE_BIN ?? 'claude',
  // The message goes after "--" so a message starting with "-" isn't taken as a CLI option.
  args: ({ message, model, readUploads, resumeId, root, designId, userId, guest }) => [
    '-p',
    ...(model ? ['--model', model] : []),
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages', // per-token text deltas -> smooth streaming in the UI
    '--mcp-config', JSON.stringify({ mcpServers: { canvas: { command: MCP_COMMAND, args: mcpArgs(root, ['--design', designId, '--user', userId]) } } }),
    '--strict-mcp-config', // only the canvas MCP server; ignore the user's other MCP servers
    // The only built-in tools there are: no terminal, no searching or writing files, whatever this
    // computer's own Claude Code settings allow.
    '--tools', 'Read,WebFetch,WebSearch,ToolSearch',
    '--disallowedTools', ...privateFiles(root).map((file) => `Read(/${file})`),
    ...(guest ? ['--setting-sources', 'project'] : []),
    // Only the canvas tools and web reading (read-only) need no permission; anything else is denied.
    '--allowedTools', 'mcp__canvas__*', 'WebFetch', 'WebSearch',
    // Attachments or library files -> may read the uploads folder ("//" = absolute path), nothing more.
    ...(readUploads ? [`Read(/${uploadsDirectory()}/**)`] : []),
    ...(resumeId ? ['--resume', resumeId] : []),
    '--',
    message,
  ],
  // Official CLI aliases; each always points to the latest version of its model family.
  models: async () => [
    { id: 'fable', label: 'Fable' },
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
    { id: 'haiku', label: 'Haiku' },
  ],
  conversationId: (event) => (typeof event.session_id === 'string' ? event.session_id : undefined),
  answered: (event) => event.type === 'assistant',
};

/**
 * Translator from Claude Code output to AgentEvent, for API v1 (the Chat panel in the
 * browser uses the raw events). One translator per chat turn because it remembers
 * the names of the tools currently running.
 */
export function createClaudeTranslator(): (event: any) => AgentEvent[] {
  const toolNames = new Map<string, string>();
  let textOpen = false; // true while an answer text block is streaming
  return (event) => {
    if (event.parent_tool_use_id) return []; // belongs to a sub-agent
    if (event.type === 'stream_event') {
      const inner = event.event;
      if (inner?.type === 'content_block_delta' && inner.delta?.type === 'text_delta') {
        textOpen = true;
        return [{ kind: 'text', text: String(inner.delta.text) }];
      }
      if (inner?.type === 'content_block_start' && inner.content_block?.type === 'tool_use') {
        const { id, name } = inner.content_block;
        if (name === 'ToolSearch') return []; // internal CLI step
        toolNames.set(id, String(name).replace(/^mcp__canvas__/, ''));
        return [{ kind: 'tool', id, name: toolNames.get(id)!, state: 'start' }];
      }
      // The end of a text block closes one answer paragraph (tool/thinking blocks need no report).
      if (inner?.type === 'content_block_stop' && textOpen) {
        textOpen = false;
        return [{ kind: 'text', text: '', final: true }];
      }
      return [];
    }
    if (event.type === 'user' && Array.isArray(event.message?.content)) {
      return event.message.content
        .filter((block: any) => block.type === 'tool_result' && toolNames.has(block.tool_use_id))
        .map((block: any) => ({
          kind: 'tool' as const,
          id: block.tool_use_id,
          name: toolNames.get(block.tool_use_id)!,
          state: block.is_error ? ('error' as const) : ('ok' as const),
          ...(block.is_error ? { message: failureText(block.content) } : {}),
        }));
    }
    if (event.type === 'result' && event.is_error) {
      return [{ kind: 'error', message: typeof event.result === 'string' ? event.result : 'The agent stopped with an error.' }];
    }
    return [];
  };
}

// ---------- Codex CLI ----------

/** TOML value for the `-c key=value` option; JSON strings/arrays are valid TOML too. */
const toml = (value: unknown) => JSON.stringify(value);

/** Codex features that are off: running commands, and what reaches beyond the canvas. */
export const CODEX_LOCKED = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'computer_use', 'in_app_browser', 'multi_agent'].flatMap((feature) => ['--disable', feature]);

const codex: CliAgent = {
  id: 'codex',
  label: 'Codex CLI',
  bin: process.env.CODEX_BIN ?? 'codex',
  args: ({ message, model, images, resumeId, root, designId, userId, guest }) => [
    'exec',
    ...(resumeId ? ['resume'] : []),
    ...CODEX_LOCKED,
    ...(guest ? ['--ignore-user-config'] : []),
    '--json',
    '--skip-git-repo-check',
    ...images.flatMap((file) => ['-i', file]), // attached images are sent to the model too
    // No file writes, no approval prompts: anything that needs permission is denied automatically...
    '-c', 'sandbox_mode="read-only"',
    '-c', 'approval_policy="never"',
    ...(model ? ['-c', `model=${toml(model)}`] : []),
    // ...except the canvas MCP server's tools, which are approved up front.
    '-c', `mcp_servers.canvas.command=${toml(MCP_COMMAND)}`,
    '-c', `mcp_servers.canvas.args=${toml(mcpArgs(root, ['--design', designId, '--user', userId]))}`,
    '-c', `mcp_servers.canvas.cwd=${toml(root)}`,
    '-c', `mcp_servers.canvas.env={CANVAS_DATA_DIR=${toml(dataDir())}}`,
    '-c', 'mcp_servers.canvas.default_tools_approval_mode="approve"',
    '--',
    ...(resumeId ? [resumeId] : []),
    message,
  ],
  async models() {
    try {
      const catalog = JSON.parse(await run(codex.bin, ['debug', 'models'])) as { models?: any[] };
      return (catalog.models ?? [])
        .filter((m) => m.visibility === 'list' && typeof m.slug === 'string' && MODEL_RE.test(m.slug))
        .map((m) => ({ id: m.slug, label: String(m.display_name ?? m.slug) }));
    } catch {
      return [];
    }
  },
  conversationId: (event) =>
    event.type === 'thread.started' && typeof event.thread_id === 'string' ? event.thread_id : undefined,
  answered: (event) => event.type === 'item.completed',
  translate(event) {
    if (event.type === 'error' && typeof event.message === 'string') {
      return [{ kind: 'error', message: event.message }];
    }
    if (event.type === 'turn.failed') {
      return [{ kind: 'error', message: String(event.error?.message ?? 'Codex stopped with an error.') }];
    }
    const item = event.item;
    if (!item || (event.type !== 'item.started' && event.type !== 'item.completed')) return [];
    const done = event.type === 'item.completed';

    if (item.type === 'agent_message') {
      return done && item.text ? [{ kind: 'text', text: String(item.text), final: true }] : [];
    }
    // Tools: canvas MCP, web search, or shell commands (the last is denied by the sandbox if it writes).
    const name =
      item.type === 'mcp_tool_call'
        ? String(item.tool)
        : item.type === 'web_search'
          ? 'web_search'
          : item.type === 'command_execution'
            ? 'shell'
            : null;
    if (!name) return [];
    const failed = item.status === 'failed' || Boolean(item.error);
    return [
      {
        kind: 'tool',
        id: String(item.id),
        name,
        state: !done ? 'start' : failed ? 'error' : 'ok',
        ...(done && failed ? { message: failureText(item.error?.message ?? item.error ?? item.result?.content) } : {}),
      },
    ];
  },
};

// ---------- Antigravity CLI ----------

/**
 * Written following the docs for `agy` headless mode (antigravity.google/docs/cli/headless).
 * MCP tools in Antigravity need permission; permission for the canvas tools is granted per turn
 * via --settings, so the user's own settings are not changed.
 */
const AGY_RULES =
  '[Rules for this environment: you may only use the tools of the "canvas" MCP server, read web pages, ' +
  'and view attached files. Do not run terminal commands, write or edit files, ' +
  'or open a browser: all of these are denied and your turn will end without an answer. If something ' +
  'cannot be done with the allowed tools, just explain that to the user.]';

/**
 * The design Antigravity's canvas tools work on, named in a file: the CLI may keep its MCP server
 * running between turns, so an argument could be of an earlier turn. One Antigravity turn runs at a
 * time (lib/chat-runner.ts).
 */
const agyDesignFile = () => dataPath('antigravity-design.txt');

const antigravity: CliAgent = {
  id: 'antigravity',
  label: 'Antigravity',
  mainUserOnly: true,
  bin: process.env.AGY_BIN ?? 'agy',
  args: ({ message, model, readUploads, resumeId }) => [
    '--output-format', 'stream-json',
    ...(model ? ['--model', model] : []),
    // Permissions for this turn only (not saved to the user's settings).
    '--settings', JSON.stringify({
      permissions: {
        // Allowed: the canvas tools, reading web pages, and (with attachments) the uploads folder.
        allow: ['mcp(canvas/*)', 'read_url(*)', ...(readUploads ? [`read_file(${uploadsDirectory()})`] : [])],
        // Not allowed: shell commands, writing files (allowed by default inside the project),
        // and controlling the browser.
        deny: ['command(*)', 'write_file(*)', 'execute_url(*)'], // reading: see mainUserOnly
      },
    }),
    ...(resumeId ? ['--conversation', resumeId] : []),
    // A denied tool ends the turn without an answer, so the limits are stated up front
    // so the agent doesn't try them.
    '-p', `${AGY_RULES}\n\n${message}`,
  ],
  // `agy models` prints one model per line: "<id>\t<name>".
  async models() {
    const lines = (await run(antigravity.bin, ['models'])).split('\n');
    return lines
      .map((line) => line.split('\t'))
      .filter((cols) => cols.length >= 2 && MODEL_RE.test(cols[0]!.trim()))
      .map((cols) => ({ id: cols[0]!.trim(), label: cols[1]!.trim() }));
  },
  // Antigravity reads the MCP server list from <workspace>/.agents/mcp_config.json.
  async prepare({ root, designId }) {
    await writeFile(agyDesignFile(), designId, 'utf8');
    const dir = path.join(root, '.agents');
    await mkdir(dir, { recursive: true });
    await writeJsonAtomic(path.join(dir, 'mcp_config.json'), {
      mcpServers: {
        canvas: { command: MCP_COMMAND, args: mcpArgs(root, ['--design-file', agyDesignFile()]), cwd: root, env: { CANVAS_DATA_DIR: dataDir() } },
      },
    });
  },
  conversationId(event) {
    const id = event.conversation_id ?? event.init?.conversation_id ?? event.step_update?.conversation_id;
    return typeof id === 'string' ? id : undefined;
  },
  answered: (event) => event.event === 'step_update' && (event.step_update ?? event).step_type === 'agent_response',
  translate(event) {
    if (event.event === 'result') {
      const result = event.result ?? event;
      return result.status === 'ERROR'
        ? [{ kind: 'error', message: String(result.error || 'Antigravity stopped with an error.') }]
        : [];
    }
    if (event.event !== 'step_update') return [];
    const step = event.step_update ?? event;
    const done = step.state === 'DONE';

    if (step.step_type === 'agent_response') {
      const text = typeof step.text_delta === 'string' ? step.text_delta : '';
      return text || done ? [{ kind: 'text', text, final: done }] : [];
    }
    if (step.step_type === 'tool') {
      const info = step.tool_info ?? {};
      // MCP tools are called via `call_mcp_tool`; show the real tool name.
      const name = String(info.parameters?.ToolName ?? step.tool_name ?? info.name ?? 'tool');
      return [
        {
          kind: 'tool',
          id: `step-${step.step_index}`,
          name,
          state: !done ? 'start' : info.error ? 'error' : 'ok',
          ...(done && info.error ? { message: failureText(info.error) } : {}),
        },
      ];
    }
    return [];
  },
  stderrHint(stderr) {
    if (/authentication required|authentication failed/i.test(stderr)) {
      return 'Antigravity is not signed in. Run `agy` once in a terminal to sign in, then resend your message.';
    }
    const denied = stderr.match(/required the "([a-z_]+)" permission/i)?.[1];
    if (denied) {
      const what: Record<string, string> = {
        command: 'run a terminal command',
        write_file: 'write a file',
        execute_url: 'open a browser',
      };
      return (
        `Antigravity tried to ${what[denied] ?? `use the "${denied}" permission`}, which is not allowed in this app, ` +
        'so its turn stopped. Resend your request, with more specific wording if needed.'
      );
    }
    if (/permission|denied|approval/i.test(stderr)) {
      return `Antigravity denied a tool. CLI message: ${stderr.trim().slice(-400)}`;
    }
    return null;
  },
};

// ---------- LLM API ----------

/** More than this is no list to choose from (OpenRouter has hundreds): then there is the model set in Settings. */
const MAX_API_MODELS = 60;

const api = {
  id: 'api' as const,
  label: 'API',
  async models(): Promise<ModelInfo[]> {
    const service = llmService();
    if ('missing' in service) return [];
    const models = (await llmModels(service)).filter(({ id }) => MODEL_RE.test(id));
    return models.length <= MAX_API_MODELS ? models : [{ id: service.model, label: service.model }];
  },
};

export type AgentDef = CliAgent | typeof api;

export const AGENTS = { claude, codex, antigravity, api } satisfies Record<AgentId, AgentDef>;

/** False = only the owner of this Mini Canvas can use it. */
export const mayUseAgent = (id: AgentId): boolean => isMainUser() || (id === 'api' ? guestsMayUseLlm() : !(AGENTS[id] as CliAgent).mainUserOnly);

// ---------- Availability detection ----------

/** The executable file `bin` stands for (itself, or the first one found on PATH), or null. */
async function findBin(bin: string): Promise<string | null> {
  const candidates = bin.includes(path.sep)
    ? [bin]
    : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, bin));
  for (const candidate of candidates) {
    try {
      // Must be a file (folders also pass the X_OK test) and executable.
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

const isInstalled = async (bin: string) => (await findBin(bin)) !== null;

/** Version numbers are cached: asking means running the CLI. */
const versionCache = new Map<string, { at: number; version: string }>();

/**
 * Where an agent's CLI is on this computer and which version it is, for the Settings page.
 * `path` is null when it is not installed; `version` is '' when the CLI does not say.
 */
export async function agentInstall(id: CliId): Promise<{ path: string | null; version: string; envVar: string }> {
  const envVar = { claude: 'CLAUDE_BIN', codex: 'CODEX_BIN', antigravity: 'AGY_BIN' }[id];
  const found = await findBin(AGENTS[id].bin);
  if (!found) return { path: null, version: '', envVar };
  const cached = versionCache.get(found);
  if (cached && Date.now() - cached.at < MODELS_TTL_MS) return { path: found, version: cached.version, envVar };
  // "2.1.3 (Claude Code)", "codex-cli 0.16.0", "1.5.27": keep the number.
  const version = (await run(found, ['--version'])).split('\n')[0]?.match(/\d+(\.\d+)+[\w.-]*/)?.[0] ?? '';
  if (version) versionCache.set(found, { at: Date.now(), version });
  return { path: found, version, envVar };
}

/** Can it work: the CLI is installed, or the API is set up. */
export const isAgentAvailable = async (id: AgentId): Promise<boolean> => (id === 'api' ? llmReady() : isInstalled(AGENTS[id].bin));

/** The model list is cached briefly: fetching it means running the CLI (and sometimes the network). */
const MODELS_TTL_MS = 10 * 60 * 1000;
const modelCache = new Map<AgentId, { at: number; models: ModelInfo[] }>();
/** The settings of the API changed: ask its service again. */
export const forgetApiModels = (): void => void modelCache.delete('api');

export async function listModels(id: AgentId): Promise<ModelInfo[]> {
  const cached = modelCache.get(id);
  if (cached && Date.now() - cached.at < MODELS_TTL_MS) return cached.models;
  const models = await AGENTS[id].models().catch(() => []);
  if (models.length > 0) modelCache.set(id, { at: Date.now(), models }); // failures are not cached
  return models;
}

/** All agents: whether each can be used here, and the models that can be chosen. `command` is '' for the API. */
export function listAgents(): Promise<
  { id: AgentId; label: string; command: string; available: boolean; models: ModelInfo[] }[]
> {
  return Promise.all(
    AGENT_IDS.map(async (id) => {
      const available = await isAgentAvailable(id);
      return {
        id,
        label: AGENTS[id].label,
        command: id === 'api' ? '' : path.basename(AGENTS[id].bin),
        available,
        models: available ? await listModels(id) : [],
      };
    }),
  );
}
