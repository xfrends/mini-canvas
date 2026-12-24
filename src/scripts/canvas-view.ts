/**
 * Browser side of the canvas: polling GET /api/canvas, rendering the active slide to SVG
 * (auto-scaled to fit the screen; manual editing lives in editor.ts), the slide strip for carousels, and size conversion.
 */

import {
  fitTexts,
  renderElement,
  svgEl,
  type CanvasElement,
  type CanvasState,
  type DesignSystem,
  type Slide,
} from './render.ts';

export type { CanvasElement, CanvasState, DesignSystem, Slide };

const POLL_MS = 1000;

/** The main SVG (active slide). Exported for the manual editor. */
export const svg = document.querySelector<SVGSVGElement>('#canvas')!;
const stage = document.querySelector<HTMLElement>('#stage')!;
const strip = document.querySelector<HTMLElement>('#slides')!;
const sizeLabel = document.querySelector<HTMLElement>('#canvas-size')!;
const convertBtn = document.querySelector<HTMLButtonElement>('#convert')!;
const convertDialog = document.querySelector<HTMLDialogElement>('#convert-dialog')!;
const convertFit = document.querySelector<HTMLInputElement>('#convert-fit')!;
const convertSubmit = document.querySelector<HTMLButtonElement>('#convert-submit')!;
const info = document.querySelector<HTMLElement>('#canvas-info')!;

let current: CanvasState | null = null;
/** Steps that can be undone and redone, as the server last reported them. */
let history = { undo: 0, redo: 0 };
const historyListeners = new Set<(steps: { undo: number; redo: number }) => void>();

/** Called when the number of steps that can be undone or redone changes. */
export function onHistoryChange(listener: (steps: { undo: number; redo: number }) => void): void {
  historyListeners.add(listener);
  listener(history);
}

function readHistory(res: Response): void {
  const [undo, redo] = (res.headers.get('x-canvas-history') ?? '').split(',').map(Number);
  if (!Number.isFinite(undo) || !Number.isFinite(redo) || (undo === history.undo && redo === history.redo)) return;
  history = { undo: undo!, redo: redo! };
  for (const listener of historyListeners) listener(history);
}

let lastJson = '';
/** Each slide's thumbnail SVG (in order); also the image source for the download feature. */
let slideSvgs: SVGSVGElement[] = [];
const listeners = new Set<(state: CanvasState) => void>();

/** State + each slide's rendered SVG (used by the download feature). */
export function getRenderedCanvas(): { state: CanvasState; slideSvgs: SVGSVGElement[] } | null {
  return current ? { state: current, slideSvgs } : null;
}

/** Called every time the canvas is re-rendered. */
export function onCanvasChange(listener: (state: CanvasState) => void): void {
  listeners.add(listener);
  if (current) listener(current);
}

function fillSlide(target: SVGSVGElement, state: CanvasState, slide: Slide): void {
  target.setAttribute('viewBox', `0 0 ${state.width} ${state.height}`);
  target.replaceChildren(...slide.elements.map((el) => renderElement(el, slide.elements)));
}

/** Scale the main SVG so the whole canvas fits the stage area (the viewBox stays at the original size). */
function fitToStage(): void {
  if (!current) return;
  const style = getComputedStyle(stage);
  const availW = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const availH = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const scale = Math.max(0.01, Math.min(availW / current.width, availH / current.height));
  svg.style.width = `${Math.floor(current.width * scale)}px`;
  svg.style.height = `${Math.floor(current.height * scale)}px`;

  // Brief status in the top bar: slide position (for carousels) and zoom level.
  const total = current.slides.length;
  const zoom = `${Math.round(scale * 100)}%`;
  info.textContent = total > 1 ? `${isVideoDesign(current) ? 'Scene' : 'Slide'} ${current.activeSlide}/${total} · ${zoom}` : zoom;
}

// ---------- Slide strip ----------

/**
 * Send an action to the server, then render the state it replies with.
 * Returns the new state, or null on failure (the error message has already been shown).
 */
export async function postAction(body: Record<string, unknown>): Promise<CanvasState | null> {
  try {
    const res = await fetch('/api/canvas', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
      window.alert((JSON.parse(text) as { error?: string }).error ?? 'Action failed.');
      return null;
    }
    readHistory(res);
    applyJson(text);
    return current;
  } catch {
    window.alert('Could not reach the server.');
    return null;
  }
}

/**
 * True if the design is being used as a video: a video size, a clip on a slide, any scene timing
 * changed from the default, or anything else only a video has (sound, subtitles, a camera, motion).
 * Only then does the editor show its video tools (timeline, motion, sound, subtitles) and the
 * seconds under the thumbnails.
 */
export function isVideoDesign(state: CanvasState): boolean {
  return (
    state.preset === 'youtube' ||
    state.preset === 'ig-reels' ||
    Boolean(state.music.length > 0 || state.voice.length > 0 || state.captions) ||
    state.slides.some(
      (s) =>
        s.duration !== 4 ||
        s.transition !== 'none' ||
        (s.camera?.length ?? 0) > 0 ||
        s.elements.some((e) => e.type === 'video' || (e.animIn ?? 'none') !== 'none' || (e.animEnd ?? 0) > 0 || (e.keyframes?.length ?? 0) > 0),
    )
  );
}

function renderStrip(state: CanvasState): void {
  const items: HTMLElement[] = [];
  slideSvgs = [];
  const timed = isVideoDesign(state);

  state.slides.forEach((slide, i) => {
    const number = i + 1;
    const active = number === state.activeSlide;

    const item = document.createElement('div');
    item.className = 'slide-item' + (active ? ' active' : '');

    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'slide-thumb';
    thumb.style.aspectRatio = `${state.width} / ${state.height}`;
    thumb.setAttribute('aria-label', `Slide ${number} of ${state.slides.length}`);
    if (active) thumb.setAttribute('aria-current', 'true');
    thumb.addEventListener('click', () => void postAction({ action: 'select_slide', slide: number }));

    const thumbSvg = svgEl('svg', { 'aria-hidden': 'true' });
    fillSlide(thumbSvg, state, slide);
    thumb.append(thumbSvg);
    slideSvgs.push(thumbSvg);

    const label = document.createElement('span');
    label.className = 'slide-number';
    label.textContent = String(number);
    if (timed) {
      const secs = document.createElement('span');
      secs.className = 'slide-seconds';
      secs.textContent = `${slide.duration}s`;
      secs.title = 'Seconds on screen in the video (Scene tab)';
      label.append(secs);
    }

    item.append(thumb, label);

    // Delete is offered only when there is more than one slide.
    if (state.slides.length > 1) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'slide-delete';
      del.textContent = '×';
      del.title = `Delete slide ${number}`;
      del.setAttribute('aria-label', `Delete slide ${number}`);
      del.addEventListener('click', () => {
        if (window.confirm(`Delete slide ${number} and its contents?`)) {
          void postAction({ action: 'delete_slide', slide: number });
        }
      });
      item.append(del);
    }
    items.push(item);
  });

  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'slide-add';
  add.textContent = '+';
  add.title = 'Add slide (makes a carousel)';
  add.setAttribute('aria-label', 'Add slide');
  add.addEventListener('click', () => void postAction({ action: 'add_slide' }));

  strip.replaceChildren(...items, add);
  // Text can only be measured once the thumbnails are in the document.
  slideSvgs.forEach(fitTexts);
  strip.querySelector('.slide-item.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---------- Render & polling ----------

function render(state: CanvasState): void {
  current = state;
  const active = state.slides[state.activeSlide - 1] ?? state.slides[0]!;
  fillSlide(svg, state, active);
  fitTexts(svg);
  renderStrip(state);
  fitToStage();
  sizeLabel.textContent = `${presetLabel(state.preset)} · ${state.width} × ${state.height}`;
  for (const listener of listeners) listener(state);
}

/**
 * Local preview for the editor: redraw the main SVG with a temporary element
 * list (e.g. while dragging), without changing the state from the server.
 */
export function previewElements(elements: CanvasElement[]): void {
  if (!current) return;
  fillSlide(svg, current, { id: 'preview', elements, duration: 0, transition: 'none' });
  fitTexts(svg);
}

/** Discard the local preview and return to the last state from the server. */
export function rerender(): void {
  if (current) render(current);
}

/** The last state from the server. */
export function getState(): CanvasState | null {
  return current;
}

/**
 * Hold polling updates while the user is editing (dragging /
 * typing), so the local preview is not overwritten by stale state.
 */
let holds = 0;
export function holdUpdates(hold: boolean): void {
  holds = Math.max(0, holds + (hold ? 1 : -1));
}

/** Re-render only if the JSON changed. */
function applyJson(text: string): void {
  if (text === lastJson) return;
  lastJson = text;
  render(JSON.parse(text) as CanvasState);
}

/** Fetch the latest state from the server. */
export async function refreshCanvas(): Promise<void> {
  try {
    const res = await fetch('/api/canvas', { cache: 'no-store' });
    if (!res.ok) return;
    const text = await res.text();
    readHistory(res);
    if (holds === 0) applyJson(text);
  } catch {
    /* the server is restarting -> try again on the next poll */
  }
}

// ---------- Size conversion ----------

const presetRadios = () => [...convertDialog.querySelectorAll<HTMLInputElement>('input[name="preset"]')];

/** The preset name is taken from the option label in the dialog (server-rendered). */
function presetLabel(id: string): string {
  const radio = presetRadios().find((r) => r.value === id);
  return radio?.nextElementSibling?.firstChild?.textContent?.trim() || id;
}

/** Open the dialog: the current size is disabled, no target is selected yet. */
function openConvertDialog(): void {
  if (!current) return;
  for (const radio of presetRadios()) {
    radio.disabled = radio.value === current.preset;
    radio.checked = false;
  }
  convertFit.checked = true;
  convertSubmit.disabled = true;
  convertDialog.returnValue = '';
  convertDialog.showModal();
}

async function onConvertClose(): Promise<void> {
  if (convertDialog.returnValue !== 'ok') return;
  const preset = presetRadios().find((r) => r.checked)?.value;
  if (!preset) return;
  await postAction({ action: 'set_preset', preset, fit: convertFit.checked });
}

export function initCanvas(): void {
  convertBtn.addEventListener('click', openConvertDialog);
  convertDialog.addEventListener('change', () => {
    convertSubmit.disabled = !presetRadios().some((r) => r.checked);
  });
  convertDialog.addEventListener('close', () => void onConvertClose());
  new ResizeObserver(fitToStage).observe(stage);
  void refreshCanvas();
  setInterval(() => {
    if (!document.hidden) void refreshCanvas();
  }, POLL_MS);
}
