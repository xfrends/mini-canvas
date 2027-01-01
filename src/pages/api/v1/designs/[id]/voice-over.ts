/**
 * POST /api/v1/designs/:id/voice-over -> 202 { job }; ask GET /api/v1/jobs/:id for its state
 *   { scenes: [{ slide, text, say? }], engine?, voice?, fitScenes? }
 *
 *   scenes     one recording per scene: `text` = the script, `say` = the same spelled as it is
 *              pronounced, for what the voice would read wrongly (a web address). At most 50.
 *   engine     "local" (Piper on this computer) or "api" (the paid service); default: the settings
 *   voice      a Piper voice, or a voice name / id of the service; default: the project's own voice,
 *              then the general one
 *   fitScenes  true (default) = each of these scenes becomes as long as its recording + 0.6 s,
 *              rounded up to 0.5 s, and at least 2.5 s (the first slide) or 4.5 s (the others).
 *              false = the scenes keep their length, and a recording too long for its scene is cut off
 *
 * Silence at both ends of a recording is cut. The recordings take the place of the whole voice-over;
 * each starts 0.2 s into its scene. If one of them fails the design is not changed at all.
 *
 * The finished job has `result`: { total, scenes: [{ slide, src, duration, start, sceneDuration, cut? }] }
 * in seconds: `total` = the whole video, `start` = second of the video, `cut` = what was cut off.
 */
import type { APIRoute } from 'astro';
import { errorResponse, jobView, startVoiceOverJob } from '../../../../../lib/api-actions.ts';
import { originOf } from '../../../../../lib/api-v1.ts';
import { json, readJsonBody } from '../../../../../lib/http.ts';
import { voiceOverSchema } from '../../../../../lib/voice-over.ts';

export const prerender = false;

export const POST: APIRoute = async ({ params, request, url }) => {
  const parsed = voiceOverSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid body.', details: parsed.error.issues }, 400);
  try {
    return json({ job: jobView(await startVoiceOverJob(params.id ?? '', parsed.data), originOf(request, url)) }, 202);
  } catch (err) {
    return errorResponse(err);
  }
};
