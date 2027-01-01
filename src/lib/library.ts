/**
 * The upload library: every uploaded image, video clip and piece of music, arranged in folders.
 *
 * Three top folders always exist and cannot be renamed or removed:
 * - `reference`: material to look at and work from (examples, briefs, screenshots of a style);
 * - `asset`: pictures, clips and music to use in designs;
 * - `raw`: raw video to be edited (video only; offered for the video canvas sizes).
 * The user may make folders inside each of them (one level).
 *
 * Every file and every folder the user made has a scope:
 * - `<project id>/<design id>`: it belongs to that one design;
 * - `<project id>`: it is shared by every design of that project;
 * - `SHARED`: seen in every project of the main user. Only files from before scopes were kept per
 *   project and design that no single project used, and files whose project is gone.
 * The design being worked on sees its own files and those shared in its project (and SHARED);
 * the agent likewise. A file whose design is gone becomes shared in its project, so deleting a
 * design or a project never hides files for good.
 *
 * The files themselves stay where they were (data/uploads/, data/videos/, data/audio/); this module only
 * records which folder each one is in and its scope, in data/library.json. A file that is not
 * recorded yet sits in `asset` (images, music) or `raw` (videos).
 */
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { listAudio, type AudioInfo } from './audio.ts';
import { MAIN_USER, currentDesignId } from './context.ts';
import { getEverything } from './designs.ts';
import { dataPath, readJson, writeJsonAtomic } from './store.ts';
import { UPLOAD_SRC_RE, listUploads, uploadSrc } from './uploads.ts';
import { listVideos, type VideoInfo } from './videos.ts';

export const ROOTS = [
  { id: 'reference', name: 'References', videoOnly: false },
  { id: 'asset', name: 'Assets', videoOnly: false },
  { id: 'raw', name: 'Raw video', videoOnly: true },
] as const;
export type RootId = (typeof ROOTS)[number]['id'];
const ROOT_IDS = ROOTS.map((r) => r.id) as [RootId, ...RootId[]];
export const rootSchema = z.enum(ROOT_IDS);

export const MAX_FOLDERS = 200;
const VIDEO_SRC = /^\/api\/videos\/[a-z0-9]+\.(mp4|webm)$/;
const AUDIO_SRC = /^\/api\/audio\/[a-z0-9]+\.m4a$/;
const folderIdSchema = z.string().regex(/^f[a-z0-9]{6,16}$/);
export const folderNameSchema = z.string().trim().min(1).max(40);
/** A place in the library: a top folder or a folder the user made. */
export const placeSchema = z.union([rootSchema, folderIdSchema]);
export const itemSrcSchema = z.string().refine((src) => UPLOAD_SRC_RE.test(src) || VIDEO_SRC.test(src) || AUDIO_SRC.test(src));

/** Scope of files and folders that every project sees (see the top of this file). */
export const SHARED = 'shared';

const storeSchema = z.object({
  /** `scope` of the folder (see the top of this file). */
  folders: z.array(z.object({ id: folderIdSchema, name: folderNameSchema, parent: rootSchema, scope: z.string().default(SHARED) })).max(MAX_FOLDERS).default([]),
  /** Folder of each file, by its src. */
  items: z.record(z.string(), placeSchema).default({}),
  /** Scope of each file, by its src. */
  scopes: z.record(z.string(), z.string()).default({}),
  /** false = a library from before files belonged to projects; sorted out once, when first read. */
  scoped: z.boolean().default(false),
  /** false = from before a file could belong to one design; sorted out once, when first read. */
  designScoped: z.boolean().default(false),
});
type Store = z.infer<typeof storeSchema>;

export interface LibraryItem {
  kind: 'image' | 'video' | 'audio';
  /** true = shared by the designs of the project; false = it belongs to the design being worked on. */
  shared: boolean;
  /** Image: the picture. Video: its poster frame. Audio: the music file. */
  src: string;
  /** Top folder or user folder it is in. */
  folder: string;
  /** Video only: the clip and what is known about it. */
  video?: VideoInfo;
  /** Audio only: its name and length. */
  audio?: AudioInfo;
}

export interface LibraryFolder {
  id: string;
  name: string;
  parent: RootId;
  shared: boolean;
}

/** What one design sees: its own files and folders, and those shared in its project. */
export interface Library {
  roots: typeof ROOTS;
  /** The project being worked on. */
  project: { id: string; name: string };
  /** The design being worked on. */
  design: { id: string; title: string };
  folders: LibraryFolder[];
  items: LibraryItem[];
}

/** A problem whose message is safe to show to the user. */
export class LibraryError extends Error {}

const file = () => dataPath('library.json');

async function load(): Promise<Store> {
  const parsed = storeSchema.safeParse(await readJson(file()));
  return parsed.success ? parsed.data : { folders: [], items: {}, scopes: {}, scoped: true, designScoped: true };
}

/** The library, sorted into scopes if it was not yet. */
async function ready(): Promise<Store> {
  const store = await load();
  if (store.scoped && store.designScoped) return store;
  return change(async (fresh) => {
    if (!fresh.scoped || !fresh.designScoped) await sortIntoProjects(fresh);
    return fresh;
  });
}

/**
 * Once, for a library from before files belonged to designs: what belonged to a project is shared
 * in that project (so every design of it still sees it). A file that was seen everywhere, or was
 * not recorded, goes to the one project whose canvases use it; one that several projects or none
 * use stays SHARED. A folder goes to a project only if all its files did, and its files follow it.
 * New uploads belong to the design they were made in.
 */
async function sortIntoProjects(store: Store): Promise<void> {
  const canvases: { project: string; text: string }[] = [];
  for (const design of (await getEverything()).designs) {
    const text = await readFile(dataPath(`canvases/${design.id}.json`), 'utf8').catch(() => '');
    if (text) canvases.push({ project: design.projectId, text });
  }
  const [images, videos, music] = await Promise.all([listUploads(), listVideos(), listAudio()]);
  const srcs = [...images.map(uploadSrc), ...videos.map((v) => v.video), ...music.map((a) => a.src)];
  for (const src of srcs) {
    const before = store.scoped ? store.scopes[src] : undefined;
    if (before && before !== SHARED) continue; // already a project's: shared in it
    const users = new Set(canvases.filter((c) => c.text.includes(`"${src}"`)).map((c) => c.project));
    store.scopes[src] = users.size === 1 ? [...users][0]! : SHARED;
  }
  for (const folder of store.folders) {
    const inside = Object.entries(store.items).filter(([, place]) => place === folder.id).map(([src]) => src);
    const owners = new Set(inside.map((src) => store.scopes[src] ?? SHARED));
    folder.scope = owners.size === 1 ? [...owners][0]! : SHARED;
    for (const src of inside) store.scopes[src] = folder.scope;
  }
  store.scoped = true;
  store.designScoped = true;
}

let queue: Promise<unknown> = Promise.resolve();
/** Changes run one after another, so two of them cannot overwrite each other. */
function change<T>(task: (store: Store) => T | Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const store = await load();
    const result = await task(store);
    await writeJsonAtomic(file(), store);
    return result;
  });
  queue = run.catch(() => undefined);
  return run;
}

/** The top folder a place belongs to; null if the place does not exist. */
export function rootOf(store: { folders: { id: string; parent: RootId }[] }, place: string): RootId | null {
  if ((ROOT_IDS as string[]).includes(place)) return place as RootId;
  return store.folders.find((f) => f.id === place)?.parent ?? null;
}

const isVideo = (src: string) => VIDEO_SRC.test(src);

interface Where {
  project: { id: string; name: string };
  design: { id: string; title: string };
  /** Scope of the design's own files, and of the files shared in its project. */
  mine: string;
  ours: string;
  /** A stored scope as it counts now: a design or project that is gone hands it on (see the top). */
  scopeOf: (scope: string | undefined) => string;
  /** True if this design sees files of that (current) scope. */
  seen: (scope: string) => boolean;
}

/** The design being worked on (or `designId`) and its project, and how stored scopes count now. */
async function where(designId = currentDesignId()): Promise<Where> {
  const all = await getEverything();
  const design = all.designs.find((d) => d.id === designId);
  const project = all.projects.find((p) => p.id === design?.projectId);
  if (!design || !project) throw new LibraryError('That design does not exist (any more).');
  const projects = new Set(all.projects.map((p) => p.id));
  const designs = new Map(all.designs.map((d) => [d.id, d.projectId]));
  const scopeOf = (scope: string | undefined): string => {
    if (!scope || scope === SHARED) return SHARED;
    const [p = '', d] = scope.split('/');
    if (d !== undefined && designs.get(d) === p) return scope;
    return projects.has(p) ? p : SHARED;
  };
  return {
    project: { id: project.id, name: project.name },
    design: { id: design.id, title: design.title },
    mine: `${project.id}/${design.id}`,
    ours: project.id,
    scopeOf,
    // Files of no project in particular are the main user's: other users' projects don't show them.
    seen: (scope) => scope === project.id || scope === `${project.id}/${design.id}` || (scope === SHARED && project.ownerId === MAIN_USER),
  };
}

/** What the design being worked on sees: its own folders and files and those shared in its project, files newest first. */
export async function listLibrary(): Promise<Library> {
  const [store, images, videos, music, at] = await Promise.all([ready(), listUploads(), listVideos(), listAudio(), where()]);
  // A clip's poster frame is an uploaded image too, but it is shown as the clip, not on its own.
  const posters = new Set(videos.map((v) => v.poster));
  const { seen } = at;
  const folders = store.folders.map((f) => ({ ...f, scope: at.scopeOf(f.scope) }));
  const entry = (src: string, fallback: RootId): { folder: string; shared: boolean } | null => {
    const scope = at.scopeOf(store.scopes[src]);
    if (!seen(scope)) return null;
    const recorded = store.items[src];
    const root = recorded ? rootOf(store, recorded) : null;
    // A folder of another scope is not a place here: the file shows in that folder's top folder.
    const folder = folders.find((f) => f.id === recorded);
    const place = !recorded || !root ? fallback : folder && folder.scope !== scope ? root : recorded;
    return { folder: place, shared: scope !== at.mine };
  };
  const items: LibraryItem[] = [];
  for (const video of videos) {
    const at2 = entry(video.video, 'raw');
    if (at2) items.push({ kind: 'video', src: video.poster, ...at2, video });
  }
  for (const src of images.map(uploadSrc)) {
    const at2 = posters.has(src) ? null : entry(src, 'asset');
    if (at2) items.push({ kind: 'image', src, ...at2 });
  }
  for (const audio of music) {
    const at2 = entry(audio.src, 'asset');
    if (at2) items.push({ kind: 'audio', src: audio.src, ...at2, audio });
  }
  return {
    roots: ROOTS,
    project: at.project,
    design: at.design,
    folders: folders.filter((f) => seen(f.scope)).map((f) => ({ id: f.id, name: f.name, parent: f.parent, shared: f.scope !== at.mine })),
    items,
  };
}

/**
 * Put a file (image or music src, or a clip's `video` path) in a folder. A folder the user made
 * decides whose the file is (the folder's scope); for a top folder `shared` says so (true =
 * shared in the project, false = the design being worked on, left out = as it was). `designId`
 * = another design than the active one.
 */
export async function moveItem(src: string, place: string, shared?: boolean, designId?: string): Promise<void> {
  const at = await where(designId);
  await ready();
  return change((store) => {
    const root = rootOf(store, place);
    if (!root) throw new LibraryError('That folder does not exist.');
    if (root === 'raw' && !isVideo(src)) throw new LibraryError('Raw video holds video only.');
    const folder = store.folders.find((f) => f.id === place);
    if (folder && !at.seen(at.scopeOf(folder.scope))) throw new LibraryError('That folder does not exist.');
    const now = store.scopes[src];
    // A file of another project is not this one's to take.
    if (now !== undefined && !at.seen(at.scopeOf(now))) throw new LibraryError('That file is not in this project.');
    store.items[src] = place as Store['items'][string];
    store.scopes[src] = folder ? at.scopeOf(folder.scope) : shared === undefined ? (store.scopes[src] ?? at.mine) : shared ? at.ours : at.mine;
  });
}

/**
 * The folder a new upload goes to: the one asked for if it exists and takes this kind of file,
 * otherwise where such a file sits by default. The file becomes the design's, or shared in the
 * project when `shared` is true or the folder asked for is a shared one. `designId` = the design
 * it is for, if not the active one.
 */
export async function placeUpload(src: string, wanted: string | null, shared = false, designId?: string): Promise<string> {
  const fallback: RootId = isVideo(src) ? 'raw' : 'asset';
  try {
    await moveItem(src, wanted || fallback, shared, designId);
    return wanted || fallback;
  } catch (err) {
    if (!(err instanceof LibraryError)) throw err;
    await moveItem(src, fallback, shared, designId);
    return fallback;
  }
}

/**
 * Share a newly uploaded file (of no design in particular) with the designs of one project: it is in
 * Assets there, and other projects do not see it. The caller checks that the user has that project.
 */
export async function shareInProject(src: string, projectId: string): Promise<void> {
  await ready();
  return change((store) => {
    store.items[src] = 'asset';
    store.scopes[src] = projectId;
  });
}

/** A new folder in a top folder: the design's, or shared in the project. */
export async function createFolder(parent: RootId, name: string, shared = false): Promise<{ id: string; name: string; parent: RootId }> {
  const at = await where();
  const scope = shared ? at.ours : at.mine;
  await ready();
  return change((store) => {
    if (store.folders.length >= MAX_FOLDERS) throw new LibraryError(`The library already has ${MAX_FOLDERS} folders.`);
    const clean = folderNameSchema.parse(name);
    if (store.folders.some((f) => f.parent === parent && at.scopeOf(f.scope) === scope && f.name.toLowerCase() === clean.toLowerCase())) {
      throw new LibraryError(`There is already a folder called "${clean}" there.`);
    }
    const folder = { id: `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: clean, parent, scope };
    store.folders.push(folder);
    return folder;
  });
}

export async function renameFolder(id: string, name: string): Promise<void> {
  const at = await where();
  return change((store) => {
    const folder = store.folders.find((f) => f.id === id && at.seen(at.scopeOf(f.scope)));
    if (!folder) throw new LibraryError('That folder does not exist.');
    const clean = folderNameSchema.parse(name);
    if (store.folders.some((f) => f !== folder && f.parent === folder.parent && f.scope === folder.scope && f.name.toLowerCase() === clean.toLowerCase())) {
      throw new LibraryError(`There is already a folder called "${clean}" there.`);
    }
    folder.name = clean;
  });
}

/** Remove a folder the user made; what was in it moves up to its top folder. */
export async function deleteFolder(id: string): Promise<void> {
  const at = await where();
  return change((store) => {
    const folder = store.folders.find((f) => f.id === id && at.seen(at.scopeOf(f.scope)));
    if (!folder) throw new LibraryError('That folder does not exist.');
    store.folders = store.folders.filter((f) => f !== folder);
    for (const [src, place] of Object.entries(store.items)) {
      if (place === id) store.items[src] = folder.parent;
    }
  });
}
