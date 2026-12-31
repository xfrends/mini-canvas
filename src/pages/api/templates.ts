/**
 * GET  /api/templates -> { templates: [{ id, name, about, slides }] }  the templates, laid out for the open design
 * POST /api/templates { template, slide? }  put all its slides, or only number `slide`, into the open design
 *                     -> the canvas, as from /api/canvas
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { CanvasError, insertSlides, readCanvas, slideNumberSchema } from '../../lib/canvas.ts';
import { json, readJsonBody } from '../../lib/http.ts';
import { templatesFor } from '../../lib/templates.ts';
import { GET as canvas } from './canvas.ts';

export const prerender = false;

const bodySchema = z.object({ template: z.string().min(1).max(40), slide: slideNumberSchema.optional() });

export const GET: APIRoute = async () => json({ templates: templatesFor(await readCanvas()) });

export const POST: APIRoute = async (context) => {
  const parsed = bodySchema.safeParse(await readJsonBody(context.request));
  if (!parsed.success) return json({ error: 'Invalid action or parameters.' }, 400);
  const { template, slide } = parsed.data;
  const all = templatesFor(await readCanvas()).find((t) => t.id === template)?.slides;
  const slides = slide === undefined ? all : all?.slice(slide - 1, slide);
  if (!slides?.length) return json({ error: 'Template not found.' }, 404);
  try {
    await insertSlides(slides);
  } catch (err) {
    if (err instanceof CanvasError) return json({ error: err.message }, 400);
    throw err;
  }
  return canvas(context);
};
