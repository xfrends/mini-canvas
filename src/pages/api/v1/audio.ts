/**
 * POST /api/v1/audio -> upload music or a voice recording (raw body or multipart field "file");
 * responds 201 { src, duration, name, folder }.
 *
 * Same query as /api/v1/videos (`folder` defaults to "asset"). To put it on the video, ask for it
 * in a chat ("use the uploaded recording as the voice-over"). Any audio format ffmpeg reads, up to 100 MB.
 */
import type { APIRoute } from 'astro';
import { errorResponse, uploadMedia } from '../../../lib/api-actions.ts';
import { readMediaUpload } from '../../../lib/api-media.ts';
import { json } from '../../../lib/http.ts';
import { MAX_AUDIO_BYTES } from '../../../lib/audio.ts';

export const prerender = false;

export const POST: APIRoute = async (context) => {
  try {
    return json(await uploadMedia('audio', await readMediaUpload(context, MAX_AUDIO_BYTES)), 201);
  } catch (err) {
    return errorResponse(err);
  }
};
