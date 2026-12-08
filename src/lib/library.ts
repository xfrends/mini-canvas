/**
 * The upload library: every uploaded image, video clip and piece of music, arranged in folders.
 *
 * Three top folders always exist and cannot be renamed or removed:
 * - `reference`: material to look at and work from (examples, briefs, screenshots of a style);
 * - `asset`: pictures, clips and music to use in designs;
 * - `raw`: raw video to be edited (video only; offered for the video canvas sizes).
 * The user may make folders inside each of them (one level).
 *
 * The files themselves stay where they were (data/uploads/, data/videos/, data/audio/); this module only
 * records which folder each one is in, in data/library.json. A file that is not recorded yet
 * sits in `asset` (images, music) or `raw` (videos).
 */
import { z } from 'zod';
import { listAudio, type AudioInfo } from './audio.ts';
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

const storeSchema = z.object({
  folders: z.array(z.object({ id: folderIdSchema, name: folderNameSchema, parent: rootSchema })).max(MAX_FOLDERS).default([]),
  /** Folder of each file, by its src. */
  items: z.record(z.string(), placeSchema).default({}),
});
type Store = z.infer<typeof storeSchema>;

export interface LibraryItem {
  kind: 'image' | 'video' | 'audio';
  /** Image: the picture. Video: its poster frame. Audio: the music file. */
  src: string;
  /** Top folder or user folder it is in. */
  folder: string;
  /** Video only: the clip and what is known about it. */
  video?: VideoInfo;
  /** Audio only: its name and length. */
  audio?: AudioInfo;
}

export interface Library {
  roots: typeof ROOTS;
  folders: Store['folders'];
  items: LibraryItem[];
}

/** A problem whose message is safe to show to the user. */
export class LibraryError extends Error {}

const file = () => dataPath('library.json');

async function load(): Promise<Store> {
  const parsed = storeSchema.safeParse(await readJson(file()));
  return parsed.success ? parsed.data : { folders: [], items: {} };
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
function rootOf(store: Store, place: string): RootId | null {
  if ((ROOT_IDS as string[]).includes(place)) return place as RootId;
  return store.folders.find((f) => f.id === place)?.parent ?? null;
}

const isVideo = (src: string) => VIDEO_SRC.test(src);

/** Everything in the library: folders, and files newest first. */
export async function listLibrary(): Promise<Library> {
  const [store, images, videos, music] = await Promise.all([load(), listUploads(), listVideos(), listAudio()]);
  // A clip's poster frame is an uploaded image too, but it is shown as the clip, not on its own.
  const posters = new Set(videos.map((v) => v.poster));
  const place = (src: string, fallback: RootId) => {
    const recorded = store.items[src];
    return recorded && rootOf(store, recorded) ? recorded : fallback;
  };
  const items: LibraryItem[] = [
    ...videos.map((video): LibraryItem => ({ kind: 'video', src: video.poster, folder: place(video.video, 'raw'), video })),
    ...images
      .map(uploadSrc)
      .filter((src) => !posters.has(src))
      .map((src): LibraryItem => ({ kind: 'image', src, folder: place(src, 'asset') })),
    ...music.map((audio): LibraryItem => ({ kind: 'audio', src: audio.src, folder: place(audio.src, 'asset'), audio })),
  ];
  return { roots: ROOTS, folders: store.folders, items };
}

/** Put a file (image or music src, or a clip's `video` path) in a folder. */
export function moveItem(src: string, place: string): Promise<void> {
  return change((store) => {
    const root = rootOf(store, place);
    if (!root) throw new LibraryError('That folder does not exist.');
    if (root === 'raw' && !isVideo(src)) throw new LibraryError('Raw video holds video only.');
    store.items[src] = place as Store['items'][string];
  });
}

/**
 * The folder a new upload goes to: the one asked for if it exists and takes this kind of file,
 * otherwise where such a file sits by default.
 */
export async function placeUpload(src: string, wanted: string | null): Promise<string> {
  const fallback: RootId = isVideo(src) ? 'raw' : 'asset';
  if (!wanted) return fallback;
  try {
    await moveItem(src, wanted);
    return wanted;
  } catch (err) {
    if (err instanceof LibraryError) return fallback;
    throw err;
  }
}

export function createFolder(parent: RootId, name: string): Promise<{ id: string; name: string; parent: RootId }> {
  return change((store) => {
    if (store.folders.length >= MAX_FOLDERS) throw new LibraryError(`The library already has ${MAX_FOLDERS} folders.`);
    const clean = folderNameSchema.parse(name);
    if (store.folders.some((f) => f.parent === parent && f.name.toLowerCase() === clean.toLowerCase())) {
      throw new LibraryError(`There is already a folder called "${clean}" there.`);
    }
    const folder = { id: `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: clean, parent };
    store.folders.push(folder);
    return folder;
  });
}

export function renameFolder(id: string, name: string): Promise<void> {
  return change((store) => {
    const folder = store.folders.find((f) => f.id === id);
    if (!folder) throw new LibraryError('That folder does not exist.');
    const clean = folderNameSchema.parse(name);
    if (store.folders.some((f) => f !== folder && f.parent === folder.parent && f.name.toLowerCase() === clean.toLowerCase())) {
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
