/**
 * Posting a design to social media through KontenRutin (https://app.kontenrutin.web.id/docs/api), a
 * paid service that is connected to the accounts of a brand.
 *
 * Every user connects with a token of their own, which works for one brand. The tokens are in
 * data/kontenrutin.json, readable by this user only, and never reach the browser.
 *
 * Posting is a job in this server process: the design is rendered, uploaded and submitted, so the
 * browser may be closed meanwhile. A failed job keeps what was uploaded: posting the unchanged design
 * again continues there, and cannot make a second post.
 */
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { z } from 'zod';
import { PRESETS, type CanvasState } from './canvas.ts';
import './env.ts';
import { videoLength } from './export-video.ts';
import { renderSlidePng } from './render-png.ts';
import { dataPath, readJson, writeJsonAtomic } from './store.ts';
import { exportFilePath, exportStatus, startExport } from './video-jobs.ts';
import { VideoError } from './videos.ts';

/** The message is safe to show. */
export class PostError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}
/** KontenRutin does not know the token (any more). */
export class DisconnectedError extends PostError {
  constructor() {
    super('The connection to KontenRutin has ended. Connect again with a new token.', 409);
  }
}

/** Tokens are sent here. Only the environment can change it, for a test server. */
export const serviceUrl = () => (process.env.KONTENRUTIN_URL?.trim() || 'https://app.kontenrutin.web.id').replace(/\/+$/, '');

// ---------- Tokens ----------

export const tokenSchema = z.string().trim().regex(/^kr_[0-9a-f]{64}$/i, 'This is not a KontenRutin token. It starts with kr_; copy all of it.');
const file = () => dataPath('kontenrutin.json');

async function tokens(): Promise<Record<string, string>> {
  return z.record(z.string(), z.string()).catch({}).parse(await readJson(file()));
}
export const tokenOf = async (userId: string): Promise<string | null> => (await tokens())[userId] ?? null;

let queue: Promise<unknown> = Promise.resolve();
function change(edit: (all: Record<string, string>) => void): Promise<void> {
  const task = queue.then(async () => {
    const all = await tokens();
    edit(all);
    await writeJsonAtomic(file(), all, 0o600);
  });
  queue = task.catch(() => undefined);
  return task;
}
/** With `token`: only if that is still the one stored. */
export const forgetToken = (userId: string, token?: string): Promise<void> =>
  change((all) => {
    if (!token || all[userId] === token) delete all[userId];
  });

// ---------- Requests ----------

const TRIES = 3;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One request. The service says that the same request may be repeated, so an outage is tried again. */
async function ask<T = unknown>(token: string, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, type = 'application/json'): Promise<T> {
  const bytes = body instanceof Uint8Array;
  for (let attempt = 1; ; attempt++) {
    let res: Response | null = null;
    let data: unknown = null;
    try {
      res = await fetch(`${serviceUrl()}/api/v1${path}`, {
        method,
        redirect: 'error', // the token goes to this address and nowhere else
        signal: AbortSignal.timeout(bytes ? 5 * 60_000 : 60_000),
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': type }) },
        ...(body === undefined ? {} : { body: bytes ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }),
      });
      data = await res.json();
    } catch {
      /* unreachable, or an answer that is not JSON: handled below */
    }
    if (res?.ok && data !== null) return data as T;
    if (res?.status === 401) throw new DisconnectedError();
    if (res && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
      const message = (data as { error?: { message?: string } } | null)?.error?.message;
      throw new PostError(message ?? `KontenRutin refused the request (${res.status}).`, res.status === 404 ? 404 : 422);
    }
    if (attempt === TRIES) throw new PostError('KontenRutin could not be reached. Try again in a moment.');
    await pause(attempt * 1000);
  }
}

/** As `ask`, for a user: a token that no longer works is forgotten. */
async function askAs<T>(userId: string, token: string, ...rest: Parameters<typeof ask> extends [string, ...infer R] ? R : never): Promise<T> {
  try {
    return await ask<T>(token, ...rest);
  } catch (err) {
    if (err instanceof DisconnectedError) await forgetToken(userId, token);
    throw err;
  }
}

// ---------- The account ----------

const PLATFORMS = ['instagram', 'threads', 'facebook', 'tiktok', 'linkedin', 'youtube'] as const;
const link = z.string().regex(/^https?:\/\//i);
/** Only what the dialog shows; the rest of the answer is left out. */
const accountSchema = z.object({
  brand: z.object({ name: z.string() }),
  subscription: z.object({ active: z.boolean() }),
  platforms: z.array(
    z.object({
      platform: z.string(),
      label: z.string(),
      caption_limit: z.number(),
      username: z.string().nullable(),
      ready: z.boolean(),
      reason: z.string().nullable(),
      images: z.number(),
      privacy_levels: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
    }),
  ),
  accounts_url: link,
});
export type Account = z.infer<typeof accountSchema>;

/** The platforms this dialog has the questions for: one that is added later needs an update here. */
function toAccount(data: unknown): Account {
  const parsed = accountSchema.safeParse(data);
  if (!parsed.success) throw new PostError('KontenRutin gave an answer that Mini Canvas does not understand. Update Mini Canvas.');
  return { ...parsed.data, platforms: parsed.data.platforms.filter((p) => (PLATFORMS as readonly string[]).includes(p.platform)) };
}

export const readAccount = async (userId: string, token: string): Promise<Account> => toAccount(await askAs(userId, token, 'GET', '/me'));

/** Store a token after trying it out. */
export async function connect(userId: string, token: string): Promise<Account> {
  let account: Account;
  try {
    account = toAccount(await ask(token, 'GET', '/me'));
  } catch (err) {
    if (err instanceof DisconnectedError) throw new PostError('KontenRutin does not accept this token. Create a new one and paste it here.', 400);
    throw err;
  }
  await change((all) => void (all[userId] = token));
  return account;
}

/** Give the token back, so it stops working everywhere. */
export async function disconnect(userId: string): Promise<void> {
  const token = await tokenOf(userId);
  if (!token) return;
  try {
    await ask(token, 'POST', '/disconnect', {});
  } catch (err) {
    if (!(err instanceof DisconnectedError)) throw err;
  }
  await forgetToken(userId, token);
}

// ---------- Posting ----------

export const submissionSchema = z.object({
  designId: z.string().max(40),
  title: z.string().trim().max(200).default(''),
  alt: z.string().trim().max(1000).default(''),
  captions: z.partialRecord(z.enum(PLATFORMS), z.string().trim().max(10_000)).refine((captions) => Object.keys(captions).length > 0, 'Choose at least one platform.'),
  /** What the platforms want the person who posts to answer. */
  tiktok: z.object({ privacy: z.string().max(40), comments: z.boolean(), promotion: z.boolean() }).optional(),
  madeForKids: z.boolean().optional(),
  /** Left out = now. */
  publishAt: z.iso.datetime({ offset: true }).optional(),
});
export type Submission = z.infer<typeof submissionSchema>;

/** A video size is posted as a video, the others as pictures: as what Share downloads. */
export const postsAsVideo = (state: CanvasState) => state.preset === 'youtube' || state.preset === 'ig-reels';
export const mediaOf = (state: CanvasState) =>
  ({ video: postsAsVideo(state), pictures: state.slides.length, seconds: Math.round(videoLength(state)), width: PRESETS[state.preset].width, height: PRESETS[state.preset].height });

const postSchema = z.object({
  id: z.string(),
  status: z.string(),
  error: z.string().nullish(),
  scheduled_at: z.string().nullish(),
  url: link,
  platforms: z.array(z.object({ platform: z.string(), label: z.string(), status: z.string(), url: link.nullish().catch(null), error: z.string().nullish() })),
});
export type Post = z.infer<typeof postSchema>;

interface Job {
  id: string;
  userId: string;
  designId: string;
  token: string;
  /** What is posted: the same again continues the upload of a failed job. */
  content: string;
  status: 'rendering' | 'uploading' | 'sending' | 'done' | 'error';
  /** 0..1 of this step */
  progress: number;
  uploadId?: string;
  post?: Post;
  error?: string;
}

const jobs = new Map<string, Job>();
const MAX_JOBS = 50;
const MAX_IMAGE_BYTES = 8_000_000;
const MAX_VIDEO_BYTES = 500_000_000;
const running = (job: Job) => job.status !== 'done' && job.status !== 'error';

/** The newest job of this user for a design. */
const latest = (userId: string, designId: string) => [...jobs.values()].reverse().find((job) => job.userId === userId && job.designId === designId);

const view = ({ id, designId, status, progress, post, error }: Job) => ({ id, designId, status, progress, post, error });
export type PostJob = ReturnType<typeof view>;

/** A picture of a slide that the platforms take: a heavy one (photos) is made smaller. */
async function pictureOf(state: CanvasState, slide: CanvasState['slides'][number]): Promise<Uint8Array> {
  const longer = Math.max(state.width, state.height);
  for (const scale of [1, 0.85, 0.7, 0.55]) {
    const png = await renderSlidePng(state, slide, Math.round(longer * scale));
    if (png.byteLength <= MAX_IMAGE_BYTES) return png;
  }
  throw new PostError('A slide is too large to post. Use fewer or smaller photos on it.', 422);
}

const uploadSchema = z.object({ id: z.string().regex(/^[\w-]+$/), part_size: z.number().int().min(1_000_000).max(100_000_000) });

async function uploadPictures(job: Job, state: CanvasState): Promise<string> {
  const pictures: Uint8Array[] = [];
  for (const slide of state.slides) {
    pictures.push(await pictureOf(state, slide));
    job.progress = pictures.length / state.slides.length;
  }
  Object.assign(job, { status: 'uploading', progress: 0 });
  const { id } = uploadSchema.parse(await ask(job.token, 'POST', '/posts', {}));
  for (const [i, picture] of pictures.entries()) {
    await ask(job.token, 'PUT', `/posts/${id}/images/${i + 1}`, picture, 'image/png');
    job.progress = (i + 1) / pictures.length;
  }
  return id;
}

async function uploadVideo(job: Job, state: CanvasState, title: string): Promise<string> {
  const exportId = startExport(state, title, job.designId);
  for (let now = exportStatus(exportId); ; now = exportStatus(exportId)) {
    if (!now || now.status === 'error') throw new PostError(now?.error ?? 'The video could not be rendered.', 422);
    job.progress = now.progress;
    if (now.status === 'done') break;
    await pause(300);
  }
  const path = exportFilePath(exportId);
  if (!path) throw new PostError('The video could not be rendered.', 422);
  // Kept open: the file of an export is removed after a while, also when the upload takes longer.
  const video = await open(path);
  try {
    const { size } = await video.stat();
    if (size > MAX_VIDEO_BYTES) throw new PostError('The video is larger than 500 MB. Make it shorter to post it.', 422);
    Object.assign(job, { status: 'uploading', progress: 0 });
    const read = async (at: number, length: number) => {
      const { buffer, bytesRead } = await video.read(new Uint8Array(Math.min(length, size - at)), { position: at });
      return buffer.subarray(0, bytesRead);
    };
    const { id, part_size: partSize } = uploadSchema.parse(await ask(job.token, 'POST', '/posts', {}));
    const octets = 'application/octet-stream';
    const { upload } = z.object({ upload: z.string() }).parse(await ask(job.token, 'POST', `/posts/${id}/video?size=${size}`, await read(0, 12), octets));
    const at = `/posts/${id}/video?upload=${encodeURIComponent(upload)}`;
    const parts: unknown[] = [];
    for (let from = 0; from < size; from += partSize) {
      parts.push(await ask(job.token, 'PUT', `${at}&part=${parts.length + 1}`, await read(from, partSize), octets));
      job.progress = Math.min(1, (from + partSize) / size);
    }
    await ask(job.token, 'POST', at, parts);
    return id;
  } finally {
    await video.close();
  }
}

async function run(job: Job, state: CanvasState, title: string, input: Submission): Promise<void> {
  const body = {
    title: input.title || title.slice(0, 100),
    alt: input.alt,
    captions: input.captions,
    options: {
      ...(input.tiktok && {
        tiktok: {
          ...(input.tiktok.privacy && { privacy_level: input.tiktok.privacy }),
          allow_comment: input.tiktok.comments,
          ...(input.tiktok.promotion && { commercial: { your_brand: true, branded_content: false } }),
        },
      }),
      ...(input.madeForKids !== undefined && { youtube: { made_for_kids: input.madeForKids } }),
    },
    publish: true,
    ...(input.publishAt && { publish_at: input.publishAt }),
  };
  const upload = async () => (job.uploadId = postsAsVideo(state) ? await uploadVideo(job, state, title) : await uploadPictures(job, state));
  const submit = async () => {
    Object.assign(job, { status: 'sending', progress: 0 });
    return postSchema.parse(await ask(job.token, 'POST', `/posts/${job.uploadId}/submit`, body));
  };
  const reused = Boolean(job.uploadId);
  if (!reused) await upload();
  try {
    job.post = await submit();
  } catch (err) {
    // An upload that was never submitted is thrown away after a day.
    if (!reused || !(err instanceof PostError) || err.status !== 404) throw err;
    job.status = 'rendering';
    await upload();
    job.post = await submit();
  }
  job.status = 'done';
}

/** Start posting `state`; what the browser follows with postStatus(). */
export async function startPost(userId: string, state: CanvasState, title: string, input: Submission): Promise<PostJob> {
  const token = await tokenOf(userId);
  if (!token) throw new DisconnectedError();
  const before = latest(userId, input.designId);
  if (before && running(before)) throw new PostError('This design is already being posted.', 409);
  // Which slide is open does not change what is posted.
  const content = createHash('sha256').update(JSON.stringify({ ...state, activeSlide: 1 })).digest('hex');
  const again = before?.status === 'error' && before.content === content && before.token === token;
  const job: Job = {
    id: `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    userId, designId: input.designId, token, content, status: 'rendering', progress: 0,
    ...(again && { uploadId: before.uploadId }),
  };
  jobs.set(job.id, job);
  for (const old of jobs.values()) {
    if (jobs.size <= MAX_JOBS) break;
    if (!running(old)) jobs.delete(old.id);
  }
  void run(job, state, title, input).catch(async (err: unknown) => {
    job.status = 'error';
    const told = err instanceof PostError || err instanceof VideoError;
    job.error = told ? err.message : 'The design could not be posted.';
    if (!told) console.error('[post]', err);
    if (err instanceof DisconnectedError) await forgetToken(userId, token).catch(() => undefined);
  });
  return view(job);
}

/** Where a job stands; once it is submitted, how far the platforms are. null = no such job of this user. */
export async function postStatus(userId: string, id: string): Promise<PostJob | null> {
  const job = jobs.get(id);
  if (!job || job.userId !== userId) return null;
  if (job.post?.status === 'publishing') {
    try {
      job.post = postSchema.parse(await askAs(userId, job.token, 'GET', `/posts/${job.post.id}`));
    } catch (err) {
      // The post is sent in any case: show what is known, and ask again next time.
      if (!(err instanceof PostError) && !(err instanceof z.ZodError)) throw err;
    }
  }
  return view(job);
}

/** A job that is still going, to show when the dialog is opened again. */
export function runningPost(userId: string, designId: string): PostJob | null {
  const job = latest(userId, designId);
  return job && running(job) ? view(job) : null;
}
