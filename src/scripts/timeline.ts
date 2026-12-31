/**
 * Timeline: the bottom panel of a video design, in place of the slide strip of a slide design.
 *
 * - Scenes: every slide as a block as wide as its time on screen. Click to open the scene, drag
 *   its right edge to change how long it lasts.
 * - Tracks: one row per element of the open scene (top layer first), with a bar for the time it
 *   is on screen. Drag the bar to move it, its ends to set when the element appears and leaves,
 *   and the small handle inside to set how long its entrance takes. The menu beside the name
 *   chooses the entrance itself. Subtitles are shown as a row of their own (not editable here).
 * - Keyframes: an element's motion keyframes are marks on its row, the scene's camera has a row
 *   of its own. Click a mark to edit that keyframe (in the Properties panel for an element, in
 *   the Scene tab for the camera); double-click a row to add a keyframe at that moment.
 * - The names of the Camera, Subtitles and sound rows open the tab where they are set up.
 * - Click the ruler to preview the video from that moment.
 * - View: "Scene" spreads the open scene over the width of the rows; "Full" shows every scene
 *   over the whole video: the camera, the elements by layer (row 1 = the top layer of each scene)
 *   and the subtitles, each scene in its own stretch, and the sound. Only the open scene is edited:
 *   a click on another one opens it first.
 *
 * All of it edits the same fields as the Scene tab and the Properties panel (`duration` of a slide; `animIn`,
 * `animStart`, `animDuration`, `animEnd` of an element), so both stay in step.
 */
import { openElementMenu, openMenuAt } from './context-menu.ts';
import { musicSpan } from './audio-mix.ts';
import { timeWindow, type AnimIn } from './animation.ts';
import { scenePhrases, type Word } from './captions.ts';
import { COPY_ICON, getRenderedCanvas, holdUpdates, isVideoDesign, onCanvasChange, postAction, type CanvasElement, type CanvasState, type Slide } from './canvas-view.ts';
import { getSelectedId, getSelectedIds, onSelectionChange, selectElement } from './editor.ts';
import { layerName } from './layers.ts';
import { closePreview, deleteSoundClip, fetchSpeech, inspectSound, isPlaying, openPreview, scrubTo, selectedSoundClip, splitSoundClip, updateSoundClip, type Track } from './video.ts';

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

const strip = $('#slides');
const panel = $('#timeline');
const bottom = $('#bottom-panel');
const scenesRow = $('#tl-scenes');
const tracks = $('#tl-tracks');
const info = $('#tl-info');
const playButton = $<HTMLButtonElement>('#tl-play');
const splitButton = $<HTMLButtonElement>('#tl-split');
const timeLabel = $('#tl-time');

/** Times snap to this many seconds while dragging. */
const SNAP = 0.05;
const MIN_SCENE = 0.5;
const MAX_SCENE = 600;

const ENTRANCES: [AnimIn, string][] = [
  ['none', 'No entrance'],
  ['appear', 'Appear'],
  ['fade', 'Fade in'],
  ['rise', 'Rise up'],
  ['drop', 'Drop down'],
  ['slide-left', 'From the right'],
  ['slide-right', 'From the left'],
  ['pop', 'Pop'],
  ['pixels', 'Out of pixels'],
  ['words', 'Word by word'],
  ['letters', 'Letter by letter'],
];

const VIEW_KEY = 'mini-canvas:timelineView';
/** How the rows are laid out: over the open scene only, or over the whole video. */
let view: 'scene' | 'full' = localStorage.getItem(VIEW_KEY) === 'full' ? 'full' : 'scene';
const full = () => view === 'full';
const viewButtons = [...document.querySelectorAll<HTMLButtonElement>('#tl-view [data-view]')];

/** The scene (index from 0) that second `t` of the video falls in, and the second it starts at. */
function sceneAtTime(state: CanvasState, t: number): { index: number; start: number } {
  let start = 0;
  for (let i = 0; i < state.slides.length; i++) {
    const length = state.slides[i]!.duration;
    if (t < start + length || i === state.slides.length - 1) return { index: i, start };
    start += length;
  }
  return { index: 0, start: 0 };
}

/** Second of the video where the active scene starts, and the whole length. */
function sceneSpan(state: CanvasState): { start: number; total: number } {
  const total = state.slides.reduce((sum, slide) => sum + slide.duration, 0);
  const start = state.slides.slice(0, state.activeSlide - 1).reduce((sum, s) => sum + s.duration, 0);
  return { start, total };
}

/** Open the scene that second `t` of the video falls in, with the playhead at that moment. */
function openSceneAt(t: number): void {
  const state = getRenderedCanvas()?.state;
  if (!state) return;
  const at = sceneAtTime(state, t);
  const local = Math.round((t - at.start) * 20) / 20;
  if (at.index + 1 === state.activeSlide) {
    playhead = local;
    placePlayhead();
    return;
  }
  void postAction({ action: 'select_slide', slide: at.index + 1 }).then(() => {
    playheadScene = activeSlide()?.id ?? '';
    playhead = local;
    placePlayhead();
  });
}

/** Second of the video where each scene starts. */
function sceneStarts(state: CanvasState): number[] {
  let at = 0;
  return state.slides.map((slide) => {
    const start = at;
    at += slide.duration;
    return start;
  });
}

/**
 * Full view: one lane as wide as the whole video, holding a lane per scene (each drawn for its
 * scene, so everything inside works as in the scene view) in that scene's stretch. A scene that
 * is not open only opens on the first click: what is edited is always the open scene.
 */
function spread(row: HTMLElement, lanes: (HTMLElement | null)[], state: CanvasState, total: number): HTMLElement {
  const starts = sceneStarts(state);
  const whole = div('tl-lane tl-whole');
  whole.title = 'Click a scene to open it';
  lanes.forEach((lane, i) => {
    if (!lane) return;
    const slide = state.slides[i]!;
    lane.classList.add('tl-span');
    lane.style.left = percent(starts[i]!, total);
    lane.style.width = percent(slide.duration, total);
    if (i + 1 !== state.activeSlide) {
      lane.classList.add('tl-other');
      lane.title = `Scene ${i + 1}: click to open it`;
      for (const type of ['pointerdown', 'click', 'dblclick', 'contextmenu']) {
        lane.addEventListener(
          type,
          (event) => {
            event.stopPropagation();
            event.preventDefault();
            if (type !== 'pointerdown') return;
            const box = lane.getBoundingClientRect();
            openSceneAt(starts[i]! + Math.max(0, Math.min(0.999, ((event as PointerEvent).clientX - box.left) / box.width)) * slide.duration);
          },
          true,
        );
      }
    }
    whole.append(lane);
  });
  whole.addEventListener('click', (event) => {
    if (event.target !== whole) return;
    const box = whole.getBoundingClientRect();
    openSceneAt(((event.clientX - box.left) / box.width) * total);
  });
  row.querySelector(':scope > .tl-lane')?.remove();
  row.append(whole);
  return row;
}

const laneOf = (row: HTMLElement | null) => row?.querySelector<HTMLElement>(':scope > .tl-lane') ?? null;

/**
 * The rows of the full view: the camera, the elements of every scene by layer (row 1 = the top
 * layer of each scene) and the subtitles, each over the whole video.
 */
function fullRows(state: CanvasState, total: number): HTMLElement[] {
  const starts = sceneStarts(state);
  const active = state.slides[state.activeSlide - 1]!;
  const rows: HTMLElement[] = [];
  rows.push(spread(cameraRow(state, active), state.slides.map((s, i) => laneOf(cameraRow(state, s, i + 1))), state, total));

  const layers = Math.max(0, ...state.slides.map((s) => s.elements.length));
  for (let k = 0; k < layers; k++) {
    const own = [...active.elements].reverse()[k];
    const row = div('tl-row' + (own && getSelectedIds().includes(own.id) ? ' selected' : ''));
    const name = div('tl-name');
    const text = document.createElement('button');
    text.type = 'button';
    text.className = 'tl-label';
    text.textContent = own ? `${k + 1}. ${layerName(own)}` : `Layer ${k + 1}`;
    text.title = `Layer ${k + 1} of every scene (1 = the top)${own ? `. In the open scene: ${layerName(own)}` : ''}`;
    if (own) text.addEventListener('click', () => selectElement(own.id));
    else text.classList.add('tl-plain');
    name.append(text);
    row.append(name, div('tl-lane'));
    const lanes = state.slides.map((s) => {
      const el = [...s.elements].reverse()[k];
      if (!el) return null;
      return laneOf(el.type === 'video' && el.video ? clipRow(el, s.duration) : trackRow(el, s.duration));
    });
    rows.push(spread(row, lanes, state, total));
  }

  const captions = captionRow(state, active, starts[state.activeSlide - 1]!);
  if (captions) rows.push(spread(captions, state.slides.map((s, i) => laneOf(captionRow(state, s, starts[i]!))), state, total));
  return rows;
}

/** True while a bar or edge is being dragged: the panel is not rebuilt under the pointer. */
let dragging = false;
/** Transcripts of clips, for the subtitle row (fetched once per clip). */
const words = new Map<string, Word[]>();

/** Open the settings of a part of the video in Properties (video.ts). */
const inspect = (what: 'scene' | 'camera' | 'subtitles' | 'voice' | 'music') => document.dispatchEvent(new CustomEvent('mini-canvas:inspect', { detail: what }));
const inspected = () => document.body.dataset.inspect ?? '';
const focusKeyframe = (list: 'camera' | 'motion', index: number) =>
  document.dispatchEvent(new CustomEvent('mini-canvas:focus-keyframe', { detail: { list, index } }));

/** The second of the scene under the pointer in a lane, snapped. */
function secondAt(lane: HTMLElement, event: MouseEvent, duration: number): number {
  const box = lane.getBoundingClientRect();
  return round(Math.max(0, Math.min(duration, snap(((event.clientX - box.left) / box.width) * duration))));
}

/** A keyframe mark in a lane; clicking it opens that keyframe. */
function keyMark(t: number, duration: number, title: string, open: () => void): HTMLElement {
  const mark = div('tl-key');
  mark.style.left = percent(t, duration);
  mark.title = title;
  mark.addEventListener('pointerdown', (event) => event.stopPropagation());
  mark.addEventListener('dblclick', (event) => event.stopPropagation());
  mark.addEventListener('click', (event) => {
    event.stopPropagation();
    open();
  });
  return mark;
}

/** The last plain click on an element's bar (see trackRow). */
let lastTap = { id: '', time: 0 };

const snap = (n: number) => Math.round(n / SNAP) * SNAP;
const round = (n: number) => Math.round(n * 1000) / 1000;
const label = (seconds: number) => `${Math.round(seconds * 100) / 100}s`;
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const percent = (part: number, whole: number) => `${(Math.max(0, Math.min(1, part / whole)) * 100).toFixed(3)}%`;

function div(className: string, text = ''): HTMLDivElement {
  const node = document.createElement('div');
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

/**
 * Follow the pointer from a pointerdown until it is released. `move` gets the distance in px;
 * `done` gets whether the pointer moved at all (false = it was a click).
 */
function drag(event: PointerEvent, move: (dx: number) => void, done: (moved: boolean) => void): void {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const target = event.currentTarget as HTMLElement;
  const startX = event.clientX;
  let moved = false;
  dragging = true;
  holdUpdates(true);
  target.setPointerCapture(event.pointerId);
  const onMove = (e: PointerEvent) => {
    if (Math.abs(e.clientX - startX) > 2) moved = true;
    if (moved) move(e.clientX - startX);
  };
  const onEnd = () => {
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', onEnd);
    target.removeEventListener('pointercancel', onEnd);
    dragging = false;
    holdUpdates(false);
    done(moved);
  };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onEnd);
  target.addEventListener('pointercancel', onEnd);
}

// ---------- Scenes ----------

function sceneBlock(state: CanvasState, slide: Slide, index: number, total: number): HTMLElement {
  const number = index + 1;
  const block = div('tl-scene' + (number === state.activeSlide ? ' active' : ''));
  block.setAttribute('role', 'listitem');
  block.dataset.slide = String(number); // dragging and the menu: slides.ts
  block.style.flexGrow = String(slide.duration);
  block.title = `Scene ${number}: ${label(slide.duration)}`;
  const name = div('tl-scene-name', String(number));
  const length = div('tl-scene-length', label(slide.duration));
  const edge = div('tl-edge');
  edge.title = 'Drag to change how long this scene lasts';
  block.append(name, length, edge);
  block.addEventListener('click', () => {
    if (number !== getRenderedCanvas()?.state.activeSlide) void postAction({ action: 'select_slide', slide: number }).then(() => inspect('scene'));
    else inspect('scene');
  });

  let duration = slide.duration;
  edge.addEventListener('pointerdown', (event) => {
    // Seconds per px, as the row is drawn now.
    const scale = total / scenesRow.getBoundingClientRect().width;
    drag(
      event,
      (dx) => {
        duration = Math.min(MAX_SCENE, Math.max(MIN_SCENE, Math.round((slide.duration + dx * scale) * 10) / 10));
        block.style.flexGrow = String(duration);
        length.textContent = label(duration);
      },
      (moved) => {
        if (moved && duration !== slide.duration) void postAction({ action: 'set_scene', slide: number, duration });
        else render();
      },
    );
  });
  edge.addEventListener('click', (event) => event.stopPropagation());

  // The scene being edited can be copied and deleted here (there is no slide strip in the video editor).
  if (number === state.activeSlide) {
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'tl-scene-copy';
    copy.innerHTML = COPY_ICON;
    copy.title = `Duplicate scene ${number}`;
    copy.setAttribute('aria-label', copy.title);
    copy.addEventListener('click', (event) => {
      event.stopPropagation();
      void postAction({ action: 'duplicate_slide', slide: number });
    });
    block.append(copy);
  }
  if (number === state.activeSlide && state.slides.length > 1) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'tl-scene-delete';
    del.textContent = '×';
    del.title = `Delete scene ${number}`;
    del.setAttribute('aria-label', del.title);
    del.addEventListener('click', (event) => {
      event.stopPropagation();
      if (window.confirm(`Delete scene ${number} and everything in it?`)) void postAction({ action: 'delete_slide', slide: number });
    });
    block.append(del);
  }
  return block;
}

/** "+" at the end of the scenes: a new, empty scene after the last one. */
function addSceneButton(): HTMLElement {
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'tl-scene-add';
  add.textContent = '+';
  add.title = 'Add a scene';
  add.setAttribute('aria-label', add.title);
  add.addEventListener('click', () => void postAction({ action: 'add_slide' }).then(() => inspect('scene')));
  return add;
}

// ---------- Sound: voice-over and music ----------

function soundRows(state: CanvasState, total: number, sceneStart: number, duration: number): HTMLElement[] {
  const rows: HTMLElement[] = [];
  const { voice, music } = state;
  voice.forEach((clip, i) => rows.push(soundClipRow('voice', clip, i, voice.length, total, sceneStart, duration)));
  music.forEach((clip, i) => rows.push(soundClipRow('music', clip, i, music.length, total, sceneStart, duration)));
  return rows;
}

/**
 * One clip of the music or of the voice-over as a row of its own, like an element: drag its bar to move it in the video, its
 * ends to trim it, click it for its settings, right-click to split or delete it. The row shows the
 * stretch of the video the lane covers: [sceneStart, sceneStart + duration).
 */
function soundClipRow(
  track: Track,
  clip: { id: string; name: string; src: string; duration: number; start: number; offset: number; length: number; loop?: boolean },
  index: number,
  count: number,
  total: number,
  sceneStart: number,
  duration: number,
): HTMLElement {
  const open = selectedSoundClip();
  const selected = open?.track === track && open.id === clip.id;
  const title = track === 'music' ? 'Music' : 'Voice-over';
  const inspectMusic = (id: string) => inspectSound(track, id);
  const updateMusicClip = (id: string, change: Record<string, unknown>) => updateSoundClip(track, id, change);
  const splitMusicClip = (id: string, at: number) => splitSoundClip(track, id, at);
  const deleteMusicClip = (id: string) => deleteSoundClip(track, id);
  const row = div('tl-row tl-sound-row' + (selected ? ' selected' : ''));
  const name = div('tl-name');
  const text = document.createElement('button');
  text.type = 'button';
  text.className = 'tl-label';
  text.textContent = count > 1 ? `${title} ${index + 1}` : title;
  text.title = `${clip.name || title}: its settings open in Properties`;
  text.addEventListener('click', () => inspectMusic(clip.id));
  name.append(text);

  const lane = div('tl-lane tl-sound');
  const bar = div(`tl-bar tl-${track}`);
  const label0 = div('tl-bar-text', clip.name || title);
  const startEdge = div('tl-edge tl-edge-start');
  const endEdge = div('tl-edge');
  startEdge.title = 'Drag: where it starts (cuts off its beginning)';
  endEdge.title = 'Drag: where it ends';
  bar.append(label0, startEdge, endEdge);
  if (selected) lane.classList.add('selected');
  const none = div('tl-none muted', 'Not heard in this scene');

  const span0 = musicSpan(clip, total);
  // What the bar shows while it is dragged: the seconds of the video it plays in, and from where in its file.
  let from = span0.from;
  let until = span0.until;
  let offset = clip.offset;
  const draw = (): void => {
    const a = Math.max(0, from - sceneStart);
    const b = Math.min(duration, until - sceneStart);
    bar.hidden = b <= a;
    none.hidden = !bar.hidden;
    bar.style.left = percent(a, duration);
    bar.style.width = percent(Math.max(0, b - a), duration);
    bar.classList.toggle('tl-cut-start', from < sceneStart);
    bar.classList.toggle('tl-cut-end', until > sceneStart + duration);
    bar.title = `${clip.name || title} (${clock(from)} – ${clock(until)} of the video). Drag to move it, its ends to trim it; right-click to split or delete it.`;
  };
  draw();

  const scale = () => duration / lane.getBoundingClientRect().width;
  const snapTo = (n: number) => Math.round(n * 10) / 10;
  /** How long the file has sound after `offset` (no limit when it loops or is not known). */
  const room = (at: number) => (clip.loop || clip.duration <= 0 ? Infinity : clip.duration - at);
  const save = (moved: boolean, trimmed = true) => {
    if (!moved) {
      inspectMusic(clip.id);
      return render();
    }
    // `length` 0 = to the end: kept so while the clip still reaches the end of the video or of its
    // file. Moving a trimmed clip keeps its length, also when it now sticks out past the end.
    const reachesEnd = clip.length === 0 && (until >= span0.until - 0.001 || until - from >= room(offset) - 0.001);
    const length = !trimmed && clip.length > 0 ? clip.length : reachesEnd ? 0 : Math.max(0.1, Math.round((until - from) * 100) / 100);
    void updateMusicClip(clip.id, { start: snapTo(from), offset: Math.max(0, Math.round(offset * 100) / 100), length });
  };
  bar.addEventListener('pointerdown', (event) => {
    if (event.target !== bar) return;
    const [from0, until0, k] = [from, until, scale()];
    drag(
      event,
      (dx) => {
        const length = until0 - from0;
        from = Math.min(Math.max(0, snapTo(from0 + dx * k)), Math.max(0, total - 0.1));
        until = Math.min(total, from + length);
        draw();
      },
      (moved) => save(moved, false),
    );
  });
  startEdge.addEventListener('pointerdown', (event) => {
    const [from0, offset0, k] = [from, offset, scale()];
    drag(
      event,
      (dx) => {
        // Never before the start of its file (unless it loops) nor past its end.
        const earliest = clip.loop ? 0 : from0 - offset0;
        from = Math.min(until - 0.1, Math.max(0, earliest, snapTo(from0 + dx * k)));
        const at = offset0 + (from - from0);
        // A looping file goes round: before its start comes its end.
        offset = clip.loop && clip.duration > 0 ? ((at % clip.duration) + clip.duration) % clip.duration : Math.max(0, at);
        draw();
      },
      save,
    );
  });
  endEdge.addEventListener('pointerdown', (event) => {
    const [until0, k] = [until, scale()];
    drag(
      event,
      (dx) => {
        until = Math.min(total, from + room(offset), Math.max(from + 0.1, snapTo(until0 + dx * k)));
        draw();
      },
      save,
    );
  });
  const menu = (event: MouseEvent) => {
    event.preventDefault();
    const box = lane.getBoundingClientRect();
    const at = sceneStart + Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * duration;
    inspectMusic(clip.id);
    openMenuAt(event.clientX, event.clientY, [
      [
        { label: `Split here (${clock(at)})`, disabled: at <= from + 0.05 || at >= until - 0.05, run: () => void splitMusicClip(clip.id, at) },
        { label: 'Delete', run: () => void deleteMusicClip(clip.id) },
      ],
    ]);
  };
  lane.addEventListener('contextmenu', menu);
  name.addEventListener('contextmenu', menu);
  lane.append(bar, none);
  row.append(name, lane);
  return row;
}

/** Second of the video the playhead is at. */
function playheadInVideo(): number {
  const state = getRenderedCanvas()?.state;
  return state ? (dragHead ?? sceneSpan(state).start + playhead) : 0;
}

// ---------- Tracks ----------

/** The ruler above the tracks: a tick per second (fewer on long scenes); click = preview from there. */
// ---------- Zoom ----------
//
// At 100% a scene fills the width of the rows. Zoomed in, the rows are wider than the panel and
// scroll sideways (the names stay in place); the scene row is not zoomed, it shows the whole video.

const ZOOM_KEY = 'mini-canvas:timelineZoom';
const MAX_TL_ZOOM = 20;
let zoom = Math.min(MAX_TL_ZOOM, Math.max(1, Number(localStorage.getItem(ZOOM_KEY)) || 1));

/** Give the rows the width of the zoom level. */
function applyZoom(): void {
  const name = tracks.querySelector<HTMLElement>('.tl-name')?.offsetWidth ?? 190;
  const lane = Math.max(0, tracks.clientWidth - name - 8);
  tracks.style.setProperty('--tl-w', zoom > 1 ? `${Math.round(name + 8 + lane * zoom)}px` : 'auto');
  $('#tl-zoom-reset').textContent = `${Math.round(zoom * 100)}%`;
  $('#tl-zoom-reset').title = full() ? 'Show the whole video' : 'Show the whole scene';
  $<HTMLButtonElement>('#tl-zoom-out').disabled = zoom <= 1;
  $<HTMLButtonElement>('#tl-zoom-in').disabled = zoom >= MAX_TL_ZOOM;
}

/** Zoom to `next`, keeping the moment at screen position `anchorX` (default: the playhead) where it is. */
function setZoom(next: number, anchorX?: number): void {
  const lane = tracks.querySelector<HTMLElement>('.tl-ruler');
  const to = Math.round(Math.min(MAX_TL_ZOOM, Math.max(1, next)) * 100) / 100;
  if (!lane || to === zoom) return;
  const before = lane.getBoundingClientRect();
  const box = tracks.getBoundingClientRect();
  const headX = before.left + before.width * headShare();
  // Without a pointer the playhead is the anchor, when it is in view; else the middle of the rows.
  const x = anchorX ?? (headX >= before.left && headX < box.right ? headX : (Math.max(before.left, box.left) + box.right) / 2);
  const share = (x - before.left) / Math.max(1, before.width);
  zoom = to;
  try {
    localStorage.setItem(ZOOM_KEY, String(zoom));
  } catch {
    /* not remembered */
  }
  render(); // the ruler's marks depend on the zoom
  const after = tracks.querySelector<HTMLElement>('.tl-ruler')!.getBoundingClientRect();
  tracks.scrollLeft += after.left + after.width * share - x;
  placePlayhead();
}

// ---------- Playhead ----------
//
// A moment of the active scene, marked by a line across the rows. Drag in the ruler to move it.
// It is where the preview starts and where Split cuts.

/** Second of the active scene. */
let playhead = 0;
/** The scene the playhead is in: another scene starts at 0. */
let playheadScene = '';
/** Full view, while the ruler is dragged: the second of the video under the pointer. */
let dragHead: number | null = null;
const headLine = div('tl-playhead');

/** Where the playhead is across the ruler, 0..1. */
function headShare(): number {
  const state = getRenderedCanvas()?.state;
  const slide = activeSlide();
  if (!state || !slide) return 0;
  if (!full()) return playhead / Math.max(0.001, slide.duration);
  const { start, total } = sceneSpan(state);
  return (dragHead ?? start + playhead) / Math.max(0.001, total);
}

/** Draw the line where the playhead is (the rows are already in place). */
/** Zoomed in and scrolled sideways, the playhead can be under the names: it is not drawn over them. */
function hideCoveredHead(): void {
  const names = tracks.querySelector<HTMLElement>('.tl-name')?.offsetWidth ?? 0;
  headLine.style.visibility = tracks.scrollLeft > 0 && headLine.offsetLeft - tracks.scrollLeft < names + 8 ? 'hidden' : '';
}
tracks.addEventListener('scroll', hideCoveredHead, { passive: true });

function placePlayhead(): void {
  const slide = activeSlide();
  const lane = tracks.querySelector<HTMLElement>('.tl-ruler');
  if (!slide || !lane) return;
  playhead = Math.max(0, Math.min(playhead, slide.duration));
  if (headLine.parentElement !== tracks) tracks.append(headLine);
  const row = lane.parentElement!;
  headLine.style.left = `${row.offsetLeft + lane.offsetLeft + lane.offsetWidth * headShare()}px`;
  // As tall as the rows, measured without the line itself: its own height counts as content, so
  // it would never get shorter again and leave empty room to scroll under the last row.
  headLine.style.height = '0';
  headLine.style.height = `${tracks.scrollHeight}px`;
  hideCoveredHead();
  const state = getRenderedCanvas()?.state;
  // Full view: the time of the video; scene view: the time in the scene.
  timeLabel.textContent = full() && state ? label(round(dragHead ?? sceneSpan(state).start + playhead)) : label(playhead);
  // For the music: a new clip goes in here, and "Split at the playhead" cuts here (video.ts).
  if (state) document.body.dataset.playhead = String(round(dragHead ?? sceneSpan(state).start + playhead));
  timeLabel.title = full() ? 'Where the playhead is in the video' : 'Where the playhead is in this scene';
  splitButton.disabled = dragHead !== null || playhead < 0.05 || playhead > slide.duration - 0.05;
}

function activeSlide(): Slide | undefined {
  const state = getRenderedCanvas()?.state;
  return state?.slides[state.activeSlide - 1];
}

/**
 * Split at second `at` of the active scene: element `id` if it is an ordinary element (it leaves
 * there and a copy takes over), otherwise the scene, which cuts its video clip.
 */
function split(at = playhead, id: string | null = getSelectedId()): void {
  const state = getRenderedCanvas()?.state;
  if (!state) return;
  // A sound clip whose settings are open is split instead (at the playhead's second of the video).
  const sound = id === getSelectedId() ? selectedSoundClip() : null;
  if (sound && !getSelectedId()) return void splitSoundClip(sound.track, sound.id, playheadInVideo());
  void postAction({ action: 'split', slide: state.activeSlide, at, ...(id ? { id } : {}) });
}

function ruler(duration: number, sceneStart: number): HTMLElement {
  if (full()) return fullRuler();
  const lane = div('tl-lane tl-ruler');
  lane.title = 'Drag to move the playhead';
  ticks(lane, duration);
  const moveTo = (event: PointerEvent) => {
    const box = lane.getBoundingClientRect();
    playhead = Math.round(Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * duration * 20) / 20;
    placePlayhead();
    // The canvas shows the video at that moment.
    void scrubTo(sceneStart + Math.min(playhead, duration - 0.001));
  };
  lane.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    lane.setPointerCapture(event.pointerId);
    moveTo(event);
  });
  lane.addEventListener('pointermove', (event) => {
    if (lane.hasPointerCapture(event.pointerId)) moveTo(event);
  });
  const row = div('tl-row');
  row.append(div('tl-name'), lane);
  return row;
}

/** Width of a lane in px at the current zoom (the names take the rest of the row). */
function laneWidth(): number {
  // The names column is narrower in a narrow timeline (app.css, @container timeline).
  const names = tracks.clientWidth <= 460 ? 128 : 198;
  return Math.max(120, tracks.clientWidth - names) * zoom;
}

/** Ticks for a lane `length` seconds long, as close together as their labels allow. */
function ticks(lane: HTMLElement, length: number): void {
  const pixels = laneWidth() / Math.max(length, 0.1);
  const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120].find((s) => s * pixels >= 44) ?? 300;
  for (let t = 0; t <= length + 1e-6; t += step) {
    const tick = div('tl-tick', length >= 60 ? clock(t) : label(Math.round(t * 100) / 100));
    tick.style.left = percent(t, length);
    lane.append(tick);
  }
}

/** The ruler of the full view: the whole video, with a mark where each scene starts. Dragging past the open scene opens the scene there on release. */
function fullRuler(): HTMLElement {
  const state = getRenderedCanvas()!.state;
  const { start, total } = sceneSpan(state);
  const slide = state.slides[state.activeSlide - 1]!;
  const lane = div('tl-lane tl-ruler tl-ruler-full');
  lane.title = 'Drag to move the playhead through the whole video';
  ticks(lane, total);
  const active = div('tl-ruler-scene');
  active.style.left = percent(start, total);
  active.style.width = percent(slide.duration, total);
  lane.append(active);
  let at = 0;
  let numbered = -Infinity;
  const pixels = laneWidth() / total;
  state.slides.forEach((s, i) => {
    {
      // Scenes too short for their number only get their line.
      const room = (at - numbered) * pixels >= 20;
      if (room) numbered = at;
      const mark = div('tl-scene-mark', room ? String(i + 1) : '');
      mark.style.left = percent(at, total);
      lane.append(mark);
    }
    at += s.duration;
  });
  const secondOf = (event: PointerEvent) => {
    const box = lane.getBoundingClientRect();
    return Math.round(Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * total * 20) / 20;
  };
  const moveTo = (event: PointerEvent) => {
    dragHead = secondOf(event);
    placePlayhead();
    void scrubTo(Math.min(dragHead, total - 0.001));
  };
  lane.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    lane.setPointerCapture(event.pointerId);
    dragging = true; // the rows stay as they are until the pointer is let go
    moveTo(event);
  });
  lane.addEventListener('pointermove', (event) => {
    if (lane.hasPointerCapture(event.pointerId)) moveTo(event);
  });
  const end = () => {
    if (dragHead === null) return;
    const t = dragHead;
    dragHead = null;
    dragging = false;
    openSceneAt(t);
  };
  lane.addEventListener('pointerup', end);
  lane.addEventListener('pointercancel', end);
  const row = div('tl-row');
  row.append(div('tl-name'), lane);
  return row;
}

function entranceMenu(el: CanvasElement): HTMLSelectElement {
  const menu = document.createElement('select');
  menu.className = 'tl-entrance';
  menu.title = 'How the element comes in';
  menu.setAttribute('aria-label', 'Entrance');
  for (const [value, text] of ENTRANCES) {
    if ((value === 'words' || value === 'letters') && el.type !== 'text') continue;
    menu.append(new Option(text, value, false, (el.animIn ?? 'none') === value));
  }
  menu.addEventListener('change', () => {
    menu.blur(); // so the panel may be drawn again with the result
    void postAction({ action: 'update_element', id: el.id, patch: { animIn: menu.value } });
  });
  return menu;
}

/** The row being dragged by its name to another place in the stack. */
let draggingRow: string | null = null;

/**
 * Let a row be dragged by its name onto another row: above it = in front of that element,
 * below it = behind it (the top row is the frontmost element, as in the Layers panel).
 */
function sortable(row: HTMLElement, id: string, elements: CanvasElement[]): void {
  const handle = row.querySelector<HTMLElement>('.tl-label');
  if (!handle) return;
  handle.draggable = true;
  handle.title += ' · drag up or down to bring it forward or send it back';
  const clear = () => {
    for (const marked of tracks.querySelectorAll('.drop-before, .drop-after')) marked.classList.remove('drop-before', 'drop-after');
  };
  const upperHalf = (event: DragEvent) => {
    const rect = row.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2;
  };
  handle.addEventListener('dragstart', (event) => {
    draggingRow = id;
    row.classList.add('dragging');
    event.dataTransfer?.setData('text/plain', id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  });
  handle.addEventListener('dragend', () => {
    draggingRow = null;
    row.classList.remove('dragging');
    clear();
  });
  row.addEventListener('dragover', (event) => {
    if (!draggingRow || draggingRow === id) return;
    event.preventDefault(); // allow the drop
    clear();
    row.classList.add(upperHalf(event) ? 'drop-before' : 'drop-after');
  });
  row.addEventListener('drop', (event) => {
    event.preventDefault();
    const moved = draggingRow;
    clear();
    if (!moved || moved === id) return;
    const order = elements.map((e) => e.id).reverse().filter((x) => x !== moved); // frontmost first
    order.splice(order.indexOf(id) + (upperHalf(event) ? 0 : 1), 0, moved);
    // In the file the last element is the frontmost.
    void postAction({ action: 'move_element', id: moved, index: order.length - 1 - order.indexOf(moved) });
  });
}

/** One element's row: its name and entrance, and the bar of its time on screen. */
function trackRow(el: CanvasElement, duration: number): HTMLElement {
  const row = div('tl-row' + (getSelectedIds().includes(el.id) ? ' selected' : ''));
  const name = div('tl-name');
  const text = document.createElement('button');
  text.type = 'button';
  text.className = 'tl-label';
  text.textContent = layerName(el);
  text.title = layerName(el);
  text.addEventListener('click', () => selectElement(el.id));
  name.append(text, entranceMenu(el));

  const lane = div('tl-lane');
  const bar = div('tl-bar');
  const entrance = div('tl-in');
  const startEdge = div('tl-edge tl-edge-start');
  const endEdge = div('tl-edge');
  const inHandle = div('tl-in-handle');
  startEdge.title = 'Drag: when it appears';
  endEdge.title = 'Drag: when it leaves';
  inHandle.title = 'Drag: how long the entrance takes';
  bar.append(entrance, startEdge, inHandle, endEdge);
  lane.append(bar);
  // Its motion keyframes, as marks: click one to edit it, double-click the row to add one.
  const keys = el.keyframes ?? [];
  keys.forEach((key, index) => {
    if (key.t > duration) return;
    lane.append(
      keyMark(key.t, duration, `Keyframe at ${label(key.t)}: click to edit`, () => {
        selectElement(el.id);
        focusKeyframe('motion', index);
      }),
    );
  });
  lane.title = 'Double-click to add a motion keyframe at that moment';
  const addKeyAt = (t: number) => {
    if (keys.some((key) => Math.abs(key.t - t) < SNAP / 2)) return;
    const next = [...keys, { t }].sort((a, b) => a.t - b.t);
    selectElement(el.id);
    void postAction({ action: 'update_element', id: el.id, patch: { keyframes: next } }).then(() => focusKeyframe('motion', next.findIndex((key) => key.t === t)));
  };
  const addKey = (event: MouseEvent) => addKeyAt(secondAt(lane, event, duration));
  lane.addEventListener('dblclick', addKey);
  // Right-click: the element's menu. On the lane it can add a keyframe at that moment
  // (the second is read now: selecting the element draws the rows again).
  // (On the name and the lane, not the row: the full view moves the lane into a row of its own.)
  const menu = (event: MouseEvent) => {
    const onLane = lane.contains(event.target as Node);
    const t = onLane ? secondAt(lane, event, duration) : 0;
    openElementMenu(
      event,
      el.id,
      onLane
        ? [
            { label: `Add keyframe here (${label(t)})`, run: () => addKeyAt(t) },
            { label: `Split here (${label(t)})`, run: () => split(t, el.id) },
          ]
        : [],
    );
  };
  name.addEventListener('contextmenu', menu);
  lane.addEventListener('contextmenu', menu);
  if (getSelectedIds().includes(el.id)) lane.classList.add('selected');
  // Full view: the rows mix scenes, so the bar says what it is.
  if (full()) bar.append(div('tl-bar-text', layerName(el)));
  row.append(name, lane);

  const window0 = timeWindow(el);
  const stays = !Number.isFinite(window0.until); // on screen until the scene ends
  const moves = !['none', 'appear'].includes(el.animIn ?? 'none');
  // What the bar shows; changed while dragging, saved on release.
  let from = Math.min(window0.from, duration);
  let until = Math.min(window0.until, duration);
  let takes = el.animDuration ?? 0.5;

  const draw = () => {
    bar.style.left = percent(from, duration);
    bar.style.width = percent(Math.max(0.02, until - from), duration);
    const share = moves ? Math.min(1, takes / Math.max(0.05, until - from)) : 0;
    entrance.style.width = `${share * 100}%`;
    inHandle.style.left = `${share * 100}%`;
    inHandle.hidden = !moves;
    bar.title = `${layerName(el)}: ${label(from)} to ${until >= duration ? 'the end' : label(until)}`;
  };
  draw();

  const save = (moved: boolean) => {
    if (!moved) {
      // A click selects the element, which draws the rows again: the browser then sees no
      // double-click on the bar, so a second click soon after the first is counted here.
      const twice = lastTap.id === el.id && performance.now() - lastTap.time < 450;
      lastTap = { id: twice ? '' : el.id, time: performance.now() };
      if (twice && tapEvent) return addKey(tapEvent);
      selectElement(el.id);
      return render();
    }
    const patch: Record<string, unknown> = {};
    if (from <= 0.001) {
      patch.animStart = 0;
      if (el.animIn === 'appear') patch.animIn = 'none'; // "appears at 0" is simply "there"
    } else {
      patch.animStart = round(from);
      if ((el.animIn ?? 'none') === 'none') patch.animIn = 'appear';
    }
    patch.animEnd = until >= duration - 0.001 ? 0 : round(until);
    if (moves) patch.animDuration = round(Math.max(0.05, Math.min(30, takes)));
    void postAction({ action: 'update_element', id: el.id, patch });
  };
  const scale = () => duration / lane.getBoundingClientRect().width;

  let tapEvent: PointerEvent | null = null;
  bar.addEventListener('pointerdown', (event) => {
    tapEvent = event;
    const [from0, until0, k] = [from, until, scale()];
    drag(
      event,
      (dx) => {
        // Moving keeps the length; an element that stays to the end keeps doing so.
        const length = until0 - from0;
        from = Math.max(0, Math.min(snap(from0 + dx * k), stays ? duration - 0.1 : duration - length));
        until = stays ? duration : from + length;
        draw();
      },
      save,
    );
  });
  startEdge.addEventListener('pointerdown', (event) => {
    const [from0, k] = [from, scale()];
    drag(
      event,
      (dx) => {
        from = Math.max(0, Math.min(snap(from0 + dx * k), until - 0.1));
        draw();
      },
      save,
    );
  });
  endEdge.addEventListener('pointerdown', (event) => {
    const [until0, k] = [until, scale()];
    drag(
      event,
      (dx) => {
        until = Math.min(duration, Math.max(snap(until0 + dx * k), from + 0.1));
        draw();
      },
      save,
    );
  });
  inHandle.addEventListener('pointerdown', (event) => {
    const [takes0, k] = [takes, scale()];
    drag(
      event,
      (dx) => {
        takes = Math.max(0.05, Math.min(snap(takes0 + dx * k), until - from));
        draw();
      },
      save,
    );
  });
  return row;
}

/** A video clip's row: it plays for the whole scene (its start point is set in the Scene tab). */
function clipRow(el: CanvasElement, duration: number): HTMLElement {
  const row = div('tl-row' + (getSelectedIds().includes(el.id) ? ' selected' : ''));
  const name = div('tl-name');
  const text = document.createElement('button');
  text.type = 'button';
  text.className = 'tl-label';
  text.textContent = 'Video clip';
  text.addEventListener('click', () => selectElement(el.id));
  name.append(text);
  const lane = div('tl-lane');
  const start = el.trimStart ?? 0;
  const bar = div('tl-bar tl-clip', `clip ${label(start)} – ${label(round(start + duration))}${el.muted ? ' · muted' : ''}`);
  bar.style.left = '0';
  bar.style.width = '100%';
  bar.title = 'The part of the clip this scene plays. Right-click to cut it; where it starts is in the scene settings (click the scene).';
  bar.addEventListener('click', () => selectElement(el.id));
  const menu = (event: MouseEvent) => {
    const onLane = lane.contains(event.target as Node);
    const t = onLane ? secondAt(lane, event, duration) : 0;
    openElementMenu(event, el.id, onLane ? [{ label: `Cut the clip here (${label(t)})`, run: () => split(t, el.id) }] : []);
  };
  name.addEventListener('contextmenu', menu);
  lane.addEventListener('contextmenu', menu);
  if (getSelectedIds().includes(el.id)) lane.classList.add('selected');
  lane.append(bar);
  row.append(name, lane);
  return row;
}

/** The scene's camera: its keyframes as marks. Click one to edit it, double-click to add one. */
function cameraRow(state: CanvasState, slide: Slide, number = state.activeSlide): HTMLElement {
  const row = div('tl-row' + (inspected() === 'camera' ? ' selected' : ''));
  const name = div('tl-name');
  const text = document.createElement('button');
  text.type = 'button';
  text.className = 'tl-label';
  text.textContent = 'Camera';
  text.title = 'Zoom and move across this scene: its keyframes open in Properties, its view on the canvas';
  text.addEventListener('click', () => focusKeyframe('camera', -1));
  name.append(text);
  const lane = div('tl-lane tl-camera-lane');
  const keys = slide.camera ?? [];
  lane.title = keys.length > 0 ? 'Double-click to add a camera keyframe at that moment' : 'No camera yet: double-click to add a keyframe at that moment';
  keys.forEach((key, index) => {
    if (key.t > slide.duration) return;
    const what = key.zoom !== undefined ? `zoom ${key.zoom}×` : 'same zoom';
    lane.append(keyMark(key.t, slide.duration, `Camera at ${label(key.t)} (${what}): click to edit`, () => focusKeyframe('camera', index)));
  });
  const addAt = (t: number) => {
    if (keys.some((key) => Math.abs(key.t - t) < SNAP / 2)) return;
    // A first keyframe after second 0 pushes in a little, so there is something to see and adjust.
    const fresh = keys.length === 0 && t > 0 ? { t, zoom: 1.5, x: 0.5, y: 0.5 } : { t };
    const next = [...keys, fresh].sort((a, b) => a.t - b.t);
    void postAction({ action: 'set_scene', slide: number, camera: next }).then(() => focusKeyframe('camera', next.findIndex((key) => key.t === t)));
  };
  lane.addEventListener('dblclick', (event) => addAt(secondAt(lane, event, slide.duration)));
  lane.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    const t = secondAt(lane, event, slide.duration);
    openMenuAt(event.clientX, event.clientY, [[{ label: `Add camera keyframe here (${label(t)})`, run: () => addAt(t) }]]);
  });
  row.append(name, lane);
  return row;
}

/** The subtitles of the scene, as they will be shown (made from the transcripts of the clips and the voice-over). */
function captionRow(state: CanvasState, slide: Slide, sceneStart: number): HTMLElement | null {
  const phrases = scenePhrases(state, slide, sceneStart, (src) => words.get(src))
    .map(({ phrase }) => ({ text: phrase.text, animStart: Math.max(0, phrase.start), animEnd: Math.min(slide.duration, phrase.end) }))
    .filter((phrase) => phrase.animEnd > phrase.animStart);
  const row = div('tl-row' + (inspected() === 'subtitles' ? ' selected' : ''));
  const lane = div('tl-lane');
  if (phrases.length === 0) {
    const none = div('tl-none muted', state.captions ? 'Nothing is said in this scene, or it has no transcript yet' : 'Off: click Subtitles to turn them on');
    lane.append(none);
  }
  for (const phrase of phrases) {
    const chip = div('tl-bar tl-caption', phrase.text);
    chip.style.left = percent(phrase.animStart, slide.duration);
    chip.style.width = percent(phrase.animEnd - phrase.animStart, slide.duration);
    chip.title = `${phrase.text} (${label(phrase.animStart)} – ${label(phrase.animEnd)})`;
    lane.append(chip);
  }
  const name = div('tl-name');
  const text = document.createElement('button');
  text.type = 'button';
  text.className = 'tl-label';
  text.textContent = 'Subtitles';
  text.title = 'The subtitle settings open in Properties';
  text.addEventListener('click', () => inspect('subtitles'));
  name.append(text);
  row.append(name, lane);
  return row;
}

/** Fetch the transcripts the subtitle row needs, then draw again. */
async function loadWords(state: CanvasState, slide: Slide): Promise<void> {
  if (!state.captions) return;
  const wanted = slide.elements.filter((el) => el.type === 'video' && el.video).map((el) => el.video);
  wanted.push(...state.voice.map((v) => v.src));
  const missing = [...new Set(wanted)].filter((src) => !words.has(src));
  if (missing.length === 0) return;
  for (const video of missing) words.set(video, []); // asked for: don't ask again while waiting
  await Promise.all(
    missing.map(async (video) => {
      const found = await fetchSpeech(video, true);
      // Not transcribed yet: it stays empty (asking again on every draw never ends, and the
      // timeline would be redrawn under the pointer). A new transcript announces itself
      // with 'mini-canvas:transcript-changed'.
      if (found?.transcript) words.set(video, found.transcript.words);
    }),
  );
  if (missing.some((video) => (words.get(video)?.length ?? 0) > 0)) render();
}

// ---------- Panel ----------

function render(): void {
  const state = getRenderedCanvas()?.state;
  if (!state) return;
  // A video design is edited on the timeline, a slide design on the slide strip: never both.
  const shown = isVideoDesign(state);
  panel.hidden = !shown;
  strip.hidden = shown;
  // The strip and the timeline each keep their own height (resize.ts).
  bottom.dataset.view = shown ? 'timeline' : 'slides';
  if (!shown || dragging || panel.contains(document.activeElement instanceof HTMLSelectElement ? document.activeElement : null)) return;

  const total = state.slides.reduce((sum, slide) => sum + slide.duration, 0);
  const slide = state.slides[state.activeSlide - 1]!;
  const sceneStart = state.slides.slice(0, state.activeSlide - 1).reduce((sum, s) => sum + s.duration, 0);
  info.textContent = `Scene ${state.activeSlide} of ${state.slides.length} · ${label(slide.duration)} · starts at ${clock(sceneStart)} of ${clock(total)}`;

  scenesRow.replaceChildren(...state.slides.map((s, i) => sceneBlock(state, s, i, total)), addSceneButton());
  scenesRow.querySelector('.tl-scene.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });

  const rows: HTMLElement[] = [ruler(slide.duration, sceneStart)];
  if (full()) rows.push(...fullRows(state, total));
  else {
    rows.push(cameraRow(state, slide));
    // Top layer first, like the Layers panel.
    for (const el of [...slide.elements].reverse()) {
      const row = el.type === 'video' && el.video ? clipRow(el, slide.duration) : trackRow(el, slide.duration);
      sortable(row, el.id, slide.elements);
      rows.push(row);
    }
    // Sound comes last: under the pictures, as in other editors.
    // The subtitles sit right above the voice-over they are made from.
    const captions = captionRow(state, slide, sceneStart);
    if (captions) rows.push(captions);
  }
  // The full view shows the sound over the whole video.
  rows.push(...(full() ? soundRows(state, total, 0, total) : soundRows(state, total, sceneStart, slide.duration)));
  for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.view === view));
  const scroll = tracks.scrollTop;
  const across = tracks.scrollLeft;
  tracks.replaceChildren(...rows);
  applyZoom();
  tracks.scrollTop = scroll;
  tracks.scrollLeft = across;
  if (slide.id !== playheadScene) {
    playheadScene = slide.id;
    playhead = 0;
  }
  placePlayhead();
  if (full()) for (const s of state.slides) void loadWords(state, s);
  else void loadWords(state, slide);
}

export function initTimeline(): void {
  onCanvasChange(render);
  onSelectionChange(render);
  document.addEventListener('mini-canvas:inspect-changed', render);
  const PLAY = playButton.innerHTML;
  const PAUSE = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"></path></svg>';
  /** Play on the canvas from the playhead, or stop there if it is playing. */
  const togglePlay = () => {
    if (isPlaying()) return closePreview();
    const state = getRenderedCanvas()?.state;
    const slide = activeSlide();
    if (!state || !slide) return;
    const sceneStart = state.slides.slice(0, state.activeSlide - 1).reduce((sum, s) => sum + s.duration, 0);
    // At the end of the scene there is nothing left of it to play: start it over.
    void openPreview(sceneStart + (playhead >= slide.duration - 0.05 ? 0 : playhead));
  };
  playButton.addEventListener('click', togglePlay);
  // The video plays on the canvas: the playhead follows it, into the next scenes too.
  let asked = 0;
  document.addEventListener('mini-canvas:playback', (event) => {
    const { playing, scene, second } = (event as CustomEvent<{ playing: boolean; scene: number; second: number }>).detail;
    playButton.innerHTML = playing ? PAUSE : PLAY;
    playButton.title = playing ? 'Stop here (Space)' : 'Play from the playhead (Space)';
    const state = getRenderedCanvas()?.state;
    if (!state) return;
    if (scene !== state.activeSlide) {
      if (asked !== scene) {
        asked = scene;
        void postAction({ action: 'select_slide', slide: scene }).then(() => {
          playheadScene = activeSlide()?.id ?? '';
          playhead = second;
          placePlayhead();
        });
      }
      return;
    }
    asked = 0;
    playhead = Math.round(second * 100) / 100;
    placePlayhead();
    // Zoomed in, the rows follow the playhead.
    const x = headLine.offsetLeft - tracks.scrollLeft;
    const names = tracks.querySelector<HTMLElement>('.tl-name')?.offsetWidth ?? 0;
    if (playing && (x > tracks.clientWidth - 20 || x < names)) tracks.scrollLeft = headLine.offsetLeft - names - 40;
  });
  // Space plays and stops, as in a video editor.
  document.addEventListener('keydown', (event) => {
    if (event.key !== ' ' || event.ctrlKey || event.metaKey || event.altKey || panel.hidden) return;
    if ((event.target as HTMLElement | null)?.closest('input, textarea, select, button, dialog, [contenteditable]')) return;
    if (document.querySelector(':popover-open, dialog[open]')) return;
    event.preventDefault();
    togglePlay();
  });
  splitButton.addEventListener('click', () => split());
  for (const button of viewButtons) {
    button.addEventListener('click', () => {
      const next = button.dataset.view === 'full' ? 'full' : 'scene';
      if (next === view) return;
      view = next;
      try {
        localStorage.setItem(VIEW_KEY, view);
      } catch {
        /* not remembered */
      }
      zoom = 1; // a zoom made for one scene means something else over the whole video
      try {
        localStorage.setItem(ZOOM_KEY, '1');
      } catch {
        /* not remembered */
      }
      render();
      tracks.scrollLeft = 0;
    });
  }
  new ResizeObserver(() => {
    applyZoom();
    placePlayhead();
  }).observe(tracks);
  $('#tl-zoom-in').addEventListener('click', () => setZoom(zoom * 1.5));
  $('#tl-zoom-out').addEventListener('click', () => setZoom(zoom / 1.5));
  $('#tl-zoom-reset').addEventListener('click', () => setZoom(1));
  // Ctrl (or pinch on a trackpad) + scroll zooms around the pointer; plain sideways scrolling is the browser's.
  tracks.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setZoom(zoom * Math.exp(-event.deltaY * 0.003), event.clientX);
    },
    { passive: false },
  );
  // S splits at the playhead, as the button does.
  document.addEventListener('keydown', (event) => {
    if (event.key.toLowerCase() !== 's' || event.ctrlKey || event.metaKey || event.altKey) return;
    if ((event.target as HTMLElement | null)?.closest('input, textarea, select, dialog, [contenteditable]')) return;
    if (panel.hidden || splitButton.disabled || document.querySelector(':popover-open')) return;
    event.preventDefault();
    split();
  });
  // A transcript corrected or made in the Scene or Sound tab: read it again next time.
  document.addEventListener('mini-canvas:transcript-changed', () => {
    words.clear();
    render();
  });
}
