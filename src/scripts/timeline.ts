/**
 * Timeline: the bottom panel of a video design, as an alternative to the slide strip.
 *
 * - Scenes: every slide as a block as wide as its time on screen. Click to open the scene, drag
 *   its right edge to change how long it lasts.
 * - Tracks: one row per element of the open scene (top layer first), with a bar for the time it
 *   is on screen. Drag the bar to move it, its ends to set when the element appears and leaves,
 *   and the small handle inside to set how long its entrance takes. The menu beside the name
 *   chooses the entrance itself. Subtitles are shown as a row of their own (not editable here).
 * - Click the ruler to preview the video from that moment.
 *
 * All of it edits the same fields as the Video tab (`duration` of a slide; `animIn`,
 * `animStart`, `animDuration`, `animEnd` of an element), so both stay in step.
 */
import { timeWindow, type AnimIn } from './animation.ts';
import { captionElements, type Word } from './captions.ts';
import { getRenderedCanvas, holdUpdates, isVideoDesign, onCanvasChange, postAction, type CanvasElement, type CanvasState, type Slide } from './canvas-view.ts';
import { getSelectedId, onSelectionChange, selectElement } from './editor.ts';
import { layerName } from './layers.ts';
import { fetchSpeech, openPreview } from './video.ts';

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

const strip = $('#slides');
const panel = $('#timeline');
const bottom = $('#bottom-panel');
const switcher = $('#strip-switch');
const scenesRow = $('#tl-scenes');
const tracks = $('#tl-tracks');
const info = $('#tl-info');
const playButton = $<HTMLButtonElement>('#tl-play');

const VIEW_KEY = 'mini-canvas:bottom-panel';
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
  ['words', 'Word by word'],
];

let view: 'slides' | 'timeline' = localStorage.getItem(VIEW_KEY) === 'timeline' ? 'timeline' : 'slides';
/** True while a bar or edge is being dragged: the panel is not rebuilt under the pointer. */
let dragging = false;
/** Transcripts of clips, for the subtitle row (fetched once per clip). */
const words = new Map<string, Word[]>();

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
  block.style.flexGrow = String(slide.duration);
  block.title = `Scene ${number}: ${label(slide.duration)}`;
  const name = div('tl-scene-name', String(number));
  const length = div('tl-scene-length', label(slide.duration));
  const edge = div('tl-edge');
  edge.title = 'Drag to change how long this scene lasts';
  block.append(name, length, edge);
  block.addEventListener('click', () => {
    if (number !== getRenderedCanvas()?.state.activeSlide) void postAction({ action: 'select_slide', slide: number });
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
  return block;
}

// ---------- Tracks ----------

/** The ruler above the tracks: a tick per second (fewer on long scenes); click = preview from there. */
function ruler(duration: number, sceneStart: number): HTMLElement {
  const lane = div('tl-lane tl-ruler');
  lane.title = 'Click to preview from this moment';
  const step = duration <= 12 ? 1 : duration <= 30 ? 2 : duration <= 90 ? 5 : 30;
  for (let t = 0; t <= duration + 1e-6; t += step) {
    const tick = div('tl-tick', label(t));
    tick.style.left = percent(t, duration);
    lane.append(tick);
  }
  lane.addEventListener('click', (event) => {
    const box = lane.getBoundingClientRect();
    void openPreview(sceneStart + Math.max(0, Math.min(0.999, (event.clientX - box.left) / box.width)) * duration);
  });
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
    if (value === 'words' && el.type !== 'text') continue;
    menu.append(new Option(text, value, false, (el.animIn ?? 'none') === value));
  }
  menu.addEventListener('change', () => {
    menu.blur(); // so the panel may be drawn again with the result
    void postAction({ action: 'update_element', id: el.id, patch: { animIn: menu.value } });
  });
  return menu;
}

/** One element's row: its name and entrance, and the bar of its time on screen. */
function trackRow(el: CanvasElement, duration: number): HTMLElement {
  const row = div('tl-row' + (el.id === getSelectedId() ? ' selected' : ''));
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

  bar.addEventListener('pointerdown', (event) => {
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

/** A video clip's row: it plays for the whole scene (its start point is set in the Video tab). */
function clipRow(el: CanvasElement, duration: number): HTMLElement {
  const row = div('tl-row' + (el.id === getSelectedId() ? ' selected' : ''));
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
  bar.title = 'The part of the clip this scene plays. Change where it starts in the Video tab.';
  bar.addEventListener('click', () => selectElement(el.id));
  lane.append(bar);
  row.append(name, lane);
  return row;
}

/** The subtitles of the scene, as they will be shown (made from the clips' transcripts). */
function captionRow(state: CanvasState, slide: Slide): HTMLElement | null {
  const phrases = captionElements(state, slide, (video) => words.get(video)).filter((el) => el.type === 'text');
  if (phrases.length === 0) return null;
  const row = div('tl-row');
  const lane = div('tl-lane');
  for (const phrase of phrases) {
    const chip = div('tl-bar tl-caption', phrase.text);
    chip.style.left = percent(phrase.animStart, slide.duration);
    chip.style.width = percent(phrase.animEnd - phrase.animStart, slide.duration);
    chip.title = `${phrase.text} (${label(phrase.animStart)} – ${label(phrase.animEnd)})`;
    lane.append(chip);
  }
  const name = div('tl-name');
  name.append(div('tl-label tl-plain', 'Subtitles'));
  row.append(name, lane);
  return row;
}

/** Fetch the transcripts the subtitle row needs, then draw again. */
async function loadWords(state: CanvasState, slide: Slide): Promise<void> {
  if (!state.captions) return;
  const missing = slide.elements.filter((el) => el.type === 'video' && el.video && !words.has(el.video)).map((el) => el.video);
  if (missing.length === 0) return;
  for (const video of missing) words.set(video, []); // asked for: don't ask again while waiting
  await Promise.all(
    missing.map(async (video) => {
      const found = await fetchSpeech(video, true);
      if (found?.transcript) words.set(video, found.transcript.words);
      else words.delete(video); // not transcribed yet: ask again later
    }),
  );
  render();
}

// ---------- Panel ----------

function render(): void {
  const state = getRenderedCanvas()?.state;
  if (!state) return;
  const offered = isVideoDesign(state);
  switcher.hidden = !offered;
  const shown = offered && view === 'timeline';
  panel.hidden = !shown;
  strip.hidden = shown;
  // The strip and the timeline each keep their own height (resize.ts).
  bottom.dataset.view = shown ? 'timeline' : 'slides';
  for (const button of switcher.querySelectorAll<HTMLButtonElement>('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === (shown ? 'timeline' : 'slides')));
  }
  if (!shown || dragging || panel.contains(document.activeElement instanceof HTMLSelectElement ? document.activeElement : null)) return;

  const total = state.slides.reduce((sum, slide) => sum + slide.duration, 0);
  const slide = state.slides[state.activeSlide - 1]!;
  const sceneStart = state.slides.slice(0, state.activeSlide - 1).reduce((sum, s) => sum + s.duration, 0);
  info.textContent = `Scene ${state.activeSlide} of ${state.slides.length} · ${label(slide.duration)} · starts at ${clock(sceneStart)} of ${clock(total)}`;

  scenesRow.replaceChildren(...state.slides.map((s, i) => sceneBlock(state, s, i, total)));
  scenesRow.querySelector('.tl-scene.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });

  const rows: HTMLElement[] = [ruler(slide.duration, sceneStart)];
  const captions = captionRow(state, slide);
  if (captions) rows.push(captions);
  // Top layer first, like the Layers panel.
  for (const el of [...slide.elements].reverse()) {
    rows.push(el.type === 'video' && el.video ? clipRow(el, slide.duration) : trackRow(el, slide.duration));
  }
  const scroll = tracks.scrollTop;
  tracks.replaceChildren(...rows);
  tracks.scrollTop = scroll;
  void loadWords(state, slide);
}

export function initTimeline(): void {
  onCanvasChange(render);
  onSelectionChange(render);
  switcher.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-view]');
    if (!button) return;
    view = button.dataset.view === 'timeline' ? 'timeline' : 'slides';
    localStorage.setItem(VIEW_KEY, view);
    render();
  });
  playButton.addEventListener('click', () => void openPreview());
  // A transcript corrected or made in the Video tab: read it again next time.
  document.addEventListener('mini-canvas:transcript-changed', () => {
    words.clear();
    render();
  });
}
