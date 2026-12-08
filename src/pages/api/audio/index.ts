/**
 * POST /api/audio -> upload background music (body = raw file contents): { src, duration }
 *
 * Any audio format ffmpeg reads, up to 100 MB; stored as AAC (lib/audio.ts). The music is put on
 * the design with POST /api/canvas { action: "set_music" }.
 */
import type { APIRoute } from 'astro';
import { MAX_AUDIO_BYTES, saveAudio } from '../../../lib/audio.ts';
import { json } from '../../../lib/http.ts';
import { VideoError } from '../../../lib/videos.ts';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_AUDIO_BYTES) {
    return json({ error: 'Maximum music size is 100 MB.' }, 413);
  }
  if (!request.body) return json({ error: 'Empty file.' }, 400);
  try {
    return json(await saveAudio(request.body), 201);
  } catch (err) {
    if (err instanceof VideoError) return json({ error: err.message }, err.status);
    throw err;
  }
};
