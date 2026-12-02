/**
 * GET /s/:token/:n.png -> the nth slide of the shared design, as a PNG.
 * No sign-in; the token in the address is what guards it. ?download=1 to save it as a file.
 */
import { createHash } from 'node:crypto';
import type { APIRoute } from 'astro';
import { renderSlidePng } from '../../../lib/render-png.ts';
import { readSharedDesign } from '../../../lib/designs.ts';

export const prerender = false;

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
  const etag = `"${createHash('sha1')
    .update(JSON.stringify([canvas.width, canvas.height, canvas.designSystem ?? null, slide]))
    .digest('base64url')}"`;
  const name = `slide-${String(number).padStart(2, '0')}.png`;
  const headers = {
    etag,
    'cache-control': 'private, no-cache',
    'content-disposition': `${url.searchParams.has('download') ? 'attachment' : 'inline'}; filename="${name}"`,
  };
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(await renderSlidePng(canvas, slide)), {
    headers: { ...headers, 'content-type': 'image/png' },
  });
};
