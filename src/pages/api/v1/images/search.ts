/**
 * GET /api/v1/images/search?query=...&orientation=landscape|portrait|square&count=6
 *   -> { providers, photos: [{ url, width, height, description, credit, page, provider }] }
 *
 * Stock photo search (Pexels and/or Unsplash, whichever has an API key in the environment).
 * Pass a photo's `url` to POST /api/v1/images/import to put it in the uploads.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { json } from '../../../../lib/http.ts';
import { ImageError, searchStock, stockProviders } from '../../../../lib/images.ts';

export const prerender = false;

const querySchema = z.object({
  query: z.string().trim().min(1).max(200),
  orientation: z.enum(['landscape', 'portrait', 'square']).optional(),
  count: z.coerce.number().int().min(1).max(15).optional(),
});

export const GET: APIRoute = async ({ url }) => {
  const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) return json({ error: 'Invalid query. Use ?query=...&orientation=landscape|portrait|square&count=1..15.' }, 400);
  try {
    const { query, ...options } = parsed.data;
    return json({ providers: stockProviders(), photos: await searchStock(query, options) });
  } catch (err) {
    if (err instanceof ImageError) return json({ error: err.message }, err.status);
    throw err;
  }
};
