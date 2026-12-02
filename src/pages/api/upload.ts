/**
 * GET  /api/upload -> list of uploaded images: [{ src }]
 * POST /api/upload -> upload one image (body = raw file contents); responds { src }
 *
 * Only PNG, JPEG, GIF, and WebP (detected from the file contents), maximum 10 MB.
 */
import type { APIRoute } from 'astro';
import { json } from '../../lib/http.ts';
import { MAX_UPLOAD_BYTES, listUploads, saveUpload, uploadSrc } from '../../lib/uploads.ts';

export const prerender = false;

export const GET: APIRoute = async () => json((await listUploads()).map((name) => ({ src: uploadSrc(name) })));

export const POST: APIRoute = async ({ request }) => {
  // Reject early if the client already declares a size that is too large.
  if (Number(request.headers.get('content-length') ?? 0) > MAX_UPLOAD_BYTES) {
    return json({ error: 'Maximum image size is 10 MB.' }, 413);
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0) return json({ error: 'Empty file.' }, 400);
  if (bytes.length > MAX_UPLOAD_BYTES) return json({ error: 'Maximum image size is 10 MB.' }, 413);

  const name = await saveUpload(bytes);
  if (!name) return json({ error: 'Unsupported format. Use PNG, JPEG, GIF, or WebP.' }, 415);
  return json({ src: uploadSrc(name) }, 201);
};
