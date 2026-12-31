/**
 * Uploads menu: the library of uploaded images, video clips and music, in folders.
 *
 * Two tabs at the top: the files of the design being worked on, and "Shared" (files every design
 * of the project sees, e.g. a logo). Each has the same top folders and its own folders inside them. A file moves
 * between the two with its menu, or by dragging it onto the other tab.
 *
 * Three top folders are fixed (References, Assets, Raw video); the user makes, renames and
 * removes folders inside them. Raw video is shown only for the video canvas sizes (YouTube,
 * Reels). Every folder can be minimized and expanded. The folder marked as selected receives new uploads; uploading only stores the file.
 * Clicking a picture or a clip adds it to the active slide; clicking music makes it the video's
 * background music. A file is moved by dragging it onto a folder,
 * or with the small menu in its corner.
 */
import { onCanvasChange } from './canvas-view.ts';
import { postAction } from './canvas-view.ts';
import { openMenuAt, type MenuItem } from './context-menu.ts';
import { addImageBackground, addImageElement, getSelected, getSelectedId, onSelectionChange, replacePicture, takesPicture } from './editor.ts';
import { isMobile, showTab } from './sidebar.ts';
import { addClip, uploadClip, useMusic, useVoice, type ClipInfo } from './video.ts';

interface Root {
  id: string;
  name: string;
  videoOnly: boolean;
}
interface Folder {
  id: string;
  name: string;
  parent: string;
  shared: boolean;
}
interface Item {
  kind: 'image' | 'video' | 'audio';
  src: string;
  folder: string;
  /** true = every design of the project sees it; false = it belongs to this design. */
  shared: boolean;
  video?: ClipInfo;
  audio?: { name: string; duration: number };
}
interface Library {
  roots: Root[];
  project: { id: string; name: string };
  design: { id: string; title: string };
  folders: Folder[];
  items: Item[];
}

const TARGET_KEY = 'mini-canvas:uploadFolder';
const CLOSED_KEY = 'mini-canvas:uploadFoldersClosed';
const SCOPE_KEY = 'mini-canvas:uploadScope';
const DRAG_TYPE = 'application/x-mini-canvas-upload';

const input = document.querySelector<HTMLInputElement>('#upload-input')!;
const button = input.closest<HTMLElement>('.upload')!;
const buttonLabel = document.querySelector<HTMLElement>('#upload-label')!;
const targetLabel = document.querySelector<HTMLElement>('#upload-target')!;
const tree = document.querySelector<HTMLElement>('#upload-tree')!;
const scopeTabs = [...document.querySelectorAll<HTMLButtonElement>('.upload-scope [role=tab]')];

let library: Library | null = null;
let target = 'asset';
/** Which tab is open: the design's files, or the ones shared by the designs of the project. */
let sharedTab = false;
let closed = new Set<string>();
let videoCanvas = false;
/** The music the design uses now, to mark it in the list. */
/** The sounds on the video now: a new one may be a file the list does not have yet. */
let musicInUse = '';
let voiceInUse = '';
/** One player for listening to music in the list. */
const player = new Audio();
player.addEventListener('ended', () => render());

try {
  target = localStorage.getItem(TARGET_KEY) || 'asset';
  sharedTab = localStorage.getItem(SCOPE_KEY) === 'shared';
  closed = new Set(JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]') as string[]);
} catch {
  /* localStorage unavailable -> nothing is remembered */
}

function remember(): void {
  try {
    localStorage.setItem(TARGET_KEY, target);
    localStorage.setItem(SCOPE_KEY, sharedTab ? 'shared' : 'project');
    localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed]));
  } catch {
    /* not remembered */
  }
}

const ICONS = {
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.6l2.2 2.3h7.2a2 2 0 0 1 2 2v7.7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"></path>',
  add: '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.6l2.2 2.3h7.2a2 2 0 0 1 2 2v7.7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"></path><path d="M12 11v5M9.5 13.5h5"></path>',
  rename: '<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"></path>',
  remove: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"></path>',
  caret: '<path d="M9 6l6 6-6 6"></path>',
  music: '<path d="M9 18V5l11-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="17" cy="16" r="3"></circle>',
  play: '<path d="M8 5l11 7-11 7z"></path>',
  pause: '<path d="M8 5v14M16 5v14"></path>',
  move: '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.6l2.2 2.3h7.2a2 2 0 0 1 2 2v7.7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"></path><path d="M9 13.5h6M12.5 11l2.5 2.5-2.5 2.5"></path>',
};
const icon = (name: keyof typeof ICONS, size = 16) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;

function clock(seconds: number): string {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** What identifies a file in the library: an image by its src, a clip by its video path. */
const keyOf = (item: Item) => item.video?.video ?? item.src;

const rootIdOf = (place: string) => library?.folders.find((f) => f.id === place)?.parent ?? place;
const rootShown = (root: Root) => !root.videoOnly || videoCanvas;
/** In the tab that is open. */
const inTab = (thing: { shared: boolean }) => thing.shared === sharedTab;
const isRoot = (place: string) => library?.roots.some((r) => r.id === place) ?? false;
/** How a place is remembered as minimized: a top folder exists in both tabs, so per tab. */
const closedKey = (place: string) => (isRoot(place) && sharedTab ? `shared:${place}` : place);
/** Menu values that move a file to the other tab instead of to a folder. */
const TO_SHARED = '@shared';
const TO_PROJECT = '@project';

/** Folders a file may be put in: every shown folder of its tab that takes its kind, then the other tab. */
function placesFor(item: Item): { id: string; label: string }[] {
  if (!library) return [];
  const places: { id: string; label: string }[] = [];
  for (const root of library.roots) {
    if (!rootShown(root) || (root.videoOnly && item.kind !== 'video')) continue;
    places.push({ id: root.id, label: root.name });
    for (const folder of library.folders) {
      if (folder.parent === root.id && folder.shared === item.shared) places.push({ id: folder.id, label: `${root.name} / ${folder.name}` });
    }
  }
  places.push(item.shared ? { id: TO_PROJECT, label: '→ This design only' } : { id: TO_SHARED, label: '→ Shared (all designs in this project)' });
  return places;
}

/** Move a file to a folder; a top folder keeps the file in the tab it is dropped in. */
function moveTo(src: string, place: string, shared = sharedTab): void {
  void change({ action: 'move_item', src, folder: place, ...(isRoot(place) ? { shared } : {}) });
}

function placeName(place: string): string {
  if (!library) return '';
  const folder = library.folders.find((f) => f.id === place);
  const root = library.roots.find((r) => r.id === (folder?.parent ?? place));
  const path = folder ? `${root?.name} / ${folder.name}` : (root?.name ?? '');
  return sharedTab ? `Shared / ${path}` : path;
}

async function change(body: Record<string, unknown>): Promise<boolean> {
  try {
    const res = await fetch('/api/library', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 401) {
      location.assign('/login');
      return false;
    }
    const reply = (await res.json().catch(() => ({}))) as Library & { error?: string };
    if (!res.ok) {
      window.alert(reply.error ?? 'That could not be done.');
      return false;
    }
    library = reply;
    render();
    return true;
  } catch {
    window.alert('Could not reach the server.');
    return false;
  }
}

/** Read the library again (a file was added outside this menu, e.g. a generated voice-over). */
export const reloadUploads = () => load();

async function load(): Promise<void> {
  try {
    const res = await fetch('/api/library', { cache: 'no-store' });
    if (!res.ok) return;
    library = (await res.json()) as Library;
    render();
  } catch {
    /* keep what is shown */
  }
}

/** The image's natural size, to keep its ratio when it is added to the canvas. */
function naturalSize(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('The image could not be read.'));
    img.src = src;
  });
}

async function addToCanvas(item: Item): Promise<void> {
  if (item.video) return addClip(item.video);
  const { width, height } = await naturalSize(item.src);
  await addImageElement(item.src, width, height);
}

// ---------- Replacing a picture on the canvas ----------

/** The element whose picture the next click on a picture replaces. */
let replacing: string | null = null;
const replaceNote = document.querySelector<HTMLElement>('#upload-replace')!;

function setReplacing(id: string | null): void {
  replacing = id;
  replaceNote.hidden = !id;
  tree.classList.toggle('replacing', Boolean(id));
}

async function replaceWith(src: string): Promise<void> {
  const id = replacing;
  setReplacing(null);
  if (id) await replacePicture(id, src);
  if (isMobile()) showTab(null); // the menu lies over the canvas there
}

function initReplacing(): void {
  document.addEventListener('mini-canvas:replace-picture', () => {
    const el = getSelected();
    if (!takesPicture(el)) return;
    showTab('uploads');
    void load();
    setReplacing(el.id);
    replaceNote.scrollIntoView({ block: 'nearest' });
  });
  onSelectionChange(() => {
    if (replacing && getSelectedId() !== replacing) setReplacing(null);
  });
  document.querySelector('#upload-replace-cancel')!.addEventListener('click', () => setReplacing(null));
}

const failed = (err: unknown) => window.alert(String((err as Error)?.message ?? err));

/** What can be done with a picture or a clip: shown when its thumbnail is clicked. */
function fileMenu(item: Item, at: HTMLElement): void {
  const video = document.body.dataset.mode === 'video';
  const slide = video ? 'scene' : 'slide';
  const run = (task: () => Promise<unknown>) => () => void task().catch(failed);
  /** A new slide (scene) at the end, which becomes the open one, then `task` on it. */
  const picked = getSelected();
  const onNewSlide = (task: () => Promise<unknown>) => run(async () => {
    if (await postAction({ action: 'add_slide' })) await task();
  });
  const use: MenuItem[] = item.video
    ? [
        { label: `Add to this ${slide}`, run: run(() => addClip(item.video!)) },
        { label: 'Add to fill the frame', run: run(() => addClip(item.video!, true)) },
        { label: `Add as a new ${slide}`, run: onNewSlide(() => addClip(item.video!, true)) },
      ]
    : [
        { label: `Add to this ${slide}`, run: run(() => addToCanvas(item)) },
        { label: 'Use as the background', run: run(() => addImageBackground(item.src)) },
        { label: `Add on a new ${slide}`, run: onNewSlide(() => addToCanvas(item)) },
        ...(takesPicture(picked) ? [{ label: picked.type === 'image' ? 'Replace the selected picture' : 'Put it in the selected rectangle', run: run(() => replacePicture(picked.id, item.src)) }] : []),
      ];
  const look: MenuItem[] = [{ label: item.video ? 'Play in a new tab' : 'Open in a new tab', run: () => void window.open(item.video?.video ?? item.src, '_blank', 'noopener') }];
  const move: MenuItem[] = [
    item.shared
      ? { label: 'Move to this design only', run: () => moveTo(keyOf(item), rootIdOf(item.folder), false) }
      : { label: 'Share with all designs in this project', run: () => moveTo(keyOf(item), rootIdOf(item.folder), true) },
  ];
  const box = at.getBoundingClientRect();
  openMenuAt(box.left, box.bottom + 4, [use, look, move]);
}

function thumbnail(item: Item): HTMLElement {
  const cell = document.createElement('div');
  cell.className = 'upload-cell';

  const thumb = document.createElement('button');
  thumb.type = 'button';
  thumb.className = item.video ? 'upload-thumb video-thumb' : 'upload-thumb';
  thumb.title = item.video?.name ? `${item.video.name}: click for what to do with it` : 'Click for what to do with it';
  thumb.setAttribute('aria-haspopup', 'menu');
  const img = document.createElement('img');
  img.src = item.src;
  img.alt = item.video ? item.video.name || 'Uploaded video clip' : 'Uploaded image';
  img.loading = 'lazy';
  thumb.append(img);
  if (item.video) {
    const length = document.createElement('span');
    length.textContent = clock(item.video.duration);
    thumb.append(length);
  }
  thumb.addEventListener('click', (event) => {
    event.stopPropagation(); // the click that opens the menu must not close it again
    if (replacing && item.kind === 'image') return void replaceWith(item.src).catch(failed);
    fileMenu(item, thumb);
  });
  dragSource(thumb, item);
  cell.append(thumb, moveMenu(item));
  return cell;
}

/** The <select> behind a small button that moves a file to another folder. */
function moveMenu(item: Item): HTMLElement {
  const move = document.createElement('label');
  move.className = 'upload-move';
  move.title = 'Move to another folder';
  move.innerHTML = icon('move', 14);
  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Move to folder');
  for (const place of placesFor(item)) select.append(new Option(place.label, place.id, false, place.id === item.folder));
  select.addEventListener('change', () => {
    // To the other tab: same top folder there (its folders belong to one tab only).
    if (select.value === TO_SHARED || select.value === TO_PROJECT) moveTo(keyOf(item), rootIdOf(item.folder), select.value === TO_SHARED);
    else moveTo(keyOf(item), select.value, item.shared);
  });
  move.append(select);
  return move;
}

function dragSource(node: HTMLElement, item: Item): void {
  node.draggable = true;
  node.addEventListener('dragstart', (event) => {
    event.dataTransfer?.setData(DRAG_TYPE, JSON.stringify({ src: keyOf(item), kind: item.kind, root: rootIdOf(item.folder) }));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    tree.classList.add('dragging');
    tree.dataset.dragKind = item.kind;
  });
  node.addEventListener('dragend', () => {
    tree.classList.remove('dragging');
    for (const over of tree.querySelectorAll('.drop-over')) over.classList.remove('drop-over');
  });
}

/**
 * A sound file: listen to it, then put it on the video as its music or its voice-over. The list
 * is of files that can be used, not of what is on the video: the sound in use is seen and changed
 * (volume, start, taken off) from its row in the timeline.
 */
function musicRow(item: Item, only?: 'music' | 'voice'): HTMLElement {
  const row = document.createElement('div');
  row.className = 'music-item';
  const playing = !player.paused && player.src.endsWith(item.src);

  const listen = toolButton(playing ? 'pause' : 'play', playing ? 'Stop' : 'Listen', () => {
    if (playing) player.pause();
    else {
      player.src = item.src;
      void player.play().catch(() => undefined);
    }
    render();
  });

  const name = item.audio?.name || 'Sound';
  const duration = item.audio?.duration ?? 0;
  const title = document.createElement('div');
  title.className = 'music-use';
  title.title = name;
  const label = document.createElement('span');
  label.textContent = name;
  const meta = document.createElement('small');
  meta.textContent = duration ? clock(duration) : '';
  title.append(label, meta);
  if (!only) dragSource(title, item);

  // One button per sound track of the video: it adds the file there as a clip.
  const track = (text: string, which: 'music' | 'voice') => {
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'sound-pick';
    pick.textContent = text;
    const what = which === 'music' ? "the video's music" : "the video's voice-over";
    pick.title = `Add to ${what}, at the playhead. Its settings are in the timeline.`;
    pick.addEventListener('click', () => {
      if (which === 'music') void useMusic(item.src, name, duration);
      else void useVoice(item.src, name, duration);
    });
    return pick;
  };

  if (only) {
    title.classList.add('plain');
    row.append(listen, title, track('Use', only));
  } else row.append(listen, title, track('Music', 'music'), track('Voice', 'voice'), moveMenu(item));
  return row;
}

/** The files of one folder: pictures and clips as thumbnails, music as a list under them. */
function filesOf(place: string): HTMLElement[] {
  const items = (library?.items ?? []).filter((item) => item.folder === place && inTab(item));
  const nodes: HTMLElement[] = [];
  const visual = items.filter((item) => item.kind !== 'audio');
  if (visual.length > 0) {
    const box = document.createElement('div');
    box.className = 'uploads';
    box.append(...visual.map(thumbnail));
    nodes.push(box);
  }
  const music = items.filter((item) => item.kind === 'audio');
  if (music.length > 0) {
    const list = document.createElement('div');
    list.className = 'music-list';
    list.append(...music.map((item) => musicRow(item)));
    nodes.push(list);
  }
  return nodes;
}

/** Make a folder header (or section) accept files dragged from the library. */
function acceptDrops(node: HTMLElement, place: string): void {
  const allowed = () => !(rootIdOf(place) === 'raw' && tree.dataset.dragKind !== 'video');
  node.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes(DRAG_TYPE) || !allowed()) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    node.classList.add('drop-over');
  });
  node.addEventListener('dragleave', (event) => {
    if (!node.contains(event.relatedTarget as Node | null)) node.classList.remove('drop-over');
  });
  node.addEventListener('drop', (event) => {
    const data = event.dataTransfer?.getData(DRAG_TYPE);
    node.classList.remove('drop-over');
    if (!data) return;
    event.preventDefault();
    event.stopPropagation();
    const { src } = JSON.parse(data) as { src: string };
    moveTo(src, place);
  });
}

function toolButton(name: keyof typeof ICONS, label: string, onClick: () => void): HTMLButtonElement {
  const tool = document.createElement('button');
  tool.type = 'button';
  tool.className = 'folder-tool';
  tool.title = label;
  tool.setAttribute('aria-label', label);
  tool.innerHTML = icon(name);
  tool.addEventListener('click', (event) => {
    event.stopPropagation();
    onClick();
  });
  return tool;
}

/** The clickable name of a folder: choosing it makes it the place new uploads go. */
function nameButton(place: string, name: string, count: number): HTMLButtonElement {
  const pick = document.createElement('button');
  pick.type = 'button';
  pick.className = 'folder-name';
  pick.title = 'Upload into this folder';
  pick.setAttribute('aria-pressed', String(place === target));
  pick.innerHTML = icon('folder');
  const text = document.createElement('span');
  text.textContent = name;
  const total = document.createElement('small');
  total.textContent = String(count);
  pick.append(text, total);
  pick.addEventListener('click', () => {
    target = place;
    closed.delete(closedKey(place));
    closed.delete(closedKey(rootIdOf(place)));
    remember();
    render();
  });
  return pick;
}

function folderSection(folder: Folder): HTMLElement {
  const section = document.createElement('div');
  section.className = 'folder';
  const isClosed = closed.has(folder.id);
  const count = library!.items.filter((item) => item.folder === folder.id).length;

  const head = document.createElement('div');
  head.className = 'folder-head';
  const caret = toolButton('caret', isClosed ? 'Show the files' : 'Hide the files', () => {
    if (isClosed) closed.delete(folder.id);
    else closed.add(folder.id);
    remember();
    render();
  });
  caret.classList.add('folder-caret');
  caret.setAttribute('aria-expanded', String(!isClosed));
  head.append(
    caret,
    nameButton(folder.id, folder.name, count),
    toolButton('rename', 'Rename folder', () => {
      const name = window.prompt('Folder name', folder.name)?.trim();
      if (name && name !== folder.name) void change({ action: 'rename_folder', id: folder.id, name });
    }),
    toolButton('remove', 'Delete folder', () => {
      const note = count > 0 ? ` Its ${count} file${count === 1 ? '' : 's'} will move to ${placeName(folder.parent)}.` : '';
      if (window.confirm(`Delete the folder "${folder.name}"?${note}`)) void change({ action: 'delete_folder', id: folder.id });
    }),
  );
  section.append(head);
  if (!isClosed) {
    if (count > 0) section.append(...filesOf(folder.id));
    else section.append(emptyNote('Empty. Drag files here, or select it and upload.'));
  }
  acceptDrops(section, folder.id);
  return section;
}

function emptyNote(text: string): HTMLElement {
  const note = document.createElement('p');
  note.className = 'muted folder-empty';
  note.textContent = text;
  return note;
}

function rootSection(root: Root): HTMLElement {
  const section = document.createElement('section');
  section.className = 'folder-root';
  const folders = library!.folders.filter((f) => f.parent === root.id && inTab(f));
  const inside = new Set([root.id, ...folders.map((f) => f.id)]);
  const count = library!.items.filter((item) => inside.has(item.folder) && inTab(item)).length;
  const own = library!.items.filter((item) => item.folder === root.id && inTab(item)).length;

  const rootKey = closedKey(root.id);
  const isClosed = closed.has(rootKey);
  const head = document.createElement('div');
  head.className = 'folder-head root';
  const caret = toolButton('caret', isClosed ? `Expand ${root.name}` : `Minimize ${root.name}`, () => {
    if (isClosed) closed.delete(rootKey);
    else closed.add(rootKey);
    remember();
    render();
  });
  caret.classList.add('folder-caret');
  caret.setAttribute('aria-expanded', String(!isClosed));
  head.append(
    caret,
    nameButton(root.id, root.name, count),
    toolButton('add', `New folder in ${root.name}`, () => {
      const name = window.prompt(`New folder in ${root.name}`)?.trim();
      if (!name) return;
      closed.delete(rootKey);
      remember();
      void change({ action: 'create_folder', parent: root.id, name, shared: sharedTab });
    }),
  );
  section.append(head);
  acceptDrops(section, root.id);
  if (isClosed) return section;
  if (own > 0) section.append(...filesOf(root.id));
  else if (folders.length === 0) section.append(emptyNote((sharedTab ? SHARED_HINT[root.id] : ROOT_HINT[root.id]) ?? 'Empty.'));
  section.append(...folders.map(folderSection));
  return section;
}

const ROOT_HINT: Record<string, string> = {
  reference: 'Examples and briefs for the agent to work from. Files attached in the chat land here.',
  asset: 'Pictures, clips and music to use in designs.',
  raw: 'Raw video to be edited into a reel or a short.',
};

/** Files of every design in the project: the same top folders, with a hint of what belongs there. */
const SHARED_HINT: Record<string, string> = {
  reference: 'Examples to follow in every design of this project, e.g. your brand guide.',
  asset: 'Files every design of this project uses, e.g. your logo. Upload here, or move a file here with its menu.',
  raw: 'Raw video every design of this project may use.',
};

function renderScopeTabs(): void {
  if (!library) return;
  for (const tab of scopeTabs) {
    const shared = tab.dataset.scope === 'shared';
    tab.setAttribute('aria-selected', String(shared === sharedTab));
    tab.tabIndex = shared === sharedTab ? 0 : -1;
    const count = library.items.filter((item) => item.shared === shared).length;
    tab.querySelector('small')!.textContent = String(count);
    if (shared) tab.title = `Files every design of the project "${library.project.name}" sees`;
  }
}

function render(): void {
  if (!library) return;
  renderScopeTabs();
  // The selected folder may be gone (deleted), in the other tab, or hidden (Raw video on a non-video canvas).
  const root = library.roots.find((r) => r.id === rootIdOf(target));
  const exists = isRoot(target) || library.folders.some((f) => f.id === target && inTab(f));
  if (!exists || !root || !rootShown(root)) target = 'asset';
  targetLabel.textContent = placeName(target);
  tree.replaceChildren(...library.roots.filter(rootShown).map(rootSection));
  renderSoundPick();
}

// ---------- Sound tab: the voice-over and the music from a file of the Uploads ----------

type Track = 'voice' | 'music';
const TRACKS: Track[] = ['voice', 'music'];
/** Every sound file of the Uploads, newest first, to choose the voice-over or the music from. */
function renderSoundPick(): void {
  const sounds = (library?.items ?? []).filter((item) => item.kind === 'audio');
  for (const track of TRACKS) {
    document.querySelector<HTMLElement>(`#${track}-pick-none`)!.hidden = sounds.length > 0;
    document.querySelector<HTMLElement>(`#${track}-pick-list`)!.replaceChildren(...sounds.map((item) => musicRow(item, track)));
  }
}

function initSoundPick(): void {
  // Each section folds to its header, remembered like Properties and Layers.
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-sound-fold]')) {
    const section = button.closest<HTMLElement>('.sound-section')!;
    const key = `mini-canvas:folded:sound-${button.dataset.soundFold}`;
    const what = section.getAttribute('aria-label') ?? '';
    const setFolded = (folded: boolean) => {
      section.classList.toggle('folded', folded);
      button.setAttribute('aria-expanded', String(!folded));
      button.title = `${folded ? 'Show' : 'Minimize'} ${what}`;
      button.setAttribute('aria-label', button.title);
    };
    try {
      setFolded(localStorage.getItem(key) === '1');
    } catch {
      /* starts open */
    }
    button.addEventListener('click', () => {
      const folded = !section.classList.contains('folded');
      setFolded(folded);
      try {
        localStorage.setItem(key, folded ? '1' : '0');
      } catch {
        /* not remembered */
      }
    });
  }
  document.querySelector('.rail-btn[data-tab="sound"]')?.addEventListener('click', () => void load());
  for (const track of TRACKS) {
    // A file uploaded here goes into Assets and is used on this track right away.
    const upload = document.querySelector<HTMLInputElement>(`#${track}-upload`)!;
    const label = document.querySelector<HTMLElement>(`#${track}-upload-label`)!;
    const error = document.querySelector<HTMLElement>(`#${track}-pick-error`)!;
    upload.addEventListener('change', async () => {
      const file = upload.files?.[0];
      if (!file) return;
      const idle = label.textContent;
      const box = upload.closest<HTMLElement>('.upload')!;
      box.classList.add('busy');
      label.textContent = 'Uploading…';
      error.hidden = true;
      try {
        const res = await fetch(`/api/audio?folder=asset&name=${encodeURIComponent(file.name.slice(0, 120))}`, {
          method: 'POST',
          headers: { 'content-type': file.type || 'application/octet-stream' },
          body: file,
        });
        const body = (await res.json().catch(() => ({}))) as { src?: string; name?: string; duration?: number; error?: string };
        if (!res.ok || !body.src) throw new Error(body.error ?? `Failed to upload ${file.name}.`);
        if (track === 'music') await useMusic(body.src, body.name || file.name, body.duration ?? 0);
        else await useVoice(body.src, body.name || file.name, body.duration ?? 0);
      } catch (err) {
        error.textContent = err instanceof Error ? err.message : String(err);
        error.hidden = false;
      }
      box.classList.remove('busy');
      label.textContent = idle;
      upload.value = '';
      await load();
    });
  }
}

/** Upload a file into the chosen folder; returns the src of a picture. */
async function uploadFile(file: File): Promise<string | undefined> {
  const isVideoFile = file.type.startsWith('video/') || /\.(mkv|mov|mp4|webm|avi|m4v)$/i.test(file.name);
  const isAudioFile = !isVideoFile && (file.type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|oga|flac|aac|opus)$/i.test(file.name));
  const query = `?folder=${encodeURIComponent(target)}${sharedTab ? '&shared=1' : ''}`;
  if (isAudioFile) {
    const res = await fetch(`/api/audio${query}&name=${encodeURIComponent(file.name.slice(0, 120))}`, {
      method: 'POST',
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
    });
    const body = (await res.json().catch(() => ({}))) as { src?: string; error?: string };
    if (!res.ok || !body.src) throw new Error(body.error ?? `Failed to upload ${file.name}.`);
    return;
  }
  if (isVideoFile) {
    await uploadClip(file, query, (percent) => {
      // After the last byte the server still checks (and maybe converts) the clip.
      buttonLabel.textContent = percent < 100 ? `Uploading… ${percent}%` : 'Preparing the clip…';
    });
    return;
  }
  const res = await fetch(`/api/upload${query}`, {
    method: 'POST',
    headers: { 'content-type': file.type || 'application/octet-stream' },
    body: file,
  });
  const body = (await res.json().catch(() => ({}))) as { src?: string; error?: string };
  if (!res.ok || !body.src) throw new Error(body.error ?? `Failed to upload ${file.name}.`);
  return body.src;
}

export function initUploads(): void {
  const idle = buttonLabel.textContent;
  onCanvasChange((state) => {
    const now = state.preset === 'youtube' || state.preset === 'ig-reels';
    const music = state.music.map((clip) => clip.src).join('|');
    const voice = state.voice.map((clip) => clip.src).join('|');
    if (now === videoCanvas && music === musicInUse && voice === voiceInUse) return;
    videoCanvas = now;
    musicInUse = music;
    voiceInUse = voice;
    render();
    // A sound just made (voice-over from a script, generated music) is a new file of the Uploads.
    const known = new Set((library?.items ?? []).map((item) => item.src));
    if ([...state.music, ...state.voice].some((clip) => !known.has(clip.src))) void load();
  });
  initSoundPick();
  initReplacing();
  void load();
  // The agent and the chat add files too: refresh whenever the menu is opened.
  document.querySelector('.rail-btn[data-tab="uploads"]')?.addEventListener('click', () => void load());
  // Another design opened: its own files.
  document.addEventListener('mini-canvas:design-changed', () => void load());

  for (const tab of scopeTabs) {
    const shared = tab.dataset.scope === 'shared';
    const open = () => {
      sharedTab = shared;
      remember();
      render();
    };
    tab.addEventListener('click', open);
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const other = scopeTabs.find((t) => t !== tab);
      other?.click();
      other?.focus();
    });
    // A file dragged onto the other tab moves there, into the same top folder.
    tab.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types.includes(DRAG_TYPE) || shared === sharedTab) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      tab.classList.add('drop-over');
    });
    tab.addEventListener('dragleave', () => tab.classList.remove('drop-over'));
    tab.addEventListener('drop', (event) => {
      const data = event.dataTransfer?.getData(DRAG_TYPE);
      tab.classList.remove('drop-over');
      if (!data || shared === sharedTab) return;
      event.preventDefault();
      const { src, root } = JSON.parse(data) as { src: string; root: string };
      moveTo(src, root, shared);
    });
  }

  input.addEventListener('change', async () => {
    const files = [...(input.files ?? [])];
    if (files.length === 0) return;
    button.classList.add('busy');
    const failed: string[] = [];
    for (const [index, file] of files.entries()) {
      buttonLabel.textContent = files.length > 1 ? `Uploading ${index + 1} of ${files.length}…` : 'Uploading…';
      try {
        const src = await uploadFile(file);
        if (src && replacing) await replaceWith(src);
      } catch (err) {
        failed.push(err instanceof Error ? err.message : String(err));
      }
    }
    button.classList.remove('busy');
    buttonLabel.textContent = idle;
    input.value = ''; // so the same file can be picked again
    closed.delete(closedKey(target));
    closed.delete(closedKey(rootIdOf(target)));
    remember();
    await load();
    if (failed.length > 0) window.alert(failed.join('\n'));
  });
}
