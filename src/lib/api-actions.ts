/**
 * What the API for other applications can do, shared by its two doors: the REST endpoints
 * (/api/v1/...) and the MCP endpoint (/api/v1/mcp). Problems are thrown as ApiError.
 *
 * Long work runs as a job: it goes on when the client disconnects, and the client asks for
 * its state with the job's id. Jobs live in this server process only (a restart forgets them).
 */
import { z } from 'zod';
import { createClaudeTranslator, type AgentEvent } from './agents.ts';
import { canvasView, designView, findDesign } from './api-v1.ts';
import { saveAudio } from './audio.ts';
import { emptyCanvas, presetSchema, readCanvas, type CanvasState } from './canvas.ts';
import { ChatRejected, prepareChat, runChat, type ChatEventName, type ChatInput, type PreparedChat } from './chat-runner.ts';
import { ExtractError, extractDesignSystem } from './design-extract.ts';
import { DEFAULT_COLORS, designSystemSchema, type DesignSystem } from './design-system.ts';
import { AccessError, currentUserId, runAs, setCurrentDesign } from './context.ts';
import {
  MAX_PROJECT_NAME,
  PROJECT_ID_RE,
  ProjectError,
  busyReason,
  canOpenDesign,
  canOpenProject,
  changeDesign,
  chatFinished,
  chatStarted,
  copyDesign,
  createDesign,
  ensureProject,
  getDesigns,
  getProjects,
  isChatRunning,
  readDesignCanvas,
  type Design,
} from './designs.ts';
import { json } from './http.ts';
import { ImageError, drawSvg, importImage, searchStock, stockProviders } from './images.ts';
import { placeUpload, shareInProject } from './library.ts';
import { makeMusicTrack, type MusicTrackInput } from './music-track.ts';
import { requireMusic } from './music.ts';
import { voiceSettings } from './tts.ts';
import { MAX_UPLOAD_BYTES, saveUpload, uploadSrc } from './uploads.ts';
import { exportStatus, startExport } from './video-jobs.ts';
import { VideoError, saveVideo, videoToolsAvailable } from './videos.ts';
import { makeVoiceOver, type VoiceOverInput } from './voice-over.ts';

/** A refused request; `status` = the HTTP code, the message is safe to show. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Run `task`; what the libraries refuse in words for the user becomes an ApiError. */
async function refusals<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (err) {
    if (err instanceof VideoError || err instanceof ImageError || err instanceof AccessError) throw new ApiError(err.message, err.status);
    if (err instanceof ProjectError) throw new ApiError(err.message, 400);
    throw err;
  }
}

/** The JSON answer for an ApiError; anything else is thrown on. */
export function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) return json({ error: err.message }, err.status);
  throw err;
}

const NO_DESIGN = 'Design not found.';

// ---------- Projects ----------

export const projectSchema = z.object({
  name: z
    .string()
    .transform((name) => name.replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(1).max(MAX_PROJECT_NAME)),
});

/** The projects the API can reach, most recently worked on first. */
export async function listProjects() {
  const { projects } = await getProjects();
  return { projects: projects.map(({ id, name, designs, createdAt, updatedAt }) => ({ id, name, designs, createdAt, updatedAt })) };
}

/** The project with this name; made if there is none. */
export async function projectByName(name: string) {
  const { project, created } = await refusals(() => ensureProject(name));
  return { project: { id: project.id, name: project.name }, created };
}

/** Refuse an id that is not one of this user's projects (404), before anything is stored for it. */
export async function requireProject(id: string): Promise<void> {
  if (!PROJECT_ID_RE.test(id) || !(await canOpenProject(id))) throw new ApiError('Project not found.', 404);
}

// ---------- Images ----------

const projectId = z.string().max(100).optional();
export const importImageSchema = z.object({ url: z.string().trim().min(1).max(2000), projectId });
export const drawSvgSchema = z.object({ svg: z.string().min(1), width: z.number().finite().positive().optional(), projectId });
export const searchImagesSchema = z.object({
  query: z.string().trim().min(1).max(200),
  orientation: z.enum(['landscape', 'portrait', 'square']).optional(),
  count: z.coerce.number().int().min(1).max(15).optional(),
});

/** Store the image `make` gives. With a project it is shared in that one only; nothing is made if there is no such project. */
async function storeImage<T extends { src: string }>(project: string | undefined, make: () => Promise<T>): Promise<T> {
  if (project !== undefined) await requireProject(project);
  const image = await refusals(make);
  if (project !== undefined) await shareInProject(image.src, project);
  return image;
}

export const importFromApi = (input: z.infer<typeof importImageSchema>) => storeImage(input.projectId, () => importImage(input.url));

export const drawFromApi = (input: z.infer<typeof drawSvgSchema>) => storeImage(input.projectId, () => drawSvg(input.svg, input.width));

export async function searchFromApi({ query, ...options }: z.infer<typeof searchImagesSchema>) {
  return { providers: stockProviders(), photos: await refusals(() => searchStock(query, options)) };
}

export async function uploadImage(bytes: Uint8Array, project?: string): Promise<{ src: string }> {
  if (bytes.length === 0) throw new ApiError('Empty file.', 400);
  if (bytes.length > MAX_UPLOAD_BYTES) throw new ApiError('Maximum image size is 10 MB.', 413);
  return storeImage(project, async () => {
    const name = await saveUpload(bytes);
    if (!name) throw new ApiError('Unsupported format. Use PNG, JPEG, GIF, or WebP.', 415);
    return { src: uploadSrc(name) };
  });
}

// ---------- Video clips and sound ----------

export interface MediaFile {
  body: ReadableStream<Uint8Array>;
  name: string;
  /** Folder of the upload library; null = the default for this kind of file. */
  folder: string | null;
  shared: boolean;
  /** undefined = the active design. */
  designId: string | undefined;
}

/** Store a clip or sound for a design; the caller has checked the design. */
export async function uploadMedia(kind: 'video' | 'audio', { body, name, folder, shared, designId }: MediaFile) {
  return refusals(async () => {
    const saved = await (kind === 'video' ? saveVideo(body, name) : saveAudio(body, name));
    return { ...saved, folder: await placeUpload('video' in saved ? saved.video : saved.src, folder, shared, designId) };
  });
}

// ---------- Designs ----------

export const createDesignSchema = z.object({
  title: z.string().max(200).optional(),
  projectId: z.string().max(100).optional(),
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

/** Create a design, in project `projectId` or else the one of the active design (it becomes the active one). */
export async function createFromApi(input: z.infer<typeof createDesignSchema>, origin: string) {
  if (input.projectId !== undefined) await requireProject(input.projectId);
  let designSystem = input.designSystem ?? DEFAULT_DESIGN_SYSTEM;
  if (!input.designSystem && input.designSystemUrl) {
    try {
      const { detectedColors: _ignored, ...extracted } = await extractDesignSystem(input.designSystemUrl);
      designSystem = extracted;
    } catch (err) {
      throw new ApiError(`designSystemUrl: ${err instanceof ExtractError ? err.message : 'Failed to read the website.'}`, 422);
    }
  }
  const store = await refusals(() => createDesign(designSystem, { title: input.title, preset: input.preset, projectId: input.projectId }));
  const design = store.designs.find((s) => s.id === store.activeId)!;
  return { design: designView(design, store.activeId), canvas: canvasView(origin, design.id, await readCanvas()) };
}

const title = z.string().trim().min(1).max(200).optional();
export const copyDesignSchema = z.object({ title, projectId: z.string().max(100).optional() });
export const changeDesignSchema = copyDesignSchema.refine((body) => body.title !== undefined || body.projectId !== undefined, { message: 'Send title, projectId or both.' });

/** The design `id`, as long as nothing is working on it. */
async function idleDesign(id: string): Promise<{ design: Design; activeId: string }> {
  const found = await findDesign(id);
  if (!found) throw new ApiError(NO_DESIGN, 404);
  if (isChatRunning(id)) throw new ApiError(busyReason(id), 409);
  return found;
}

/** Rename a design and/or move it to another project. */
export async function changeFromApi(id: string, input: z.infer<typeof changeDesignSchema>) {
  const { activeId } = await idleDesign(id);
  if (input.projectId !== undefined) await requireProject(input.projectId);
  const design = await refusals(() => changeDesign(id, input));
  if (!design) throw new ApiError(NO_DESIGN, 404);
  return { design: designView(design, activeId) };
}

/** Copy a design, into its own project or another. The design the user has open stays open. */
export async function duplicateFromApi(id: string, input: z.infer<typeof copyDesignSchema>, origin: string) {
  const { activeId } = await idleDesign(id);
  if (input.projectId !== undefined) await requireProject(input.projectId);
  const design = await refusals(() => copyDesign(id, input));
  if (!design) throw new ApiError(NO_DESIGN, 404);
  return { design: designView(design, activeId), canvas: canvasView(origin, design.id, await readCanvas(design.id)) };
}

// ---------- Chat ----------

/**
 * Prepare a chat on design `id` and hand it to `run`, which must start it (runChat) right away.
 * Of two requests for one design at the same moment only one gets through; the other gets 409.
 */
export async function beginChat<T>(id: string, input: ChatInput, run: (chat: PreparedChat) => T): Promise<T> {
  if (!(await canOpenDesign(id))) throw new ApiError(NO_DESIGN, 404);
  setCurrentDesign(id);
  try {
    return run(await prepareChat(input));
  } catch (err) {
    if (err instanceof ChatRejected) throw new ApiError(err.message, err.status);
    throw err;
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

interface SoundJob {
  id: string;
  type: 'voice-over' | 'music';
  designId: string;
  status: 'running' | 'done' | 'error';
  /** 0..1 */
  progress: number;
  result?: unknown;
  error?: string;
  finishedAt?: number;
}
const soundJobs = new Map<string, SoundJob>();

/** Recordings and music are made one after another: each keeps the processor busy. Others wait their turn. */
let soundQueue: Promise<unknown> = Promise.resolve();

/**
 * Start making sound for design `id` as a job; returns its id. `prepare` checks what can be known
 * beforehand (its refusals are the answer to the request) and returns the work. The design is
 * reserved until the work is done, so no agent changes the canvas meanwhile.
 */
async function startSoundJob(
  type: SoundJob['type'],
  id: string,
  prepare: (design: Design, canvas: CanvasState) => Promise<(onProgress: (fraction: number) => void) => Promise<unknown>>,
): Promise<string> {
  for (const job of soundJobs.values()) {
    if (job.finishedAt && Date.now() - job.finishedAt > KEEP_MS) soundJobs.delete(job.id);
  }
  const { design } = await idleDesign(id);
  if (!chatStarted(id, 'sound')) throw new ApiError(busyReason(id), 409);
  let work: Awaited<ReturnType<typeof prepare>>;
  try {
    if (!(await videoToolsAvailable())) throw new ApiError('ffmpeg is not installed on this server; it is needed to make sound.', 501);
    work = await refusals(async () => prepare(design, await readCanvas(id)));
  } catch (err) {
    chatFinished(id);
    throw err;
  }
  const job: SoundJob = { id: `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, type, designId: id, status: 'running', progress: 0 };
  soundJobs.set(job.id, job);
  // The work outlives this request, and is for this design whatever is opened meanwhile.
  const user = currentUserId();
  const run = () => runAs(user, id, () => work((fraction) => (job.progress = fraction)));
  soundQueue = soundQueue
    .then(run)
    .then((result) => Object.assign(job, { status: 'done', progress: 1, result }))
    .catch((err: unknown) => {
      job.status = 'error';
      // Only messages written for the user are passed on; anything else is logged.
      job.error = err instanceof VideoError ? err.message : `The ${type} could not be made.`;
      if (!(err instanceof VideoError)) console.error(`[${type} job]`, err);
    })
    .finally(() => {
      job.finishedAt = Date.now();
      chatFinished(id);
    });
  return job.id;
}

/** Record a voice-over for design `id`, scene by scene, as a job; returns its id. */
export function startVoiceOverJob(id: string, input: VoiceOverInput): Promise<string> {
  return startSoundJob('voice-over', id, async (design, canvas) => {
    const slides = input.scenes.map((scene) => scene.slide);
    const twice = slides.find((slide, i) => slides.indexOf(slide) !== i);
    if (twice) throw new ApiError(`Slide ${twice} is in \`scenes\` more than once. Put everything that is said there in one \`text\`.`, 400);
    const missing = slides.find((slide) => slide > canvas.slides.length);
    if (missing) throw new ApiError(`Slide ${missing} does not exist (slide count: ${canvas.slides.length}).`, 404);
    const settings = await voiceSettings(design.projectId, input);
    return (onProgress) => makeVoiceOver(canvas, input, settings, onProgress);
  });
}

/** Make music as long as the video of design `id` and put it on the music track, as a job; returns its id. */
export function startMusicJob(id: string, input: MusicTrackInput): Promise<string> {
  return startSoundJob('music', id, async (_design, canvas) => {
    await requireMusic(canvas, input);
    return () => makeMusicTrack(input);
  });
}

export const videoOptionsSchema = z.object({ loudness: z.boolean().optional() });

/** Render design `id` to MP4 as a job; returns its id. */
export async function startVideoJob(id: string, options: z.infer<typeof videoOptionsSchema> = {}): Promise<string> {
  const store = await getDesigns();
  const design = store.designs.find((s) => s.id === id);
  const canvas = design && (await readDesignCanvas(id));
  if (!design || !canvas) throw new ApiError(NO_DESIGN, 404);
  if (!(await videoToolsAvailable())) throw new ApiError('ffmpeg is not installed on this server; it is needed to export video.', 501);
  try {
    return startExport(canvas, design.title, design.id, options);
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
  const sound = soundJobs.get(id);
  if (sound) {
    const { type, designId, status, progress, error, result } = sound;
    return { id, type, designId, status, progress, error, result, url: self };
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
    if (soundJobs.has(id)) throw new ApiError('Making a voice-over or music cannot be canceled.', 409);
    throw new ApiError('No such job (it may have expired).', 404);
  }
  if (job.status === 'running') job.abort.abort();
}
