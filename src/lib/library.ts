/**
 * The upload library: every uploaded image, video clip and piece of music, arranged in folders.
 *
 * Three top folders always exist and cannot be renamed or removed:
 * - `reference`: material to look at and work from (examples, briefs, screenshots of a style);
 * - `asset`: pictures, clips and music to use in designs;
 * - `raw`: raw video to be edited (video only; offered for the video canvas sizes).
 * The user may make folders inside each of them (one level).
 *
 * Every file and every folder the user made belongs to one project, or is shared by all projects
 * (`SHARED`). A project sees its own files and the shared ones; the agent likewise. A file whose
 * project is gone counts as shared, so deleting a project never hides files for good.
 *
 * The files themselves stay where they were (data/uploads/, data/videos/, data/audio/); this module only
 * records which folder and which project each one is in, in data/library.json. A file that is not
 * recorded yet is shared and sits in `asset` (images, music) or `raw` (videos).
 */
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { listAudio, type AudioInfo } from './audio.ts';
import { getProjectDesigns, getProjects } from './designs.ts';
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

/** Owner of files and folders that every project sees. */
export const SHARED = 'shared';

const storeSchema = z.object({
  /** `scope` = the project the folder belongs to, or SHARED. */
  folders: z.array(z.object({ id: folderIdSchema, name: folderNameSchema, parent: rootSchema, scope: z.string().default(SHARED) })).max(MAX_FOLDERS).default([]),
  /** Folder of each file, by its src. */
  items: z.record(z.string(), placeSchema).default({}),
  /** Project of each file (or SHARED), by its src. */
  scopes: z.record(z.string(), z.string()).default({}),
  /** false = a library from before files belonged to projects; sorted out once, when first read. */
  scoped: z.boolean().default(false),
});
type Store = z.infer<typeof storeSchema>;

export interface LibraryItem {
  kind: 'image' | 'video' | 'audio';
  /** true = every project sees it; false = it belongs to the project being worked on. */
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

/** What one project sees: its own files and folders, and the shared ones. */
export interface Library {
  roots: typeof ROOTS;
  /** The project being worked on. */
  project: { id: string; name: string };
  folders: LibraryFolder[];
  items: LibraryItem[];
}

/** A problem whose message is safe to show to the user. */
export class LibraryError extends Error {}

const file = () => dataPath('library.json');

async function load(): Promise<Store> {
  const parsed = storeSchema.safeParse(await readJson(file()));
  return parsed.success ? parsed.data : { folders: [], items: {}, scopes: {}, scoped: true };
}

/** The library, sorted into projects if it was not yet. */
async function ready(): Promise<Store> {
  const store = await load();
  if (store.scoped) return store;
  return change(async (fresh) => {
    if (!fresh.scoped) await sortIntoProjects(fresh);
    return fresh;
  });
}

/**
 * Once, for a library from before files belonged to projects: a file placed on the canvases of
 * one project becomes that project's; a file used by several projects, or by none, is shared.
 * A folder goes to a project only if all its files did, and its files follow the folder.
 */
async function sortIntoProjects(store: Store): Promise<void> {
  const designs = (await readJson(dataPath('designs.json'))) as { activeId?: string; designs?: { id: string; projectId?: string }[] } | null;
  const canvases: { project: string; text: string }[] = [];
  for (const design of designs?.designs ?? []) {
    // The active design's canvas is the working file; the others are the copies kept per design.
    const from = design.id === designs?.activeId ? dataPath('canvas.json') : dataPath(`canvases/${design.id}.json`);
    const text = await readFile(from, 'utf8').catch(() => '');
    if (text && design.projectId) canvases.push({ project: design.projectId, text });
  }
  const [images, videos, music] = await Promise.all([listUploads(), listVideos(), listAudio()]);
  const srcs = [...images.map(uploadSrc), ...videos.map((v) => v.video), ...music.map((a) => a.src)];
  for (const src of srcs) {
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

/** The project being worked on, and the ids of all projects (a scope outside them counts as shared). */
async function projects(): Promise<{ active: { id: string; name: string }; known: Set<string> }> {
  const [{ project }, all] = await Promise.all([getProjectDesigns(), getProjects()]);
  return { active: { id: project.id, name: project.name }, known: new Set(all.projects.map((p) => p.id)) };
}

/** What the project being worked on sees: its folders and files and the shared ones, files newest first. */
export async function listLibrary(): Promise<Library> {
  const [store, images, videos, music, { active, known }] = await Promise.all([ready(), listUploads(), listVideos(), listAudio(), projects()]);
  // A clip's poster frame is an uploaded image too, but it is shown as the clip, not on its own.
  const posters = new Set(videos.map((v) => v.poster));
  const scopeOf = (scope: string | undefined) => (scope && known.has(scope) ? scope : SHARED);
  const seen = (scope: string) => scope === SHARED || scope === active.id;
  const folders = store.folders.map((f) => ({ ...f, scope: scopeOf(f.scope) }));
  const entry = (src: string, fallback: RootId): { folder: string; shared: boolean } | null => {
    const scope = scopeOf(store.scopes[src]);
    if (!seen(scope)) return null;
    const recorded = store.items[src];
    const root = recorded ? rootOf(store, recorded) : null;
    // A folder of another project is not a place here: the file shows in that folder's top folder.
    const folder = folders.find((f) => f.id === recorded);
    const place = !recorded || !root ? fallback : folder && folder.scope !== scope ? root : recorded;
    return { folder: place, shared: scope === SHARED };
  };
  const items: LibraryItem[] = [];
  for (const video of videos) {
    const at = entry(video.video, 'raw');
    if (at) items.push({ kind: 'video', src: video.poster, ...at, video });
  }
  for (const src of images.map(uploadSrc)) {
    const at = posters.has(src) ? null : entry(src, 'asset');
    if (at) items.push({ kind: 'image', src, ...at });
  }
  for (const audio of music) {
    const at = entry(audio.src, 'asset');
    if (at) items.push({ kind: 'audio', src: audio.src, ...at, audio });
  }
  return {
    roots: ROOTS,
    project: active,
    folders: folders.filter((f) => seen(f.scope)).map((f) => ({ id: f.id, name: f.name, parent: f.parent, shared: f.scope === SHARED })),
    items,
  };
}

/**
 * Put a file (image or music src, or a clip's `video` path) in a folder. A folder the user made
 * decides whose the file is (the folder's project, or shared); for a top folder `shared` says so
 * (true = shared, false = the project being worked on, left out = as it was).
 */
export async function moveItem(src: string, place: string, shared?: boolean): Promise<void> {
  const { active } = await projects();
  await ready();
  return change((store) => {
    const root = rootOf(store, place);
    if (!root) throw new LibraryError('That folder does not exist.');
    if (root === 'raw' && !isVideo(src)) throw new LibraryError('Raw video holds video only.');
    const folder = store.folders.find((f) => f.id === place);
    store.items[src] = place as Store['items'][string];
    store.scopes[src] = folder ? folder.scope : shared === undefined ? (store.scopes[src] ?? active.id) : shared ? SHARED : active.id;
  });
}

/**
 * The folder a new upload goes to: the one asked for if it exists and takes this kind of file,
 * otherwise where such a file sits by default. The file becomes the project's, or shared when
 * `shared` is true or the folder asked for is a shared one.
 */
export async function placeUpload(src: string, wanted: string | null, shared = false): Promise<string> {
  const fallback: RootId = isVideo(src) ? 'raw' : 'asset';
  try {
    await moveItem(src, wanted || fallback, shared);
    return wanted || fallback;
  } catch (err) {
    if (!(err instanceof LibraryError)) throw err;
    await moveItem(src, fallback, shared);
    return fallback;
  }
}

/** A new folder in a top folder: the project's, or shared by all projects. */
export async function createFolder(parent: RootId, name: string, shared = false): Promise<{ id: string; name: string; parent: RootId }> {
  const scope = shared ? SHARED : (await projects()).active.id;
  await ready();
  return change((store) => {
    if (store.folders.length >= MAX_FOLDERS) throw new LibraryError(`The library already has ${MAX_FOLDERS} folders.`);
    const clean = folderNameSchema.parse(name);
    if (store.folders.some((f) => f.parent === parent && f.scope === scope && f.name.toLowerCase() === clean.toLowerCase())) {
      throw new LibraryError(`There is already a folder called "${clean}" there.`);
    }
    const folder = { id: `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: clean, parent, scope };
    store.folders.push(folder);
    return folder;
  });
}

export function renameFolder(id: string, name: string): Promise<void> {
  return change((store) => {
    const folder = store.folders.find((f) => f.id === id);
    if (!folder) throw new LibraryError('That folder does not exist.');
    const clean = folderNameSchema.parse(name);
    if (store.folders.some((f) => f !== folder && f.parent === folder.parent && f.scope === folder.scope && f.name.toLowerCase() === clean.toLowerCase())) {
      throw new LibraryError(`There is already a folder called "${clean}" there.`);
    }
    folder.name = clean;
  });
}

/** Remove a folder the user made; what was in it moves up to its top folder. */
export function deleteFolder(id: string): Promise<void> {
  return change((store) => {
    const folder = store.folders.find((f) => f.id === id);
    if (!folder) throw new LibraryError('That folder does not exist.');
    store.folders = store.folders.filter((f) => f !== folder);
    for (const [src, place] of Object.entries(store.items)) {
      if (place === id) store.items[src] = folder.parent;
    }
  });
}
