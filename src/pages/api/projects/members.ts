/**
 * Who can work in a project (lib/designs.ts).
 *
 * GET    /api/projects/members?id=<project>  -> { owner, members, others, canManage }: users as { id, username };
 *                                               `others` = the users the owner can still let in ([] for a member)
 * POST   /api/projects/members { projectId, userId }       the owner lets a user in -> as GET
 * DELETE /api/projects/members?id=<project>&user=<user>    the owner takes a member out, or a member leaves -> as GET
 *
 * Only people who already use this Mini Canvas can be added; the main user lets them in (/api/users).
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { currentUserId } from '../../../lib/context.ts';
import { PROJECT_ID_RE, addMember, getMembers, removeMember } from '../../../lib/designs.ts';
import { json, readJsonBody } from '../../../lib/http.ts';
import { listUsers } from '../../../lib/users.ts';

export const prerender = false;

const notFound = () => json({ error: 'Project not found.' }, 404);

async function answer(projectId: string) {
  const access = await getMembers(projectId);
  if (!access) return notFound();
  const users = await listUsers();
  const canManage = access.ownerId === currentUserId();
  const inside = new Set([access.ownerId, ...access.members]);
  return json({
    owner: users.find((u) => u.id === access.ownerId),
    members: users.filter((u) => access.members.includes(u.id)),
    others: canManage ? users.filter((u) => !inside.has(u.id)) : [],
    canManage,
  });
}

export const GET: APIRoute = ({ url }) => answer(url.searchParams.get('id') ?? '');

const bodySchema = z.object({ projectId: z.string().regex(PROJECT_ID_RE), userId: z.string().max(40) });

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid parameters.' }, 400);
  const { projectId, userId } = parsed.data;
  if (!(await listUsers()).some((u) => u.id === userId)) return json({ error: 'That user does not exist (any more).' }, 404);
  return (await addMember(projectId, userId)) ? answer(projectId) : notFound();
};

export const DELETE: APIRoute = async ({ url }) => {
  const id = url.searchParams.get('id') ?? '';
  const user = url.searchParams.get('user') ?? '';
  if (!(await removeMember(id, user))) return notFound();
  return user === currentUserId() ? json({ left: true }) : answer(id);
};
