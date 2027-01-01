/**
 * GET    /api/v1/jobs/:id -> { job } the state of a chat, video, voice-over or music job (lib/api-actions.ts)
 *        status = "running" | "done" | "error" | "canceled"; a finished chat, voice-over or
 *        music job has its answer in `result`, a finished video the address of the MP4 in `file`
 * DELETE /api/v1/jobs/:id -> stop a running chat
 */
import type { APIRoute } from 'astro';
import { cancelJob, errorResponse, jobView } from '../../../../../lib/api-actions.ts';
import { originOf } from '../../../../../lib/api-v1.ts';
import { json } from '../../../../../lib/http.ts';

export const prerender = false;

export const GET: APIRoute = ({ params, request, url }) => {
  const job = jobView(params.id ?? '', originOf(request, url));
  return job ? json({ job }) : json({ error: 'No such job (it may have expired).' }, 404);
};

export const DELETE: APIRoute = ({ params }) => {
  try {
    cancelJob(params.id ?? '');
    return json({ canceled: params.id });
  } catch (err) {
    return errorResponse(err);
  }
};
