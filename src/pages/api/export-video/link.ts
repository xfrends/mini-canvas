/** GET /api/export-video/link?id=... -> { url, name }: a temporary link to the MP4, for the mobile app's downloader. */
import type { APIRoute } from 'astro';
import { signedFileLink } from '../../../lib/auth.ts';
import { canOpenDesign } from '../../../lib/designs.ts';
import { json } from '../../../lib/http.ts';
import { exportName, exportStatus } from '../../../lib/video-jobs.ts';

export const prerender = false;

export const GET: APIRoute = async ({ url }) => {
  const id = url.searchParams.get('id') ?? '';
  const job = exportStatus(id);
  if (!job || !(await canOpenDesign(job.designId))) return json({ error: 'No such export (it may have expired).' }, 404);
  return json({ url: signedFileLink(id), name: exportName(id) });
};
