/** The file in an upload request of /api/v1, sent as the raw body or as multipart field "file". */
import type { APIContext } from 'astro';
import { ApiError } from './api-actions.ts';
import { findDesign } from './api-v1.ts';

/** A multipart body is held in memory while it is read, so it has a lower limit than a raw one. */
const MAX_MULTIPART_BYTES = 100 * 1024 * 1024;

export interface MediaUpload {
  body: ReadableStream<Uint8Array>;
  /** The file's own name (`?name=`, else the multipart file name). */
  name: string;
  /** Folder of the upload library (`?folder=`); null = the default for this kind of file. */
  folder: string | null;
  /** `?shared=1`: every design of the project sees it. */
  shared: boolean;
  /** The design it is for (`?design=`); undefined = the active one. */
  designId: string | undefined;
}

export async function readMediaUpload({ request, url }: Pick<APIContext, 'request' | 'url'>, maxBytes: number): Promise<MediaUpload> {
  const query = url.searchParams;
  const designId = query.get('design') || undefined;
  if (designId && !(await findDesign(designId))) throw new ApiError('Design not found.', 404);
  const rest = { folder: query.get('folder'), shared: query.get('shared') === '1', designId };
  const name = query.get('name') ?? '';

  const size = Number(request.headers.get('content-length') ?? 0);
  const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);
  if (size > maxBytes + 64 * 1024) throw new ApiError(`Maximum file size is ${mb(maxBytes)} MB.`, 413);
  if (!request.headers.get('content-type')?.includes('multipart/form-data')) {
    if (!request.body) throw new ApiError('Empty file.', 400);
    return { body: request.body, name, ...rest };
  }

  if (!size) throw new ApiError('A multipart upload needs a Content-Length header. Send the file as the raw body instead.', 411);
  if (size > MAX_MULTIPART_BYTES + 64 * 1024) {
    throw new ApiError(`A multipart upload can be at most ${mb(MAX_MULTIPART_BYTES)} MB. Send a larger file as the raw body.`, 413);
  }
  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get('file');
  } catch {
    throw new ApiError('Invalid multipart body.', 400);
  }
  if (!(file instanceof File)) throw new ApiError('Missing "file" field.', 400);
  return { body: file.stream(), name: name || file.name, ...rest };
}
