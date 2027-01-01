/**
 * POST /api/v1/designs/:id/duplicate { title?, projectId? } -> 201 { design, canvas }
 *
 * A copy of the design's canvas (slides, timing, sound, design system) with its agent and model; the
 * conversation and the share link are not copied. Without `title` it is called "<title> (copy)",
 * without `projectId` it goes into the same project. The body may be empty. The design open in the
 * app stays open.
 */
import type { APIRoute } from 'astro';
import { copyDesignSchema, duplicateFromApi, errorResponse } from '../../../../../lib/api-actions.ts';
import { originOf } from '../../../../../lib/api-v1.ts';
import { json, readJsonBody } from '../../../../../lib/http.ts';

export const prerender = false;

export const POST: APIRoute = async ({ params, request, url }) => {
  const parsed = copyDesignSchema.safeParse((await readJsonBody(request)) ?? {});
  if (!parsed.success) return json({ error: 'Invalid body.', details: parsed.error.issues }, 400);
  try {
    return json(await duplicateFromApi(params.id ?? '', parsed.data, originOf(request, url)), 201);
  } catch (err) {
    return errorResponse(err);
  }
};
