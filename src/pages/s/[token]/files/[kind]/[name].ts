/**
 * GET /s/:token/files/:kind/:name -> a picture, clip or sound of the shared design, for its player.
 * No sign-in; only the files the design uses now are served (lib/shared-video.ts).
 */
import type { APIRoute } from 'astro';
import { audioResponse } from '../../../../../lib/audio.ts';
import { readSharedDesign } from '../../../../../lib/designs.ts';
import { filesOf } from '../../../../../lib/shared-video.ts';
import { readUpload } from '../../../../../lib/uploads.ts';
import { videoResponse } from '../../../../../lib/videos.ts';

export const prerender = false;

const notFound = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });

export const GET: APIRoute = async ({ params, request }) => {
  const { token, kind = '', name = '' } = params;
  const shared = await readSharedDesign(token);
  if (!shared || !filesOf(shared.canvas).has(`${kind}/${name}`)) return notFound();
  const range = request.headers.get('range');
  if (kind === 'videos') return videoResponse(name, range);
  if (kind === 'audio') return audioResponse(name, range);
  const file = await readUpload(name);
  if (!file) return notFound();
  return new Response(new Uint8Array(file.bytes), {
    // A name is never used for another picture.
    headers: { 'content-type': file.mime, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' },
  });
};
