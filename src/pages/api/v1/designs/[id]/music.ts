/**
 * POST /api/v1/designs/:id/music -> 202 { job }; ask GET /api/v1/jobs/:id for its state
 *   { mood, energy?, bpm?, seed?, sfx?, volume?, lowerUnderVoice?, fadeIn?, fadeOut?, engine? }
 *
 *   mood             "motion", "calm", "upbeat", "corporate", "cinematic", "product", "lofi", "house", "trap"
 *   energy, bpm      0..1 and 50..180; left out = chosen to fit. Not for the paid service
 *   seed             the same seed on the same video gives the same music (`seed` of an earlier result)
 *   sfx              true = also sound effects for what moves, as a second clip (default false)
 *   volume           0..1; default: the one in the settings
 *   lowerUnderVoice  turn the music down while the voice-over plays (default true)
 *   fadeIn, fadeOut  seconds, 0..10 (default 0 and 1)
 *   engine           "local" (composed on this computer) or "api" (the paid service); default: the
 *                    settings. "motion" is always made on this computer
 *
 * The music is as long as the whole video and takes the place of everything on the music track, so
 * make it after the voice-over (that changes the length of the scenes).
 *
 * The finished job has `result`: { total, src, duration, volume, mood, engine, seed?, bpm?, effects }.
 */
import type { APIRoute } from 'astro';
import { errorResponse, jobView, startMusicJob } from '../../../../../lib/api-actions.ts';
import { originOf } from '../../../../../lib/api-v1.ts';
import { json, readJsonBody } from '../../../../../lib/http.ts';
import { musicRequestSchema } from '../../../../../lib/music-track.ts';

export const prerender = false;

export const POST: APIRoute = async ({ params, request, url }) => {
  const parsed = musicRequestSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid body.', details: parsed.error.issues }, 400);
  try {
    return json({ job: jobView(await startMusicJob(params.id ?? '', parsed.data), originOf(request, url)) }, 202);
  } catch (err) {
    return errorResponse(err);
  }
};
