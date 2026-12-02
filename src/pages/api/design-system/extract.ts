/**
 * POST /api/design-system/extract  { url }  ->  a suggested design system from a website
 * (name, color palette, typeface, notes). The result is only a suggestion for the form;
 * nothing is saved here.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { ExtractError, extractDesignSystem } from '../../../lib/design-extract.ts';
import { json, readJsonBody } from '../../../lib/http.ts';

export const prerender = false;

const bodySchema = z.object({ url: z.string().trim().min(3).max(300) });

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Enter a website address.' }, 400);
  try {
    return json(await extractDesignSystem(parsed.data.url));
  } catch (err) {
    if (err instanceof ExtractError) return json({ error: err.message }, 422);
    throw err;
  }
};
