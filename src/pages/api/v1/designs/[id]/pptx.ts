/**
 * GET /api/v1/designs/:id/pptx -> all slides as one editable PowerPoint file.
 * Text, shapes, lines, tables and pictures stay editable; charts and diagrams are pictures
 * (see lib/export-pptx.ts).
 */
import type { APIRoute } from 'astro';
import { findDesign, notFound } from '../../../../../lib/api-v1.ts';
import { readDesignCanvas } from '../../../../../lib/designs.ts';
import { pptxResponse } from '../../../../../lib/export-pptx.ts';

export const prerender = false;

export const GET: APIRoute = async ({ params }) => {
  const found = await findDesign(params.id);
  const canvas = found && (await readDesignCanvas(found.design.id));
  if (!found || !canvas) return notFound();
  return pptxResponse(canvas, found.design.title, found.design.id);
};
