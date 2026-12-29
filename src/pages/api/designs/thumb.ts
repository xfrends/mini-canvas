/**
 * GET /api/designs/thumb?id=<design id>&v=<anything>[&size=large] -> a small PNG of the design's
 * first slide, for the design list (`size=large`: for the cards on the start page).
 *
 * `v` only makes the address change when the design does (the list passes the design's last
 * change), so the browser may keep the picture forever; the server keeps the last ones drawn too.
 */
import type { APIRoute } from 'astro';
import { canOpenDesign, readDesignCanvas } from '../../../lib/designs.ts';
import { renderSlidePng } from '../../../lib/render-png.ts';

export const prerender = false;

/** Longer side of the thumbnail in px (shown at about half of that, for sharp screens). */
const THUMB_SIDE = 200;
const LARGE_SIDE = 640;
const MAX_KEPT = 120;
const kept = new Map<string, Promise<Buffer | null>>();

async function draw(id: string, side: number): Promise<Buffer | null> {
  const canvas = await readDesignCanvas(id);
  const slide = canvas?.slides[0];
  return canvas && slide ? renderSlidePng(canvas, slide, side) : null;
}

export const GET: APIRoute = async ({ url }) => {
  const id = url.searchParams.get('id') ?? '';
  if (!(await canOpenDesign(id))) return new Response('Not found', { status: 404 });
  const large = url.searchParams.get('size') === 'large';
  const key = `${id}:${large ? 'l' : 's'}:${(url.searchParams.get('v') ?? '').slice(0, 64)}`;
  let drawing = kept.get(key);
  if (!drawing) {
    drawing = draw(id, large ? LARGE_SIDE : THUMB_SIDE).catch(() => null);
    kept.set(key, drawing);
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
  }
  const png = await drawing;
  if (!png) {
    kept.delete(key);
    return new Response('Not found', { status: 404 });
  }
  return new Response(new Uint8Array(png), {
    headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=31536000, immutable' },
  });
};
