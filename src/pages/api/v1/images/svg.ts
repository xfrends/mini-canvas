/**
 * POST /api/v1/images/svg { svg, width?, projectId? } -> draw SVG markup into a PNG in the uploads;
 * responds 201 { src, width, height }. `width` is the PNG width in px (default 1200, max 2400).
 * Scripts, embedded HTML and references outside the file are removed before drawing.
 * With `projectId` the image is shared in that project only, and other projects do not see it (404,
 * and nothing is stored, if there is no such project).
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { errorResponse, requireProject } from '../../../../lib/api-actions.ts';
import { json, readJsonBody } from '../../../../lib/http.ts';
import { ImageError, drawSvg } from '../../../../lib/images.ts';
import { shareInProject } from '../../../../lib/library.ts';

export const prerender = false;

const bodySchema = z.object({ svg: z.string().min(1), width: z.number().finite().positive().optional(), projectId: z.string().max(100).optional() });

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid body. Send { "svg": "<svg ...>", "width"?: number, "projectId"?: "..." }.' }, 400);
  try {
    const { svg, width, projectId } = parsed.data;
    if (projectId !== undefined) await requireProject(projectId);
    const image = await drawSvg(svg, width);
    if (projectId !== undefined) await shareInProject(image.src, projectId);
    return json(image, 201);
  } catch (err) {
    if (err instanceof ImageError) return json({ error: err.message }, err.status);
    return errorResponse(err);
  }
};
