/**
 * GET /api/v1/designs/:id/slides/:n.png -> the nth slide as a PNG at canvas size
 * GET /api/v1/designs/:id/slides/:n.svg -> the same slide as SVG
 */
import type { APIRoute } from 'astro';
import { findDesign, notFound } from '../../../../../../lib/api-v1.ts';
import { json } from '../../../../../../lib/http.ts';
import { renderSlidePng, renderSlideSvg } from '../../../../../../lib/render-png.ts';
import { readDesignCanvas } from '../../../../../../lib/designs.ts';

export const prerender = false;

export const GET: APIRoute = async ({ params }) => {
  const match = /^(\d{1,3})\.(png|svg)$/.exec(params.slide ?? '');
  if (!match) return json({ error: 'Use the form <number>.png or <number>.svg, e.g. 1.png.' }, 400);
  const found = await findDesign(params.id);
  const canvas = found && (await readDesignCanvas(found.design.id));
  if (!found || !canvas) return notFound();

  const number = Number(match[1]);
  const slide = canvas.slides[number - 1];
  if (!slide) return json({ error: `Slide ${number} does not exist (slide count: ${canvas.slides.length}).` }, 404);

  const name = `slide-${String(number).padStart(2, '0')}.${match[2]}`;
  const headers = { 'cache-control': 'no-store', 'content-disposition': `inline; filename="${name}"` };
  if (match[2] === 'svg') {
    return new Response(await renderSlideSvg(canvas, slide), {
      headers: { ...headers, 'content-type': 'image/svg+xml; charset=utf-8' },
    });
  }
  return new Response(new Uint8Array(await renderSlidePng(canvas, slide)), {
    headers: { ...headers, 'content-type': 'image/png' },
  });
};
