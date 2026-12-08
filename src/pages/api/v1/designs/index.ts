/**
 * GET  /api/v1/designs -> { activeId, designs: [...] } (newest first)
 * POST /api/v1/designs -> create a new design (active right away); responds 201 { design, canvas }
 *
 * POST body (all optional):
 *   title            design title
 *   preset           "thumbnail" | "ig-feed" | "ig-reels" | "youtube"
 *   designSystem     { name, colors: { background, text, primary, secondary, accent }, fontFamily?, notes? }
 *   designSystemUrl  website address; its colors and fonts are guessed from that site
 * With neither designSystem nor designSystemUrl, the default neutral design system is used.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { busy, canvasView, originOf, designView } from '../../../../lib/api-v1.ts';
import { presetSchema, readCanvas } from '../../../../lib/canvas.ts';
import { ExtractError, extractDesignSystem } from '../../../../lib/design-extract.ts';
import { DEFAULT_COLORS, designSystemSchema, type DesignSystem } from '../../../../lib/design-system.ts';
import { json, readJsonBody } from '../../../../lib/http.ts';
import { createDesign, getDesigns, isChatRunning } from '../../../../lib/designs.ts';

export const prerender = false;

const bodySchema = z
  .object({
    title: z.string().max(200).optional(),
    preset: presetSchema.optional(),
    designSystem: designSystemSchema.optional(),
    designSystemUrl: z.string().trim().min(1).max(500).optional(),
  })
  .default({});

const DEFAULT_DESIGN_SYSTEM: DesignSystem = {
  name: 'Default',
  source: 'api',
  colors: DEFAULT_COLORS,
  fontFamily: 'sans',
  notes: '',
};

export const GET: APIRoute = async () => {
  const store = await getDesigns();
  return json({ activeId: store.activeId, designs: store.designs.map((s) => designView(s, store.activeId)) });
};

export const POST: APIRoute = async ({ request, url }) => {
  // The body may be completely empty (a design with all default values).
  const raw = request.headers.get('content-length') === '0' ? {} : ((await readJsonBody(request)) ?? {});
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return json({ error: 'Invalid body.', details: parsed.error.issues }, 400);
  if (isChatRunning()) return busy();

  let designSystem = parsed.data.designSystem ?? DEFAULT_DESIGN_SYSTEM;
  if (!parsed.data.designSystem && parsed.data.designSystemUrl) {
    try {
      const { detectedColors: _ignored, ...extracted } = await extractDesignSystem(parsed.data.designSystemUrl);
      designSystem = extracted;
    } catch (err) {
      const message = err instanceof ExtractError ? err.message : 'Failed to read the website.';
      return json({ error: `designSystemUrl: ${message}` }, 422);
    }
  }

  const store = await createDesign(designSystem, { title: parsed.data.title, preset: parsed.data.preset });
  const design = store.designs.find((s) => s.id === store.activeId)!;
  return json(
    { design: designView(design, store.activeId), canvas: canvasView(originOf(request, url), design.id, await readCanvas()) },
    201,
  );
};
