/**
 * The camera's view on the canvas: while the camera of a scene is open in Properties, a yellow
 * frame shows what one of its keyframes looks at. Drag the frame to move the camera, drag a
 * corner or scroll over it to zoom in and out. A plain click on something inside the frame
 * selects that element instead (which leaves the camera).
 *
 * video.ts decides when the frame is shown and for which keyframe; this file draws it and saves
 * the keyframe when it was changed.
 */
import { CAMERA_REST, MAX_ZOOM, type CameraKey } from './animation.ts';
import { holdUpdates, postAction } from './canvas-view.ts';
import { elementAtEvent, selectElement } from './editor.ts';

export interface CameraTarget {
  /** 1-based slide number. */
  slide: number;
  keys: CameraKey[];
  /** The keyframe the frame shows and changes. */
  index: number;
}

const gizmo = document.querySelector<HTMLElement>('#cam-gizmo')!;
const frame = gizmo.querySelector<HTMLElement>('.cam-frame')!;
const label = gizmo.querySelector<HTMLElement>('.cam-label')!;
const svg = document.querySelector<SVGSVGElement>('#canvas')!;
const stage = document.querySelector<HTMLElement>('#stage')!;

interface View {
  zoom: number;
  x: number;
  y: number;
}

let target: CameraTarget | null = null;
let view: View = { ...CAMERA_REST };
/** True while the frame is being dragged or zoomed and not saved yet: it is not redrawn from the server's state. */
let busy = false;

const round = (n: number) => Math.round(n * 1000) / 1000;

/** A view that stays on the slide: zoom within its limits, the center far enough from the edges. */
function clamped(v: View): View {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, v.zoom));
  const edge = 1 / (2 * zoom);
  const inside = (n: number) => Math.min(1 - edge, Math.max(edge, n));
  return { zoom, x: inside(v.x), y: inside(v.y) };
}

/** What keyframe `index` looks at: a value it leaves out is the one of the keyframe before. */
function viewOf(keys: CameraKey[], index: number): View {
  const v: View = { ...CAMERA_REST };
  for (const key of keys.slice(0, index + 1)) {
    if (key.zoom !== undefined) v.zoom = key.zoom;
    if (key.x !== undefined) v.x = key.x;
    if (key.y !== undefined) v.y = key.y;
  }
  return clamped(v);
}

/** Lay the layer exactly over the canvas. */
function place(): void {
  if (gizmo.hidden) return;
  const box = svg.getBoundingClientRect();
  const area = stage.getBoundingClientRect();
  gizmo.style.left = `${box.left - area.left + stage.scrollLeft}px`;
  gizmo.style.top = `${box.top - area.top + stage.scrollTop}px`;
  gizmo.style.width = `${box.width}px`;
  gizmo.style.height = `${box.height}px`;
}

function draw(): void {
  const size = 100 / view.zoom;
  frame.style.width = frame.style.height = `${size}%`;
  frame.style.left = `${view.x * 100 - size / 2}%`;
  frame.style.top = `${view.y * 100 - size / 2}%`;
  frame.classList.toggle('small', view.zoom > 1.8);
  frame.classList.toggle('high', view.y - 0.5 / view.zoom < 0.08);
  const key = target?.keys[target.index];
  const zoom = Math.round(view.zoom * 100) / 100;
  label.textContent = `Camera at ${key?.t ?? 0}s · ${zoom}×${zoom === 1 ? ' · drag a corner to zoom in' : ''}`;
}

/** Show the frame for a keyframe, or hide it (null). */
export function showCameraGizmo(next: CameraTarget | null): void {
  if (busy) return;
  target = next && next.keys[next.index] ? next : null;
  gizmo.hidden = !target;
  if (!target) return;
  view = viewOf(target.keys, target.index);
  place();
  draw();
}

let saveTimer = 0;

function save(): void {
  window.clearTimeout(saveTimer);
  const now = target;
  if (!now) return;
  const keys = now.keys.map((key, i) => (i === now.index ? { ...key, zoom: round(view.zoom), x: round(view.x), y: round(view.y) } : key));
  now.keys = keys;
  void postAction({ action: 'set_scene', slide: now.slide, camera: keys }).finally(() => {
    if (!busy) return;
    busy = false;
    holdUpdates(false);
  });
}

/** Start changing the frame: the canvas is not refreshed under it until the change is saved. */
function begin(): void {
  if (busy) return;
  busy = true;
  holdUpdates(true);
  // A field of the keyframe that still has the cursor would keep its old number.
  (document.activeElement as HTMLElement | null)?.blur?.();
}

export function initCameraGizmo(): void {
  new ResizeObserver(place).observe(svg);
  new ResizeObserver(place).observe(stage);
  document.addEventListener('mini-canvas:view', place);

  let drag: { x: number; y: number; start: View; corner: boolean; moved: boolean } | null = null;
  frame.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !target) return;
    window.clearTimeout(saveTimer);
    drag = { x: event.clientX, y: event.clientY, start: { ...view }, corner: Boolean((event.target as HTMLElement).dataset.corner), moved: false };
    frame.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  frame.addEventListener('pointermove', (event) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return;
    if (!drag.moved) begin();
    drag.moved = true;
    const box = gizmo.getBoundingClientRect();
    if (drag.corner) {
      // The corner follows the pointer; the center stays where it is while it can.
      const halfW = Math.abs(event.clientX - (box.left + drag.start.x * box.width)) / box.width;
      const halfH = Math.abs(event.clientY - (box.top + drag.start.y * box.height)) / box.height;
      view = clamped({ ...drag.start, zoom: 1 / (2 * Math.max(halfW, halfH, 0.001)) });
    } else {
      view = clamped({ ...drag.start, x: drag.start.x + (event.clientX - drag.x) / box.width, y: drag.start.y + (event.clientY - drag.y) / box.height });
    }
    frame.classList.add('dragging');
    draw();
  });
  const finish = (event: PointerEvent) => {
    if (!drag) return;
    const done = drag;
    drag = null;
    frame.classList.remove('dragging');
    if (frame.hasPointerCapture(event.pointerId)) frame.releasePointerCapture(event.pointerId);
    if (done.moved) return save();
    // A plain click goes to what is under the frame.
    if (event.type !== 'pointerup' || done.corner) return;
    const el = elementAtEvent(event);
    if (el) selectElement(el.id);
  };
  frame.addEventListener('pointerup', finish);
  frame.addEventListener('pointercancel', finish);

  frame.addEventListener(
    'wheel',
    (event) => {
      if (!target) return;
      event.preventDefault();
      begin();
      view = clamped({ ...view, zoom: view.zoom * Math.exp(-event.deltaY * 0.0015) });
      draw();
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(save, 350);
    },
    { passive: false },
  );
}
