/**
 * POST /api/v1/videos -> upload one video clip (raw body or multipart field "file");
 * responds 201 { video, poster, duration, width, height, hasAudio, name, folder }.
 *
 * Query (all optional): `design` = the design it is for (default: the active one), `name` = file
 * name, `folder` = "raw" (default: footage to edit), "asset" or "reference", `shared=1` = for every
 * design of the project. The agent of that design sees the clip by itself in the next chat.
 * Any format ffmpeg reads, up to 500 MB (multipart 100 MB) and 60 minutes.
 */
import type { APIRoute } from 'astro';
import { errorResponse, uploadMedia } from '../../../lib/api-actions.ts';
import { readMediaUpload } from '../../../lib/api-media.ts';
import { json } from '../../../lib/http.ts';
import { MAX_VIDEO_BYTES } from '../../../lib/videos.ts';

export const prerender = false;

export const POST: APIRoute = async (context) => {
  try {
    return json(await uploadMedia('video', await readMediaUpload(context, MAX_VIDEO_BYTES)), 201);
  } catch (err) {
    return errorResponse(err);
  }
};
