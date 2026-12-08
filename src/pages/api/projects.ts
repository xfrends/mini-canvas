/**
 * Projects: groups of designs (lib/designs.ts). The start page lists them; the editor at
 * /project/<id> works on the designs of one.
 *
 * GET    /api/projects         -> { activeProjectId, projects } (most recently worked on first);
 *                                 each project has `designs` (a count), `updatedAt` and `preview`
 * POST   /api/projects         -> actions:
 *   { action: "new", name }           new, empty project -> also `id` of the new project
 *   { action: "rename", id, name }    rename
 * DELETE /api/projects?id=...  -> delete the project with all its designs
 *
 * Deleting is rejected (409) while the agent is working; the last project cannot be deleted.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { json, readJsonBody } from '../../lib/http.ts';
import { PROJECT_ID_RE, ProjectError, createProject, deleteProject, getProjects, isChatRunning, renameProject } from '../../lib/designs.ts';

export const prerender = false;

const projectId = z.string().regex(PROJECT_ID_RE);
const name = z.string().max(200);
const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('new'), name }),
  z.object({ action: z.literal('rename'), id: projectId, name }),
]);

const notFound = () => json({ error: 'Project not found.' }, 404);

export const GET: APIRoute = async () => json(await getProjects());

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid action or parameters.' }, 400);
  const body = parsed.data;
  try {
    if (body.action === 'new') return json(await createProject(body.name), 201);
    const renamed = await renameProject(body.id, body.name);
    return renamed ? json(renamed) : notFound();
  } catch (err) {
    if (err instanceof ProjectError) return json({ error: err.message }, 400);
    throw err;
  }
};

export const DELETE: APIRoute = async ({ url }) => {
  const id = url.searchParams.get('id') ?? '';
  if (!PROJECT_ID_RE.test(id)) return json({ error: 'invalid id' }, 400);
  if (isChatRunning()) return json({ error: 'The agent is still working. Wait for it to finish or press Stop first.' }, 409);
  try {
    const left = await deleteProject(id);
    return left ? json(left) : notFound();
  } catch (err) {
    if (err instanceof ProjectError) return json({ error: err.message }, 400);
    throw err;
  }
};
