/**
 * GET    /api/templates?look=own -> { templates, own }: the built-in and the user's own templates, each
 *                                   { id, name, about, slides }, laid out for the open design. `look=own` =
 *                                   the user's in the colors they were saved with, not the design's.
 * POST   /api/templates          -> actions:
 *   { action: "use", template, slide?, look? }  put all its slides, or only number `slide`, into the open
 *                                               design; answers with the canvas, as /api/canvas does
 *   { action: "save", name, slide? }            keep the open design (or one slide of it) as a template
 *   { action: "rename", id, name }              rename one of the user's own
 * DELETE /api/templates?id=...   -> delete one of the user's own
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { CanvasError, insertSlides, readCanvas, slideNumberSchema } from '../../lib/canvas.ts';
import { json, readJsonBody } from '../../lib/http.ts';
import { deleteTemplate, ownTemplatesFor, renameTemplate, saveTemplate, templateNameSchema } from '../../lib/own-templates.ts';
import { templatesFor } from '../../lib/templates.ts';
import { GET as canvas } from './canvas.ts';

export const prerender = false;

const look = z.enum(['own', 'design']).optional();
const id = z.string().min(1).max(40);
const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('use'), template: id, slide: slideNumberSchema.optional(), look }),
  z.object({ action: z.literal('save'), name: templateNameSchema, slide: slideNumberSchema.optional() }),
  z.object({ action: z.literal('rename'), id, name: templateNameSchema }),
]);

const notFound = () => json({ error: 'Template not found.' }, 404);

export const GET: APIRoute = async ({ url }) => {
  const design = await readCanvas();
  return json({ templates: templatesFor(design), own: await ownTemplatesFor(design, url.searchParams.get('look') === 'own') });
};

export const POST: APIRoute = async (context) => {
  const parsed = bodySchema.safeParse(await readJsonBody(context.request));
  if (!parsed.success) return json({ error: 'Invalid action or parameters.' }, 400);
  const body = parsed.data;
  try {
    if (body.action === 'save') return json({ id: await saveTemplate(body.name, body.slide) });
    if (body.action === 'rename') return (await renameTemplate(body.id, body.name)) ? json({ ok: true }) : notFound();
    const design = await readCanvas();
    const all = [...templatesFor(design), ...(await ownTemplatesFor(design, body.look === 'own'))].find((t) => t.id === body.template)?.slides;
    const slides = body.slide === undefined ? all : all?.slice(body.slide - 1, body.slide);
    if (!slides?.length) return notFound();
    await insertSlides(slides);
  } catch (err) {
    if (err instanceof CanvasError) return json({ error: err.message }, 400);
    throw err;
  }
  return canvas(context);
};

export const DELETE: APIRoute = async ({ url }) => ((await deleteTemplate(url.searchParams.get('id') ?? '')) ? json({ ok: true }) : notFound());
