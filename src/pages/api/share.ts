/**
 * Share link for the active design (view-only page at /s/<token>, see pages/s/).
 *
 * GET  /api/share                -> { enabled, url, local }
 * POST /api/share { enabled }    -> turn on/off, same response
 *
 * `local` = the address is loopback, so it only opens on this computer (CANVAS_PUBLIC_URL is not set).
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { originOf } from '../../lib/api-v1.ts';
import { json, readJsonBody } from '../../lib/http.ts';
import { getActiveDesign, setDesignShare } from '../../lib/designs.ts';

export const prerender = false;

const bodySchema = z.object({ enabled: z.boolean() });
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

function view(request: Request, url: URL, token: string | null) {
  if (!token) return { enabled: false, url: null, local: false };
  const origin = originOf(request, url);
  return { enabled: true, url: `${origin}/s/${token}`, local: LOOPBACK.has(new URL(origin).hostname) };
}

export const GET: APIRoute = async ({ request, url }) => json(view(request, url, (await getActiveDesign()).shareToken));

export const POST: APIRoute = async ({ request, url }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid parameters.' }, 400);
  const token = await setDesignShare((await getActiveDesign()).id, parsed.data.enabled);
  if (token === undefined) return json({ error: 'Design not found.' }, 404);
  return json(view(request, url, token));
};
