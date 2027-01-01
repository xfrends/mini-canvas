/**
 * GET /api/v1/designs/:id/video -> the design as one MP4 video (H.264 + AAC, 30 fps).
 * Each slide is a scene shown for its `duration`, with its `transition`; video clips on a slide
 * play inside it. The request stays open while the video renders, which takes about as long as
 * the video itself: give the client a long timeout.
 *
 * POST /api/v1/designs/:id/video -> render it as a job instead: 202 { job } at once; when
 * GET /api/v1/jobs/:id says "done", the MP4 is at the job's `file` address.
 *   { loudness? }  the sound is brought to -14 LUFS, peaks at most -1 dBTP, unless this is false.
 *                  The body may be empty
 */
import type { APIRoute } from 'astro';
import { rm } from 'node:fs/promises';
import { errorResponse, jobView, startVideoJob, videoOptionsSchema } from '../../../../../lib/api-actions.ts';
import { findDesign, notFound, originOf } from '../../../../../lib/api-v1.ts';
import { readDesignCanvas } from '../../../../../lib/designs.ts';
import { renderVideo } from '../../../../../lib/export-video.ts';
import { json, readJsonBody } from '../../../../../lib/http.ts';
import { fileResponse } from '../../../../../lib/video-jobs.ts';
import { VideoError } from '../../../../../lib/videos.ts';

export const prerender = false;

export const GET: APIRoute = async ({ params }) => {
  const found = await findDesign(params.id);
  const canvas = found && (await readDesignCanvas(found.design.id));
  if (!found || !canvas) return notFound();
  try {
    const { file, dir } = await renderVideo(canvas);
    const response = await fileResponse(file, found.design.title, found.design.id);
    // The temporary folder is removed once the file has been sent (or the client went away).
    const cleanup = () => void rm(dir, { recursive: true, force: true });
    setTimeout(cleanup, 30 * 60 * 1000).unref(); // in case the stream is never read to the end
    const body = response.body!.pipeThrough(new TransformStream({ flush: cleanup, cancel: cleanup } as Transformer));
    return new Response(body, { headers: response.headers });
  } catch (err) {
    if (err instanceof VideoError) return json({ error: err.message }, err.status);
    throw err;
  }
};

export const POST: APIRoute = async ({ params, request, url }) => {
  const parsed = videoOptionsSchema.safeParse((await readJsonBody(request)) ?? {});
  if (!parsed.success) return json({ error: 'Invalid body.', details: parsed.error.issues }, 400);
  try {
    return json({ job: jobView(await startVideoJob(params.id ?? '', parsed.data), originOf(request, url)) }, 202);
  } catch (err) {
    return errorResponse(err);
  }
};
