/**
 * Post a design to social media through KontenRutin (lib/kontenrutin.ts).
 *
 * POST /api/social/posts { designId, captions, title?, alt?, tiktok?, madeForKids?, publishAt? } -> 202 { job }
 * GET  /api/social/posts?id=...                                                               -> { job }
 *
 * A job is { id, designId, status: "rendering" | "uploading" | "sending" | "done" | "error", progress, post?, error? }.
 * "done" = KontenRutin has it; `post` then says how far each platform is.
 *
 * Only for the button in the editor: a post is public, so it is not offered to agents or over /api/v1.
 */
import type { APIRoute } from 'astro';
import { currentUserId } from '../../../lib/context.ts';
import { canOpenDesign, getDesigns, readDesignCanvas } from '../../../lib/designs.ts';
import { json, readJsonBody } from '../../../lib/http.ts';
import { PostError, postStatus, postsAsVideo, startPost, submissionSchema } from '../../../lib/kontenrutin.ts';
import { videoToolsAvailable } from '../../../lib/videos.ts';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const parsed = submissionSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: parsed.error.issues.find((issue) => issue.code === 'custom')?.message ?? 'Invalid parameters.' }, 400);
  const { designId } = parsed.data;
  const canvas = (await canOpenDesign(designId)) ? await readDesignCanvas(designId) : null;
  const design = (await getDesigns()).designs.find((d) => d.id === designId);
  if (!canvas || !design) return json({ error: 'Design not found.' }, 404);
  if (postsAsVideo(canvas) && !(await videoToolsAvailable())) return json({ error: 'ffmpeg is not installed on this computer. Install it to post video.' }, 501);
  try {
    return json({ job: await startPost(currentUserId(), canvas, design.title, parsed.data) }, 202);
  } catch (err) {
    if (err instanceof PostError) return json({ error: err.message }, err.status);
    throw err;
  }
};

export const GET: APIRoute = async ({ url }) => {
  const job = await postStatus(currentUserId(), url.searchParams.get('id') ?? '');
  return job ? json({ job }) : json({ error: 'Mini Canvas no longer follows this post. Look in KontenRutin how it went.' }, 404);
};
