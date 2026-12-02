/**
 * POST /api/v1/images/svg { svg, width? } -> draw SVG markup into a PNG in the uploads;
 * responds 201 { src, width, height }. `width` is the PNG width in px (default 1200, max 2400).
 * Scripts, embedded HTML and references outside the file are removed before drawing.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { json, readJsonBody } from '../../../../lib/http.ts';
import { ImageError, drawSvg } from '../../../../lib/images.ts';

export const prerender = false;

const bodySchema = z.object({ svg: z.string().min(1), width: z.number().finite().positive().optional() });

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid body. Send { "svg": "<svg ...>", "width"?: number }.' }, 400);
  try {
    return json(await drawSvg(parsed.data.svg, parsed.data.width), 201);
  } catch (err) {
    if (err instanceof ImageError) return json({ error: err.message }, err.status);
    throw err;
  }
};
