/**
 * Video exports as background jobs: rendering takes about as long as the video itself, so the
 * browser starts a job, polls its progress, and downloads the file when it is done.
 *
 * Jobs live in this server process only. One export runs at a time (ffmpeg already uses every
 * core); a finished file is kept for a while so it can be downloaded, then removed.
 */
import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { CanvasState } from './canvas.ts';
import { renderVideo, type VideoOptions } from './export-video.ts';
import { attachment } from './http.ts';
import { VideoError } from './videos.ts';

/** How long a finished file stays available for download. */
const KEEP_MS = 30 * 60 * 1000;

interface Job {
  id: string;
  title: string;
  designId: string;
  status: 'running' | 'done' | 'error';
  /** 0..1 */
  progress: number;
  error?: string;
  file?: string;
  dir?: string;
  seconds?: number;
  finishedAt?: number;
}

const jobs = new Map<string, Job>();

async function discard(job: Job): Promise<void> {
  jobs.delete(job.id);
  if (job.dir) await rm(job.dir, { recursive: true, force: true });
}

/** Remove finished jobs that are past their keep time. */
function sweep(): void {
  for (const job of jobs.values()) {
    if (job.finishedAt && Date.now() - job.finishedAt > KEEP_MS) void discard(job);
  }
}

export const isExportRunning = () => [...jobs.values()].some((job) => job.status === 'running');

/** Start rendering `state`; throws VideoError (409) if another export is still running. */
export function startExport(state: CanvasState, title: string, designId: string, options: VideoOptions = {}): string {
  sweep();
  if (isExportRunning()) throw new VideoError('Another video is still being rendered. Wait for it to finish.', 409);
  const job: Job = { id: `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, title, designId, status: 'running', progress: 0 };
  jobs.set(job.id, job);
  renderVideo(state, (fraction) => (job.progress = fraction), options)
    .then(({ file, dir, seconds }) => Object.assign(job, { status: 'done', progress: 1, file, dir, seconds }))
    .catch((err: unknown) => {
      job.status = 'error';
      // Only messages written for the user are passed on; anything else is logged.
      job.error = err instanceof VideoError ? err.message : 'The video could not be rendered.';
      if (!(err instanceof VideoError)) console.error('[video export]', err);
    })
    .finally(() => {
      job.finishedAt = Date.now();
      setTimeout(sweep, KEEP_MS + 1000).unref();
    });
  return job.id;
}

/** What the browser polls: where the job stands. null if there is no such job (any more). */
export function exportStatus(id: string) {
  const job = jobs.get(id);
  if (!job) return null;
  return { id: job.id, designId: job.designId, status: job.status, progress: job.progress, seconds: job.seconds, error: job.error };
}

/** File name for a job's MP4: the design's title, without characters file systems refuse. */
export function exportName(id: string): string {
  const title = (jobs.get(id)?.title ?? '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `${title || 'mini-canvas'}.mp4`;
}

/** Where the finished file of a job is; null if it is not done. */
export const exportFilePath = (id: string): string | null => jobs.get(id)?.file ?? null;

/** The finished file of a job as a download; null if the job doesn't exist or isn't done. */
export async function exportFile(id: string): Promise<Response | null> {
  const job = jobs.get(id);
  if (!job || job.status !== 'done' || !job.file) return null;
  return fileResponse(job.file, job.title, job.designId);
}

/** An MP4 file on disk as a download named after the design. */
export async function fileResponse(file: string, title: string, designId: string): Promise<Response> {
  const { size } = await stat(file);
  return new Response(Readable.toWeb(createReadStream(file)) as unknown as ReadableStream, {
    headers: {
      'content-type': 'video/mp4',
      'content-length': String(size),
      'cache-control': 'no-store',
      'content-disposition': attachment(title, `mini-canvas-${designId}`, 'mp4'),
    },
  });
}
