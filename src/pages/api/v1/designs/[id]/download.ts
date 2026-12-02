/**
 * GET /api/v1/designs/:id/download -> all slides as a ZIP of PNGs
 * (slide-01.png, slide-02.png, ...), at that design's canvas size.
 */
import type { APIRoute } from 'astro';
import { findDesign, notFound } from '../../../../../lib/api-v1.ts';
import { renderSlidePng } from '../../../../../lib/render-png.ts';
import { readDesignCanvas } from '../../../../../lib/designs.ts';
import { createZip } from '../../../../../scripts/zip.ts';

export const prerender = false;

export const GET: APIRoute = async ({ params }) => {
  const found = await findDesign(params.id);
  const canvas = found && (await readDesignCanvas(found.design.id));
  if (!found || !canvas) return notFound();

  const entries = [];
  for (const [i, slide] of canvas.slides.entries()) {
    entries.push({
      name: `slide-${String(i + 1).padStart(2, '0')}.png`,
      data: new Uint8Array(await renderSlidePng(canvas, slide)),
    });
  }
  return new Response(createZip(entries), {
    headers: {
      'content-type': 'application/zip',
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename="mini-canvas-${found.design.id}.zip"`,
    },
  });
};
