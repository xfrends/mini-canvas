/**
 * POST /api/v1/images/import { url, projectId? } -> download an image from the web into the uploads;
 * responds 201 { src, width, height }. SVG files are converted to PNG.
 * Only public http(s) addresses, maximum 10 MB. Use `src` in an `image` element or as a chat attachment.
 * With `projectId` the image is shared in that project only, and other projects do not see it (404,
 * and nothing is stored, if there is no such project).
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { errorResponse, requireProject } from '../../../../lib/api-actions.ts';
import { json, readJsonBody } from '../../../../lib/http.ts';
import { ImageError, importImage } from '../../../../lib/images.ts';
import { shareInProject } from '../../../../lib/library.ts';

export const prerender = false;

const bodySchema = z.object({ url: z.string().trim().min(1).max(2000), projectId: z.string().max(100).optional() });

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid body. Send { "url": "https://...", "projectId"?: "..." }.' }, 400);
  try {
    const { url, projectId } = parsed.data;
    if (projectId !== undefined) await requireProject(projectId);
    const image = await importImage(url);
    if (projectId !== undefined) await shareInProject(image.src, projectId);
    return json(image, 201);
  } catch (err) {
    if (err instanceof ImageError) return json({ error: err.message }, err.status);
    return errorResponse(err);
  }
};
