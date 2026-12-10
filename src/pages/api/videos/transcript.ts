/**
 * The words spoken in a video clip or a sound file (the voice-over), with their times
 * (lib/transcribe.ts). `video` is the path of either: /api/videos/x.mp4 or /api/audio/x.m4a.
 *
 * GET  /api/videos/transcript?video=/api/videos/x.mp4[&full=1]
 *        -> { status: none|running|done|error, progress, error?, engine, transcript? }
 *           (`transcript` = { language, words: [{ text, start, end }] } only with full=1)
 * POST /api/videos/transcript { video }          -> start transcribing in the background
 * PUT  /api/videos/transcript { video, words }   -> replace the words (corrections)
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { AUDIO_SRC_RE, VIDEO_SRC_RE } from '../../../lib/canvas.ts';
import { json, readJsonBody } from '../../../lib/http.ts';
import { startTranscript, transcribeEngine, transcriptStatus, wordsSchema, writeTranscript } from '../../../lib/transcribe.ts';
import { VideoError } from '../../../lib/videos.ts';

export const prerender = false;

/** A video clip, or a sound file (the voice-over). */
const videoSchema = z.string().refine((v) => VIDEO_SRC_RE.test(v) || AUDIO_SRC_RE.test(v));

async function answer(work: () => Promise<unknown>): Promise<Response> {
  try {
    return json(await work());
  } catch (err) {
    if (err instanceof VideoError) return json({ error: err.message }, err.status);
    throw err;
  }
}

export const GET: APIRoute = ({ url }) => {
  const video = videoSchema.safeParse(url.searchParams.get('video'));
  if (!video.success) return json({ error: 'Unknown video clip.' }, 400);
  return answer(async () => ({ ...(await transcriptStatus(video.data, url.searchParams.has('full'))), engine: await transcribeEngine() }));
};

export const POST: APIRoute = async ({ request }) => {
  const body = z.object({ video: videoSchema }).safeParse(await readJsonBody(request));
  if (!body.success) return json({ error: 'Unknown video clip.' }, 400);
  return answer(() => startTranscript(body.data.video));
};

export const PUT: APIRoute = async ({ request }) => {
  const body = z.object({ video: videoSchema, words: wordsSchema }).safeParse(await readJsonBody(request));
  if (!body.success) return json({ error: 'Invalid transcript.' }, 400);
  return answer(async () => ({ status: 'done', progress: 1, transcript: await writeTranscript(body.data.video, body.data.words) }));
};
