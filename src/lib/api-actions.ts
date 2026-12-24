/**
 * What the API for other applications can do, shared by its two doors: the REST endpoints
 * (/api/v1/...) and the MCP endpoint (/api/v1/mcp). Problems are thrown as ApiError.
 *
 * Long work can run as a job: it goes on when the client disconnects, and the client asks for
 * its state with the job's id. Jobs live in this server process only (a restart forgets them).
 */
import { z } from 'zod';
import { createClaudeTranslator, type AgentEvent } from './agents.ts';
import { canvasView, designView } from './api-v1.ts';
import { emptyCanvas, presetSchema, readCanvas } from './canvas.ts';
import { ChatRejected, prepareChat, runChat, type ChatEventName, type ChatInput, type PreparedChat } from './chat-runner.ts';
import { ExtractError, extractDesignSystem } from './design-extract.ts';
import { DEFAULT_COLORS, designSystemSchema, type DesignSystem } from './design-system.ts';
import { DESIGN_ID_RE, createDesign, getDesigns, isChatRunning, readDesignCanvas, switchDesign } from './designs.ts';
import { json } from './http.ts';
import { exportStatus, startExport } from './video-jobs.ts';
import { VideoError, videoToolsAvailable } from './videos.ts';

/** A refused request; `status` = the HTTP code, the message is safe to show. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The JSON answer for an ApiError; anything else is thrown on. */
export function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) return json({ error: err.message }, err.status);
  throw err;
}

const BUSY = 'The agent is still working. Try again once it finishes.';
const NO_DESIGN = 'Design not found.';

// ---------- Designs ----------

export const createDesignSchema = z.object({
  title: z.string().max(200).optional(),
  preset: presetSchema.optional(),
  designSystem: designSystemSchema.optional(),
  designSystemUrl: z.string().trim().min(1).max(500).optional(),
});

const DEFAULT_DESIGN_SYSTEM: DesignSystem = {
  name: 'Default',
  source: 'api',
  colors: DEFAULT_COLORS,
  fontFamily: 'sans',
  notes: '',
};

/** Create a design (it becomes the active one). */
export async function createFromApi(input: z.infer<typeof createDesignSchema>, origin: string) {
  if (isBusy()) throw new ApiError(BUSY, 409);
  let designSystem = input.designSystem ?? DEFAULT_DESIGN_SYSTEM;
  if (!input.designSystem && input.designSystemUrl) {
    try {
      const { detectedColors: _ignored, ...extracted } = await extractDesignSystem(input.designSystemUrl);
      designSystem = extracted;
    } catch (err) {
      throw new ApiError(`designSystemUrl: ${err instanceof ExtractError ? err.message : 'Failed to read the website.'}`, 422);
    }
    // Reading the site takes a while; an agent may have started meanwhile.
    if (isBusy()) throw new ApiError(BUSY, 409);
  }
  const store = await createDesign(designSystem, { title: input.title, preset: input.preset });
  const design = store.designs.find((s) => s.id === store.activeId)!;
  return { design: designView(design, store.activeId), canvas: canvasView(origin, design.id, await readCanvas()) };
}

// ---------- Chat ----------

/** True from the moment a chat is accepted until its agent process runs (then isChatRunning is). */
let starting = false;
const isBusy = () => starting || isChatRunning();

/**
 * Make design `id` active, prepare the chat and hand it to `run`, which must start it (runChat)
 * right away. Of two requests at the same moment only one gets through; the other gets 409.
 */
export async function beginChat<T>(id: string, input: ChatInput, run: (chat: PreparedChat) => T): Promise<T> {
  if (isBusy()) throw new ApiError(BUSY, 409);
  starting = true;
  try {
    if (!DESIGN_ID_RE.test(id) || !(await switchDesign(id))) throw new ApiError(NO_DESIGN, 404);
    return run(await prepareChat(input));
  } catch (err) {
    if (err instanceof ChatRejected) throw new ApiError(err.message, err.status);
    throw err;
  } finally {
    starting = false;
  }
}

/** Translates the events of every CLI to one shape, so clients need not know which agent answered. */
export function createEventTranslator(): (event: ChatEventName, data: unknown) => AgentEvent[] {
  const translateClaude = createClaudeTranslator();
  return (event, data) => {
    if (event === 'agent') return [data as AgentEvent];
    if (event === 'error') return [{ kind: 'error', message: (data as { message: string }).message }];
    if (event !== 'claude') return [];
    try {
      return translateClaude(JSON.parse(data as string));
    } catch {
      return [];
    }
  };
}

type Step = { tool: string; ok: boolean };

/** Run a prepared chat to its end and collect the answer. `onStep` hears how many tools were used. */
export async function collectChat(chat: PreparedChat, signal: AbortSignal, origin: string, onStep: (count: number) => void = () => undefined) {
  const translate = createEventTranslator();
  const paragraphs: string[] = [];
  let current = '';
  const steps = new Map<string, Step>();
  const errors: string[] = [];
  let code: number | null = null;
  const closeParagraph = () => {
    if (current.trim()) paragraphs.push(current.trim());
    current = '';
  };

  await runChat(chat, signal, (event, data) => {
    if (event === 'done') code = (data as { code: number | null }).code;
    for (const item of translate(event, data)) {
      if (item.kind === 'text') {
        current += item.text;
        if (item.final) closeParagraph();
      } else if (item.kind === 'tool') {
        closeParagraph();
        steps.set(item.id, { tool: item.name, ok: item.state !== 'error' });
        onStep(steps.size);
      } else {
        errors.push(item.message);
      }
    }
  });
  closeParagraph();

  const [store, canvas] = await Promise.all([getDesigns(), readDesignCanvas(chat.design.id)]);
  const design = store.designs.find((s) => s.id === chat.design.id) ?? chat.design;
  return {
    ok: code === 0 && errors.length === 0,
    reply: paragraphs.join('\n\n'),
    steps: [...steps.values()],
    errors,
    design: designView(design, store.activeId),
    canvas: canvasView(origin, chat.design.id, canvas ?? emptyCanvas()),
  };
}

// ---------- Jobs ----------

type ChatResult = Awaited<ReturnType<typeof collectChat>>;

interface ChatJob {
  id: string;
  designId: string;
  status: 'running' | 'done' | 'error' | 'canceled';
  /** Tools the agent has used so far. */
  steps: number;
  abort: AbortController;
  result?: ChatResult;
  error?: string;
  finishedAt?: number;
}

/** How long the answer of a finished chat can still be asked for. */
const KEEP_MS = 24 * 60 * 60 * 1000;
const chatJobs = new Map<string, ChatJob>();

/** Send a chat as a job; returns its id as soon as the agent has started. */
export async function startChatJob(id: string, input: ChatInput, origin: string): Promise<string> {
  for (const job of chatJobs.values()) {
    if (job.finishedAt && Date.now() - job.finishedAt > KEEP_MS) chatJobs.delete(job.id);
  }
  return beginChat(id, input, (chat) => {
    const job: ChatJob = {
      id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      designId: id,
      status: 'running',
      steps: 0,
      abort: new AbortController(),
    };
    chatJobs.set(job.id, job);
    collectChat(chat, job.abort.signal, origin, (count) => (job.steps = count))
      .then((result) => {
        job.result = result;
        job.status = job.abort.signal.aborted ? 'canceled' : result.ok ? 'done' : 'error';
        if (job.status === 'error') job.error = result.errors.join(' ') || 'The agent stopped before it was finished.';
      })
      .catch((err: unknown) => {
        console.error('[chat job]', err);
        job.status = 'error';
        job.error = 'The chat could not be completed.';
      })
      .finally(() => (job.finishedAt = Date.now()));
    return job.id;
  });
}

/** Render design `id` to MP4 as a job; returns its id. */
export async function startVideoJob(id: string): Promise<string> {
  const store = await getDesigns();
  const design = store.designs.find((s) => s.id === id);
  const canvas = design && (await readDesignCanvas(id));
  if (!design || !canvas) throw new ApiError(NO_DESIGN, 404);
  if (!(await videoToolsAvailable())) throw new ApiError('ffmpeg is not installed on this server; it is needed to export video.', 501);
  try {
    return startExport(canvas, design.title, design.id);
  } catch (err) {
    if (err instanceof VideoError) throw new ApiError(err.message, err.status);
    throw err;
  }
}

/** A job as the client sees it; null if there is no such job (any more). */
export function jobView(id: string, origin: string) {
  const self = `${origin}/api/v1/jobs/${id}`;
  const chat = chatJobs.get(id);
  if (chat) {
    const { designId, status, steps, error, result } = chat;
    return { id, type: 'chat' as const, designId, status, steps, error, result, url: self };
  }
  const video = exportStatus(id);
  if (!video) return null;
  const { designId, status, progress, seconds, error } = video;
  return { id, type: 'video' as const, designId, status, progress, seconds, error, url: self, file: status === 'done' ? `${self}/file` : undefined };
}

/** Stop a running chat job. Slides already made stay. */
export function cancelJob(id: string): void {
  const job = chatJobs.get(id);
  if (!job) {
    if (exportStatus(id)) throw new ApiError('A video render cannot be canceled.', 409);
    throw new ApiError('No such job (it may have expired).', 404);
  }
  if (job.status === 'running') job.abort.abort();
}
