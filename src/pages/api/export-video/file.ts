/** GET /api/export-video/file?id=... -> the finished MP4 of an export job. */
import type { APIRoute } from 'astro';
import { isSignedFileLink } from '../../../lib/auth.ts';
import { canOpenDesign } from '../../../lib/designs.ts';
import { json } from '../../../lib/http.ts';
import { exportFile, exportStatus } from '../../../lib/video-jobs.ts';

export const prerender = false;

export const GET: APIRoute = async ({ url }) => {
  const id = url.searchParams.get('id') ?? '';
  const job = exportStatus(id);
  // A signed link (the mobile app's downloader) comes without a session, so without a user.
  const allowed = job && (isSignedFileLink(url) || (await canOpenDesign(job.designId)));
  return (allowed ? await exportFile(id) : null) ?? json({ error: 'This video is not ready or has expired.' }, 404);
};
