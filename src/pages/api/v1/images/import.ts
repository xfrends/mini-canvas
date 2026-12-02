/**
 * POST /api/v1/images/import { url } -> download an image from the web into the uploads;
 * responds 201 { src, width, height }. SVG files are converted to PNG.
 * Only public http(s) addresses, maximum 10 MB. Use `src` in an `image` element or as a chat attachment.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { json, readJsonBody } from '../../../../lib/http.ts';
import { ImageError, importImage } from '../../../../lib/images.ts';

export const prerender = false;

const bodySchema = z.object({ url: z.string().trim().min(1).max(2000) });

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid body. Send { "url": "https://..." }.' }, 400);
  try {
    return json(await importImage(parsed.data.url), 201);
  } catch (err) {
    if (err instanceof ImageError) return json({ error: err.message }, err.status);
    throw err;
  }
};
