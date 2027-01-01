/**
 * GET  /api/v1/designs -> { activeId, designs: [...] } (newest first)
 * POST /api/v1/designs -> create a new design (active right away); responds 201 { design, canvas }
 *
 * POST body (all optional):
 *   title            design title
 *   projectId        the project it goes into (404 if there is none); default: that of the active design
 *   preset           "thumbnail" | "ig-feed" | "ig-reels" | "youtube"
 *   designSystem     { name, colors: { background, text, primary, secondary, accent }, fontFamily?, notes? }
 *   designSystemUrl  website address; its colors and fonts are guessed from that site
 * With neither designSystem nor designSystemUrl, the default neutral design system is used.
 */
import type { APIRoute } from 'astro';
import { createDesignSchema, createFromApi, errorResponse } from '../../../../lib/api-actions.ts';
import { designView, originOf } from '../../../../lib/api-v1.ts';
import { getDesigns } from '../../../../lib/designs.ts';
import { json, readJsonBody } from '../../../../lib/http.ts';

export const prerender = false;

export const GET: APIRoute = async () => {
  const store = await getDesigns();
  return json({ activeId: store.activeId, designs: store.designs.map((s) => designView(s, store.activeId)) });
};

export const POST: APIRoute = async ({ request, url }) => {
  // The body may be completely empty (a design with all default values).
  const raw = request.headers.get('content-length') === '0' ? {} : ((await readJsonBody(request)) ?? {});
  const parsed = createDesignSchema.safeParse(raw);
  if (!parsed.success) return json({ error: 'Invalid body.', details: parsed.error.issues }, 400);
  try {
    return json(await createFromApi(parsed.data, originOf(request, url)), 201);
  } catch (err) {
    return errorResponse(err);
  }
};
