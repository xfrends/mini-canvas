/** GET /api/export-video/file?id=... -> the finished MP4 of an export job. */
import type { APIRoute } from 'astro';
import { json } from '../../../lib/http.ts';
import { exportFile } from '../../../lib/video-jobs.ts';

export const prerender = false;

export const GET: APIRoute = async ({ url }) =>
  (await exportFile(url.searchParams.get('id') ?? '')) ?? json({ error: 'This video is not ready or has expired.' }, 404);
