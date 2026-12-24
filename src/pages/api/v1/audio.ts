/**
 * POST /api/v1/audio -> upload music or a voice recording (raw body or multipart field "file");
 * responds 201 { src, duration, name, folder }.
 *
 * Same query as /api/v1/videos (`folder` defaults to "asset"). To put it on the video, ask for it
 * in a chat ("use the uploaded recording as the voice-over"). Any audio format ffmpeg reads, up to 100 MB.
 */
import type { APIRoute } from 'astro';
import { ApiError, errorResponse } from '../../../lib/api-actions.ts';
import { readMediaUpload } from '../../../lib/api-media.ts';
import { MAX_AUDIO_BYTES, saveAudio } from '../../../lib/audio.ts';
import { json } from '../../../lib/http.ts';
import { placeUpload } from '../../../lib/library.ts';
import { VideoError } from '../../../lib/videos.ts';

export const prerender = false;

export const POST: APIRoute = async (context) => {
  try {
    const upload = await readMediaUpload(context, MAX_AUDIO_BYTES);
    const audio = await saveAudio(upload.body, upload.name);
    const folder = await placeUpload(audio.src, upload.folder, upload.shared, upload.designId);
    return json({ ...audio, folder }, 201);
  } catch (err) {
    return errorResponse(err instanceof VideoError ? new ApiError(err.message, err.status) : err);
  }
};
