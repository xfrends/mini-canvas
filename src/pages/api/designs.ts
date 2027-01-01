/**
 * Design = canvas + conversation (see lib/designs.ts).
 *
 * The editor works in one project (the active design's), so these list that project's designs.
 *
 * GET    /api/designs          -> { activeId, designs, project, projects, canManage } (newest first)
 * POST   /api/designs          -> actions:
 *   { action: "new", designSystem, preset? }   new design (a design system is required), active right away;
 *                                     `preset` = its size, which makes it a slide design or a video
 *   { action: "switch", id }          switch designs; its canvas is loaded too
 *   { action: "rename", id, title }   rename
 *   { action: "duplicate", id }       copy the design (canvas + design system); the copy becomes active
 *   { action: "move", id, projectId } move the design to another project
 * DELETE /api/designs?id=...   -> delete the design along with its canvas
 *
 * Moving and deleting are for the project's owner (403), and rejected (409) while an agent is working on
 * the design.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { presetSchema } from '../../lib/canvas.ts';
import { currentUserId } from '../../lib/context.ts';
import { designSystemSchema } from '../../lib/design-system.ts';
import { json, readJsonBody } from '../../lib/http.ts';
import {
  DESIGN_ID_RE,
  PROJECT_ID_RE,
  busyReason,
  changeDesign,
  copyDesign,
  createDesign,
  deleteDesign,
  getProjectDesigns,
  isChatRunning,
  switchDesign,
} from '../../lib/designs.ts';

export const prerender = false;

const designId = z.string().regex(DESIGN_ID_RE);
const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('new'), designSystem: designSystemSchema, preset: presetSchema.optional() }),
  z.object({ action: z.literal('switch'), id: designId }),
  z.object({ action: z.literal('rename'), id: designId, title: z.string().max(200) }),
  z.object({ action: z.literal('duplicate'), id: designId }),
  z.object({ action: z.literal('move'), id: designId, projectId: z.string().regex(PROJECT_ID_RE) }),
]);

const busy = (id: string) => json({ error: busyReason(id) }, 409);
const notFound = () => json({ error: 'Design not found.' }, 404);

/** What the editor shows: this project's designs, and the names of all projects (to move a design). */
async function listing() {
  const store = await getProjectDesigns();
  // Moving and deleting designs is up to the project's owner.
  const canManage = store.project.ownerId === currentUserId();
  return json({ activeId: store.activeId, designs: store.designs, project: store.project, projects: store.projects, canManage });
}

export const GET: APIRoute = () => listing();

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid action or parameters.' }, 400);
  const body = parsed.data;

  if (body.action === 'rename') {
    const renamed = await changeDesign(body.id, { title: body.title });
    return renamed ? listing() : notFound();
  }
  if (body.action === 'move' && isChatRunning(body.id)) return busy(body.id);
  if (body.action === 'new') {
    await createDesign(body.designSystem, { preset: body.preset });
    return listing();
  }
  const done =
    body.action === 'duplicate'
      ? await copyDesign(body.id, { open: true })
      : body.action === 'move'
        ? await changeDesign(body.id, { projectId: body.projectId }, true)
        : await switchDesign(body.id);
  return done ? listing() : notFound();
};

export const DELETE: APIRoute = async ({ url }) => {
  const id = url.searchParams.get('id') ?? '';
  if (!DESIGN_ID_RE.test(id)) return json({ error: 'invalid id' }, 400);
  if (isChatRunning(id)) return busy(id);
  const store = await deleteDesign(id);
  return store ? listing() : notFound();
};
