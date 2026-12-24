/**
 * POST /api/audio -> upload music (body = raw file contents): { src, duration, name, folder }
 *
 * `?name=<file name>` is kept as its name; `?folder=<id>` puts it in that folder of the upload
 * library (default: Assets).
 *
 * Any audio format ffmpeg reads, up to 100 MB; stored as AAC (lib/audio.ts). The music is put on
 * the design with POST /api/canvas { action: "set_music" }.
 */
import type { APIRoute } from 'astro';
import { MAX_AUDIO_BYTES, saveAudio } from '../../../lib/audio.ts';
import { json } from '../../../lib/http.ts';
import { placeUpload } from '../../../lib/library.ts';
import { VideoError } from '../../../lib/videos.ts';

export const prerender = false;

export const POST: APIRoute = async ({ request, url }) => {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_AUDIO_BYTES) {
    return json({ error: 'Maximum music size is 100 MB.' }, 413);
  }
  if (!request.body) return json({ error: 'Empty file.' }, 400);
  try {
    const audio = await saveAudio(request.body, url.searchParams.get('name') ?? '');
    const folder = await placeUpload(audio.src, url.searchParams.get('folder'), url.searchParams.get('shared') === '1');
    return json({ ...audio, folder }, 201);
  } catch (err) {
    if (err instanceof VideoError) return json({ error: err.message }, err.status);
    throw err;
  }
};
