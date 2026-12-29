/**
 * GET  /api/upload -> the uploaded images the open design sees: [{ src }]
 * POST /api/upload -> upload one image (body = raw file contents); responds { src }
 *
 * `?folder=<id>` puts the image in that folder of the upload library (default: Assets).
 * Only PNG, JPEG, GIF, and WebP (detected from the file contents), maximum 10 MB.
 */
import type { APIRoute } from 'astro';
import { json } from '../../lib/http.ts';
import { listLibrary, placeUpload } from '../../lib/library.ts';
import { MAX_UPLOAD_BYTES, saveUpload, uploadSrc } from '../../lib/uploads.ts';

export const prerender = false;

export const GET: APIRoute = async () =>
  json((await listLibrary()).items.filter((item) => item.kind === 'image').map(({ src }) => ({ src })));

export const POST: APIRoute = async ({ request, url }) => {
  // Reject early if the client already declares a size that is too large.
  if (Number(request.headers.get('content-length') ?? 0) > MAX_UPLOAD_BYTES) {
    return json({ error: 'Maximum image size is 10 MB.' }, 413);
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0) return json({ error: 'Empty file.' }, 400);
  if (bytes.length > MAX_UPLOAD_BYTES) return json({ error: 'Maximum image size is 10 MB.' }, 413);

  const name = await saveUpload(bytes);
  if (!name) return json({ error: 'Unsupported format. Use PNG, JPEG, GIF, or WebP.' }, 415);
  const folder = await placeUpload(uploadSrc(name), url.searchParams.get('folder'), url.searchParams.get('shared') === '1');
  return json({ src: uploadSrc(name), folder }, 201);
};
