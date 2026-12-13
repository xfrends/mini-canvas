/**
 * The upload library: uploaded images and video clips in folders (lib/library.ts).
 *
 * GET  /api/library -> { roots, folders, items }
 * POST /api/library -> one change, then the library again:
 *   { action: "create_folder", parent, name }   parent = reference | asset | raw
 *   { action: "rename_folder", id, name }
 *   { action: "delete_folder", id }             its files move up to the top folder
 *   { action: "move_item", src, folder }        src = image path, or a clip's video path
 *
 * Files are uploaded with POST /api/upload (images) and POST /api/videos (clips); both take
 * `?folder=<id>` to put the new file in a folder.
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
  z.object({ action: z.literal('create_folder'), parent: rootSchema, name: folderNameSchema }),
  z.object({ action: z.literal('rename_folder'), id: folderId, name: folderNameSchema }),
  z.object({ action: z.literal('delete_folder'), id: folderId }),
  z.object({ action: z.literal('move_item'), src: itemSrcSchema, folder: placeSchema }),
]);

export const GET: APIRoute = async () => json(await listLibrary());

export const POST: APIRoute = async ({ request }) => {
  const parsed = actionSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid action or parameters.' }, 400);
  const body = parsed.data;
  try {
    if (body.action === 'create_folder') await createFolder(body.parent, body.name);
    else if (body.action === 'rename_folder') await renameFolder(body.id, body.name);
    else if (body.action === 'delete_folder') await deleteFolder(body.id);
    else await moveItem(body.src, body.folder);
  } catch (err) {
    if (err instanceof LibraryError) return json({ error: err.message }, 400);
    throw err;
  }
  return json(await listLibrary());
};
