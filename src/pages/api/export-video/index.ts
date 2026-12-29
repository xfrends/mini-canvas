/**
 * POST /api/export-video        -> start rendering the active design as a video: { id }
 * GET  /api/export-video?id=... -> { id, status: "running" | "done" | "error", progress, seconds?, error? }
 *
 * The file is fetched from /api/export-video/file?id=... once the status is "done".
 * Used by "Share -> Download video (MP4)"; other apps use /api/v1/designs/:id/video.
 */
import type { APIRoute } from 'astro';
import { canOpenDesign, getActiveDesign, readDesignCanvas } from '../../../lib/designs.ts';
import { json } from '../../../lib/http.ts';
import { exportStatus, startExport } from '../../../lib/video-jobs.ts';
import { VideoError, videoToolsAvailable } from '../../../lib/videos.ts';

export const prerender = false;

export const POST: APIRoute = async () => {
  const design = await getActiveDesign();
  const canvas = await readDesignCanvas(design.id);
  if (!canvas) return json({ error: 'Design not found.' }, 404);
  if (!(await videoToolsAvailable())) {
    return json({ error: 'ffmpeg is not installed on this computer. Install it to export video.' }, 501);
  }
  try {
    return json({ id: startExport(canvas, design.title, design.id) }, 202);
  } catch (err) {
    if (err instanceof VideoError) return json({ error: err.message }, err.status);
    throw err;
  }
};

export const GET: APIRoute = async ({ url }) => {
  const status = exportStatus(url.searchParams.get('id') ?? '');
  return status && (await canOpenDesign(status.designId)) ? json(status) : json({ error: 'No such export (it may have expired).' }, 404);
};
