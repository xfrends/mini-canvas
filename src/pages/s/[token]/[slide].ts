/**
 * GET /s/:token/:n.png -> the nth slide of the shared design, as a PNG.
 * No sign-in; the token in the address is what guards it. ?download=1 to save it as a file,
 * ?size=large for the slideshow: sharp on a large screen, whatever the size of the canvas.
 */
import { createHash } from 'node:crypto';
import type { APIRoute } from 'astro';
import { rasterizeSvg, renderSlidePng, renderSlideSvg } from '../../../lib/render-png.ts';
import { readSharedDesign } from '../../../lib/designs.ts';

export const prerender = false;

/** Longer side of a picture for the slideshow, in px. */
const LARGE = 1920;

/** The pictures drawn last, by what is on them: an audience asks for the same slide at the same time. */
const drawn = new Map<string, Promise<Buffer>>();
const MAX_DRAWN = 40;
function keep(key: string, draw: () => Promise<Buffer>): Promise<Buffer> {
  const found = drawn.get(key);
  const picture = found ?? draw();
  drawn.delete(key);
  drawn.set(key, picture); // the newest one goes last
  if (!found) picture.catch(() => drawn.delete(key));
  if (drawn.size > MAX_DRAWN) drawn.delete(drawn.keys().next().value!);
  return picture;
}

const notFound = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });

export const GET: APIRoute = async ({ params, request, url }) => {
  const match = /^(\d{1,3})\.png$/.exec(params.slide ?? '');
  const shared = match && (await readSharedDesign(params.token));
  if (!match || !shared) return notFound();
  const { canvas } = shared;
  const number = Number(match[1]);
  const slide = canvas.slides[number - 1];
  if (!slide) return notFound();

  // ETag from the slide content: the browser always revalidates (the link is live), but a
  // slide that has not changed is not rendered again.
  const large = url.searchParams.get('size') === 'large';
  const etag = `"${createHash('sha1')
    .update(JSON.stringify([canvas.width, canvas.height, canvas.designSystem ?? null, slide, large]))
    .digest('base64url')}"`;
  const name = `slide-${String(number).padStart(2, '0')}.png`;
  const headers = {
    etag,
    'cache-control': 'private, no-cache',
    'content-disposition': `${url.searchParams.has('download') ? 'attachment' : 'inline'}; filename="${name}"`,
  };
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
  const scale = Math.max(1, LARGE / Math.max(canvas.width, canvas.height));
  const png = await keep(etag, async () => (large && scale > 1 ? rasterizeSvg(await renderSlideSvg(canvas, slide), Math.round(canvas.width * scale)) : renderSlidePng(canvas, slide)));
  return new Response(new Uint8Array(png), {
    headers: { ...headers, 'content-type': 'image/png' },
  });
};
