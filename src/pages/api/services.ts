/**
 * Keys for stock photos and speech to text (the Settings page; lib/service-settings.ts). Owner only.
 *
 * GET  /api/services -> { pexels, unsplash, transcribe }, each with `from` ("settings", "env" or null)
 *      and `hint` (the last characters); a key itself is never sent back
 * POST /api/services { pexelsKey?, unsplashKey?, transcribeEngine?, transcribeKey?, transcribeUrl?, transcribeModel? }
 *      -> as GET. A key left out is kept, "" forgets it.
 */
import type { APIRoute } from 'astro';
import { requireMainUser } from '../../lib/context.ts';
import { json, readJsonBody } from '../../lib/http.ts';
import { publicServices, saveServices, serviceChangeSchema } from '../../lib/service-settings.ts';

export const prerender = false;

export const GET: APIRoute = () => {
  requireMainUser();
  return json(publicServices());
};

export const POST: APIRoute = async ({ request }) => {
  requireMainUser();
  const parsed = serviceChangeSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: parsed.error.issues.find((issue) => issue.code === 'invalid_format')?.message ?? 'Invalid settings.' }, 400);
  await saveServices(parsed.data);
  return json(publicServices());
};
