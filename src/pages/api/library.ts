/**
 * The upload library: uploaded images and video clips in folders (lib/library.ts).
 *
 * GET  /api/library -> { roots, project, design, folders, items }: what the design being worked on
 *                      sees, its own files and folders and those shared in its project (`shared: true`)
 * POST /api/library -> one change, then the library again:
 *   { action: "create_folder", parent, name, shared? }   parent = reference | asset | raw;
 *                                               shared: true = a folder every design of the project sees
 *   { action: "rename_folder", id, name }
 *   { action: "delete_folder", id }             its files move up to the top folder
 *   { action: "move_item", src, folder, shared? } src = image path, or a clip's video path; for a
 *                                               top folder, shared says whose the file becomes
 *                                               (true = shared in the project, false = this design)
 *
 * Files are uploaded with POST /api/upload (images) and POST /api/videos (clips); both take
 * `?folder=<id>` to put the new file in a folder and `?shared=1` to share it with the project's designs.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { json, readJsonBody } from '../../lib/http.ts';
import {
  LibraryError,
  createFolder,
  deleteFolder,
  folderNameSchema,
  itemSrcSchema,
  listLibrary,
  moveItem,
  placeSchema,
  renameFolder,
  rootSchema,
} from '../../lib/library.ts';

export const prerender = false;

const folderId = z.string().regex(/^f[a-z0-9]{6,16}$/);
const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create_folder'), parent: rootSchema, name: folderNameSchema, shared: z.boolean().optional() }),
  z.object({ action: z.literal('rename_folder'), id: folderId, name: folderNameSchema }),
  z.object({ action: z.literal('delete_folder'), id: folderId }),
  z.object({ action: z.literal('move_item'), src: itemSrcSchema, folder: placeSchema, shared: z.boolean().optional() }),
]);

export const GET: APIRoute = async () => json(await listLibrary());

export const POST: APIRoute = async ({ request }) => {
  const parsed = actionSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid action or parameters.' }, 400);
  const body = parsed.data;
  try {
    if (body.action === 'create_folder') await createFolder(body.parent, body.name, body.shared);
    else if (body.action === 'rename_folder') await renameFolder(body.id, body.name);
    else if (body.action === 'delete_folder') await deleteFolder(body.id);
    else await moveItem(body.src, body.folder, body.shared);
  } catch (err) {
    if (err instanceof LibraryError) return json({ error: err.message }, 400);
    throw err;
  }
  return json(await listLibrary());
};
