/** GET /api/uploads/<name> -> contents of an uploaded image. */
import type { APIRoute } from 'astro';
import { readUpload } from '../../../lib/uploads.ts';

export const prerender = false;

export const GET: APIRoute = async ({ params }) => {
  const file = await readUpload(params.name ?? '');
  if (!file) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      'content-type': file.mime,
      // File names are unique per upload, so long caching is safe.
      'cache-control': 'private, max-age=31536000, immutable',
      // Don't let the browser guess another type (e.g. HTML) from the file contents.
      'x-content-type-options': 'nosniff',
    },
  });
};
