/**
 * Where the subtitles sit, on the canvas: while the subtitles are open in Properties, a bar
 * stands in for the line of words. Drag it to place them (up and down, and sideways);
 * double-click centers them sideways again.
 *
 * video.ts decides when the bar is shown; this file draws it and saves the new place.
 */
import { postAction, type CanvasState } from './canvas-view.ts';

const gizmo = document.querySelector<HTMLElement>('#cap-gizmo')!;
const handle = gizmo.querySelector<HTMLElement>('.cap-handle')!;
const svg = document.querySelector<SVGSVGElement>('#canvas')!;
const stage = document.querySelector<HTMLElement>('#stage')!;

type Captions = NonNullable<CanvasState['captions']>;
let shown: { captions: Captions; canvasHeight: number } | null = null;
let place = { x: 0.5, y: 0.74 };
let dragging = false;

const within = (n: number) => Math.min(0.95, Math.max(0.05, n));

function layout(): void {
  if (gizmo.hidden || !shown) return;
  const box = svg.getBoundingClientRect();
  const area = stage.getBoundingClientRect();
  gizmo.style.left = `${box.left - area.left + stage.scrollLeft}px`;
  gizmo.style.top = `${box.top - area.top + stage.scrollTop}px`;
  gizmo.style.width = `${box.width}px`;
  gizmo.style.height = `${box.height}px`;
  // As tall as a line of subtitles is on screen.
  const line = Math.max(14, (shown.captions.size * 1.24 * box.height) / shown.canvasHeight);
  handle.style.height = `${line}px`;
  handle.style.fontSize = `${Math.max(9, line * 0.55)}px`;
  handle.style.left = `${place.x * 100}%`;
  handle.style.top = `${place.y * 100}%`;
}

/** Show the bar for these subtitle settings, or hide it (null). */
export function showSubtitleGizmo(state: CanvasState | null): void {
  if (dragging) return;
  shown = state?.captions ? { captions: state.captions, canvasHeight: state.height } : null;
  gizmo.hidden = !shown;
  if (!shown) return;
  place = { x: shown.captions.x ?? 0.5, y: shown.captions.position };
  layout();
}

function save(): void {
  if (!shown) return;
  const round = (n: number) => Math.round(n * 1000) / 1000;
  shown.captions = { ...shown.captions, x: round(place.x), position: round(place.y) };
  void postAction({ action: 'set_captions', captions: shown.captions });
}

export function initSubtitleGizmo(): void {
  new ResizeObserver(layout).observe(svg);
  new ResizeObserver(layout).observe(stage);
  document.addEventListener('mini-canvas:view', layout);

  let start: { x: number; y: number; from: { x: number; y: number }; moved: boolean } | null = null;
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !shown) return;
    start = { x: event.clientX, y: event.clientY, from: { ...place }, moved: false };
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  handle.addEventListener('pointermove', (event) => {
    if (!start) return;
    if (!start.moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 3) return;
    start.moved = dragging = true;
    const box = gizmo.getBoundingClientRect();
    let x = within(start.from.x + (event.clientX - start.x) / box.width);
    // Close to the middle it snaps there: centered is what is wanted most of the time.
    if (Math.abs(x - 0.5) < 0.02) x = 0.5;
    place = { x, y: within(start.from.y + (event.clientY - start.y) / box.height) };
    handle.classList.toggle('centered', x === 0.5);
    layout();
  });
  const finish = (event: PointerEvent) => {
    if (!start) return;
    const done = start;
    start = null;
    handle.classList.remove('centered');
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    dragging = false;
    if (done.moved) save();
  };
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
  handle.addEventListener('dblclick', () => {
    if (!shown || place.x === 0.5) return;
    place.x = 0.5;
    layout();
    save();
  });
}
