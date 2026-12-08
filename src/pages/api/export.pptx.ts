/**
 * GET /api/export.pptx -> the active design as an editable PowerPoint file (lib/export-pptx.ts).
 * Used by "Share -> Download as PowerPoint (PPTX)"; other apps use /api/v1/designs/:id/pptx.
 */
import type { APIRoute } from 'astro';
import { getActiveDesign, readDesignCanvas } from '../../lib/designs.ts';
import { pptxResponse } from '../../lib/export-pptx.ts';
import { json } from '../../lib/http.ts';

export const prerender = false;

export const GET: APIRoute = async () => {
  const design = await getActiveDesign();
  const canvas = await readDesignCanvas(design.id);
  if (!canvas) return json({ error: 'Design not found.' }, 404);
  return pptxResponse(canvas, design.title, design.id);
};
