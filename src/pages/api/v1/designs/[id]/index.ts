/**
 * GET    /api/v1/designs/:id -> { design, canvas, elements }
 *        canvas   = size, slide count, and download links
 *        elements = contents of each slide (list of elements), same as data/canvases/<id>.json
 * DELETE /api/v1/designs/:id -> delete the design along with its canvas
 */
import type { APIRoute } from 'astro';
import { busy, canvasView, findDesign, notFound, originOf, designView } from '../../../../../lib/api-v1.ts';
import { json } from '../../../../../lib/http.ts';
import { deleteDesign, isChatRunning, readDesignCanvas } from '../../../../../lib/designs.ts';

export const prerender = false;

export const GET: APIRoute = async ({ params, request, url }) => {
  const found = await findDesign(params.id);
  const canvas = found && (await readDesignCanvas(found.design.id));
  if (!found || !canvas) return notFound();
  return json({
    design: designView(found.design, found.activeId),
    canvas: canvasView(originOf(request, url), found.design.id, canvas),
    designSystem: canvas.designSystem,
    elements: canvas.slides.map((slide, i) => ({ slide: i + 1, elements: slide.elements })),
  });
};

export const DELETE: APIRoute = async ({ params }) => {
  const found = await findDesign(params.id);
  if (!found) return notFound();
  if (isChatRunning(found.design.id)) return busy();
  await deleteDesign(found.design.id);
  return json({ deleted: found.design.id });
};
