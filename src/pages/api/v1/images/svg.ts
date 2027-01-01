/**
 * POST /api/v1/images/svg { svg, width?, projectId? } -> draw SVG markup into a PNG in the uploads;
 * responds 201 { src, width, height }. `width` is the PNG width in px (default 1200, max 2400).
 * Scripts, embedded HTML and references outside the file are removed before drawing.
 * With `projectId` the image is shared in that project only, and other projects do not see it (404,
 * and nothing is stored, if there is no such project).
 */
import type { APIRoute } from 'astro';
import { drawFromApi, drawSvgSchema, errorResponse } from '../../../../lib/api-actions.ts';
import { json, readJsonBody } from '../../../../lib/http.ts';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const parsed = drawSvgSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid body. Send { "svg": "<svg ...>", "width"?: number, "projectId"?: "..." }.' }, 400);
  try {
    return json(await drawFromApi(parsed.data), 201);
  } catch (err) {
    return errorResponse(err);
  }
};
