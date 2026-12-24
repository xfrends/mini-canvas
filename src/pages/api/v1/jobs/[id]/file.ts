/** GET /api/v1/jobs/:id/file -> the finished MP4 of a video job (kept for 30 minutes). */
import type { APIRoute } from 'astro';
import { json } from '../../../../../lib/http.ts';
import { exportFile } from '../../../../../lib/video-jobs.ts';

export const prerender = false;

export const GET: APIRoute = async ({ params }) =>
  (await exportFile(params.id ?? '')) ?? json({ error: 'This video is not ready or has expired.' }, 404);
