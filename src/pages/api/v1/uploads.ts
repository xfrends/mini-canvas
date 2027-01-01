/**
 * POST /api/v1/uploads -> upload one image; responds { src }.
 *
 * Two ways to send it:
 * - a raw body containing the image (Content-Type: image/png, etc.)
 * - multipart/form-data with a "file" field
 *
 * ?project=<id> (optional): the image is shared in that project only, and other projects do not see
 * it. 404, and nothing is stored, if there is no such project.
 *
 * The resulting `src` is used as an attachment in POST /api/v1/designs/:id/chat.
 * Only PNG, JPEG, GIF, and WebP (detected from the file contents), maximum 10 MB.
 */
import type { APIRoute } from 'astro';
import { errorResponse, requireProject } from '../../../lib/api-actions.ts';
import { json } from '../../../lib/http.ts';
import { shareInProject } from '../../../lib/library.ts';
import { MAX_UPLOAD_BYTES, saveUpload, uploadSrc } from '../../../lib/uploads.ts';

export const prerender = false;

const tooBig = () => json({ error: 'Maximum image size is 10 MB.' }, 413);

export const POST: APIRoute = async ({ request, url }) => {
  // Reject early if the client already declares a size that is too large (with a little room for the multipart wrapper).
  if (Number(request.headers.get('content-length') ?? 0) > MAX_UPLOAD_BYTES + 64 * 1024) return tooBig();

  let bytes: Uint8Array;
  if (request.headers.get('content-type')?.includes('multipart/form-data')) {
    let file: FormDataEntryValue | null;
    try {
      file = (await request.formData()).get('file');
    } catch {
      return json({ error: 'Invalid multipart body.' }, 400);
    }
    if (!(file instanceof File)) return json({ error: 'Missing "file" field.' }, 400);
    bytes = new Uint8Array(await file.arrayBuffer());
  } else {
    bytes = new Uint8Array(await request.arrayBuffer());
  }

  if (bytes.length === 0) return json({ error: 'Empty file.' }, 400);
  if (bytes.length > MAX_UPLOAD_BYTES) return tooBig();
  const project = url.searchParams.get('project');
  try {
    if (project !== null) await requireProject(project);
  } catch (err) {
    return errorResponse(err);
  }
  const name = await saveUpload(bytes);
  if (!name) return json({ error: 'Unsupported format. Use PNG, JPEG, GIF, or WebP.' }, 415);
  const src = uploadSrc(name);
  if (project !== null) await shareInProject(src, project);
  return json({ src }, 201);
};
