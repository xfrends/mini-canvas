/**
 * GET  /api/v1/projects -> { projects: [{ id, name, designs, createdAt, updatedAt }] }
 *      (most recently worked on first; `designs` = how many are in it)
 * POST /api/v1/projects { name } -> { project: { id, name }, created }
 *      the project with that name (capitals and spaces around it do not count): 200 if it was
 *      there, 201 if it was made now. Safe to call again, and from several places at once.
 */
import type { APIRoute } from 'astro';
import { errorResponse, listProjects, projectByName, projectSchema } from '../../../lib/api-actions.ts';
import { json, readJsonBody } from '../../../lib/http.ts';

export const prerender = false;

export const GET: APIRoute = async () => json(await listProjects());

export const POST: APIRoute = async ({ request }) => {
  const parsed = projectSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid body.', details: parsed.error.issues }, 400);
  try {
    const answer = await projectByName(parsed.data.name);
    return json(answer, answer.created ? 201 : 200);
  } catch (err) {
    return errorResponse(err);
  }
};
