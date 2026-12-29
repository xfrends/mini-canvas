/**
 * GET  /api/videos -> the uploaded video clips the open design sees: [{ video, poster, duration, width, height, hasAudio }]
 * POST /api/videos -> upload one clip (body = raw file contents); responds with the same shape
 *
 * `?name=<file name>` is kept as its name; `?folder=<id>` puts the clip in that folder of the upload library (default: Raw video).
 * Any format ffmpeg reads, up to 500 MB and 60 minutes; clips a browser cannot play are
 * converted to MP4 at upload (lib/videos.ts).
 */
import type { APIRoute } from 'astro';
import { json } from '../../../lib/http.ts';
import { listLibrary, placeUpload, rootOf } from '../../../lib/library.ts';
import { prepareTranscripts } from '../../../lib/transcribe.ts';
import { MAX_VIDEO_BYTES, VideoError, saveVideo } from '../../../lib/videos.ts';

export const prerender = false;

export const GET: APIRoute = async () => json((await listLibrary()).items.flatMap((item) => item.video ?? []));

export const POST: APIRoute = async ({ request, url }) => {
  // Reject early if the client already declares a size that is too large.
  if (Number(request.headers.get('content-length') ?? 0) > MAX_VIDEO_BYTES) {
    return json({ error: 'Maximum video size is 500 MB.' }, 413);
  }
  if (!request.body) return json({ error: 'Empty file.' }, 400);
  try {
    const clip = await saveVideo(request.body, url.searchParams.get('name') ?? '');
    const folder = await placeUpload(clip.video, url.searchParams.get('folder'), url.searchParams.get('shared') === '1');
    // A reference is there to be studied: have its words ready by the time the agent looks at it.
    if (clip.hasAudio && rootOf(await listLibrary(), folder) === 'reference') void prepareTranscripts([clip.video]);
    return json({ ...clip, folder }, 201);
  } catch (err) {
    if (err instanceof VideoError) return json({ error: err.message }, err.status);
    throw err;
  }
};
