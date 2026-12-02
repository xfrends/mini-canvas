/**
 * Design = canvas + conversation (see lib/designs.ts).
 *
 * GET    /api/designs          -> { activeId, designs } (newest first)
 * POST   /api/designs          -> actions:
 *   { action: "new", designSystem }   new design (a design system is required), active right away
 *   { action: "switch", id }          switch designs; its canvas is loaded too
 *   { action: "rename", id, title }   rename
 *   { action: "duplicate", id }       copy the design (canvas + design system); the copy becomes active
 * DELETE /api/designs?id=...   -> delete the design along with its canvas
 *
 * Creating, duplicating, switching, and deleting designs is rejected (409) while the agent is still working.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { designSystemSchema } from '../../lib/design-system.ts';
import { json, readJsonBody } from '../../lib/http.ts';
import {
  DESIGN_ID_RE,
  createDesign,
  deleteDesign,
  duplicateDesign,
  getDesigns,
  isChatRunning,
  renameDesign,
  switchDesign,
} from '../../lib/designs.ts';

export const prerender = false;

const designId = z.string().regex(DESIGN_ID_RE);
const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('new'), designSystem: designSystemSchema }),
  z.object({ action: z.literal('switch'), id: designId }),
  z.object({ action: z.literal('rename'), id: designId, title: z.string().max(200) }),
  z.object({ action: z.literal('duplicate'), id: designId }),
]);

const busy = () => json({ error: 'The agent is still working. Wait for it to finish or press Stop first.' }, 409);
const notFound = () => json({ error: 'Design not found.' }, 404);

export const GET: APIRoute = async () => json(await getDesigns());

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid action or parameters.' }, 400);
  const body = parsed.data;

  if (body.action === 'rename') {
    const renamed = await renameDesign(body.id, body.title);
    return renamed ? json(renamed) : notFound();
  }
  if (isChatRunning()) return busy();
  if (body.action === 'new') return json(await createDesign(body.designSystem));
  const store = body.action === 'duplicate' ? await duplicateDesign(body.id) : await switchDesign(body.id);
  return store ? json(store) : notFound();
};

export const DELETE: APIRoute = async ({ url }) => {
  const id = url.searchParams.get('id') ?? '';
  if (!DESIGN_ID_RE.test(id)) return json({ error: 'invalid id' }, 400);
  if (isChatRunning()) return busy();
  const store = await deleteDesign(id);
  return store ? json(store) : notFound();
};
