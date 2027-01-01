/**
 * POST /api/v1/images/import { url, projectId? } -> download an image from the web into the uploads;
 * responds 201 { src, width, height }. SVG files are converted to PNG.
 * Only public http(s) addresses, maximum 10 MB. Use `src` in an `image` element or as a chat attachment.
 * With `projectId` the image is shared in that project only, and other projects do not see it (404,
 * and nothing is stored, if there is no such project).
 */
import type { APIRoute } from 'astro';
import { errorResponse, importFromApi, importImageSchema } from '../../../../lib/api-actions.ts';
import { json, readJsonBody } from '../../../../lib/http.ts';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const parsed = importImageSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid body. Send { "url": "https://...", "projectId"?: "..." }.' }, 400);
  try {
    return json(await importFromApi(parsed.data), 201);
  } catch (err) {
    return errorResponse(err);
  }
};
