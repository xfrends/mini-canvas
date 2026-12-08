/**
 * GET  /api/videos -> uploaded video clips: [{ video, poster, duration, width, height, hasAudio }]
 * POST /api/videos -> upload one clip (body = raw file contents); responds with the same shape
 *
 * Any format ffmpeg reads, up to 500 MB and 60 minutes; clips a browser cannot play are
 * converted to MP4 at upload (lib/videos.ts).
 */
import type { APIRoute } from 'astro';
import { json } from '../../../lib/http.ts';
import { MAX_VIDEO_BYTES, VideoError, listVideos, saveVideo } from '../../../lib/videos.ts';

export const prerender = false;

export const GET: APIRoute = async () => json(await listVideos());

export const POST: APIRoute = async ({ request }) => {
  // Reject early if the client already declares a size that is too large.
  if (Number(request.headers.get('content-length') ?? 0) > MAX_VIDEO_BYTES) {
    return json({ error: 'Maximum video size is 500 MB.' }, 413);
  }
  if (!request.body) return json({ error: 'Empty file.' }, 400);
  try {
    return json(await saveVideo(request.body), 201);
  } catch (err) {
    if (err instanceof VideoError) return json({ error: err.message }, err.status);
    throw err;
  }
};
