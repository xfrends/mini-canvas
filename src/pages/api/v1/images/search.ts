/**
 * GET /api/v1/images/search?query=...&orientation=landscape|portrait|square&count=6
 *   -> { providers, photos: [{ url, width, height, description, credit, page, provider }] }
 *
 * Stock photo search (Pexels and/or Unsplash, whichever has an API key in the environment).
 * Pass a photo's `url` to POST /api/v1/images/import to put it in the uploads.
 */
import type { APIRoute } from 'astro';
import { errorResponse, searchFromApi, searchImagesSchema } from '../../../../lib/api-actions.ts';
import { json } from '../../../../lib/http.ts';

export const prerender = false;

export const GET: APIRoute = async ({ url }) => {
  const parsed = searchImagesSchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) return json({ error: 'Invalid query. Use ?query=...&orientation=landscape|portrait|square&count=1..15.' }, 400);
  try {
    return json(await searchFromApi(parsed.data));
  } catch (err) {
    return errorResponse(err);
  }
};
