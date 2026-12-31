/**
 * Manual editor on top of the canvas:
 * - click an element to select it, drag to move it, pull a handle to resize it
 * - Shift+click, or drag a box over an empty part, to select several; they move, copy, lock and
 *   are deleted together, are resized by a corner and turned as one, and can be lined up (toolbar.ts)
 * - a group (Ctrl+G) is picked as one; double-click picks a single element in it
 * - a dragged element sticks to the canvas, the margin and other elements (arrange.ts); Ctrl = not
 * - add Text/Rectangle/Circle; duplicate & delete from the quick action bar near the element
 * - element styles are handled by the contextual toolbar (toolbar.ts)
 * - "Connect": select an element, click the button, then click the target element -> connector
 * - Properties panel (right): position, size, color, and text of the selected element
 *   (layer order lives in the Layers panel, see layers.ts)
 * - keyboard: Delete = delete, Ctrl+D = duplicate, Ctrl+A = select all, arrows = nudge 1px
 *   (Shift = 10px), Esc = deselect
 *
 * While dragging, changes are only previewed locally; once released they are
 * sent to the server (POST /api/canvas), which validates them with the same rules
 * as the agent tools. The agent and the user edit the same canvas file.
 */
import {
  getState,
  holdUpdates,
  onCanvasChange,
  postAction,
  previewElements,
  rerender,
  svg,
  type CanvasElement,
  type CanvasState,
} from './canvas-view.ts';
import { around, arranged, guidesFor, snap, unitsOf, type Arrangement, type Box, type Guide } from './arrange.ts';
import { scaleBy, scaledTogether, turnedTogether } from './together.ts';
import { ICONS } from './diagram.ts';
import { canTurn, normalTurn, turnOf, turnPoint, turnTransform, turnedBox, unturned } from './turn.ts';
import { connectorLine, isNetworkKind } from './nodes.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Fingers are bigger than a cursor: on touch screens the handles are larger. */
const COARSE = window.matchMedia('(pointer: coarse)').matches;
const HANDLE_PX = 10; // handle size on screen
const HANDLE_PX_TOUCH = 16;
const MIN_SIZE = 10; // smallest element size (canvas px)

const stage = document.querySelector<HTMLElement>('#stage')!;
const hint = document.querySelector<HTMLElement>('#edit-hint')!;
const DEFAULT_HINT = hint.textContent ?? '';
const props = document.querySelector<HTMLElement>('#edit-props')!;
// Properties panel (right)
const propsEmpty = document.querySelector<HTMLElement>('#props-empty')!;
const propsBody = document.querySelector<HTMLElement>('#props-body')!;
const propType = document.querySelector<HTMLElement>('#prop-type')!;
const fillInput = document.querySelector<HTMLInputElement>('#edit-fill')!;
const fillHexInput = document.querySelector<HTMLInputElement>('#edit-fill-hex')!;
const textField = document.querySelector<HTMLElement>('#prop-text-field')!;
const textInput = document.querySelector<HTMLTextAreaElement>('#edit-text')!;
const turnField = document.querySelector<HTMLElement>('#prop-turn-field')!;
const turnInput = document.querySelector<HTMLInputElement>('#prop-turn')!;
const boxInputs = {
  x: document.querySelector<HTMLInputElement>('#prop-x')!,
  y: document.querySelector<HTMLInputElement>('#prop-y')!,
  width: document.querySelector<HTMLInputElement>('#prop-w')!,
  height: document.querySelector<HTMLInputElement>('#prop-h')!,
};
const colorField = document.querySelector<HTMLElement>('#prop-color-field')!;
const boxField = document.querySelector<HTMLElement>('#prop-box')!;
const pictureBtn = document.querySelector<HTMLButtonElement>('#prop-picture')!;
const connectBtn = document.querySelector<HTMLButtonElement>('#edit-connect')!;
const TYPE_LABEL: Record<CanvasElement['type'], string> = {
  rect: 'Rectangle',
  circle: 'Circle',
  triangle: 'Triangle',
  text: 'Text',
  line: 'Line',
  arrow: 'Arrow',
  image: 'Image',
  video: 'Video clip',
  table: 'Table',
  chart: 'Chart',
  diagram: 'Diagram',
  node: 'Item',
  connector: 'Connector',
  polygon: 'Shape',
};
const duplicateBtn = document.querySelector<HTMLButtonElement>('#edit-duplicate')!;
const deleteBtn = document.querySelector<HTMLButtonElement>('#edit-delete')!;
const lockBtn = document.querySelector<HTMLButtonElement>('#edit-lock')!;
const moreBtn = document.querySelector<HTMLButtonElement>('#edit-more')!;
const EMPTY_PROPS = propsEmpty.textContent ?? '';

/** Resize handles: hx/hy = the side being moved (-1 left/top, 1 right/bottom, 0 fixed). */
const HANDLES = [
  { hx: -1, hy: -1, cursor: 'nwse-resize' },
  { hx: 0, hy: -1, cursor: 'ns-resize' },
  { hx: 1, hy: -1, cursor: 'nesw-resize' },
  { hx: 1, hy: 0, cursor: 'ew-resize' },
  { hx: 1, hy: 1, cursor: 'nwse-resize' },
  { hx: 0, hy: 1, cursor: 'ns-resize' },
  { hx: -1, hy: 1, cursor: 'nesw-resize' },
  { hx: -1, hy: 0, cursor: 'ew-resize' },
] as const;
type Handle = (typeof HANDLES)[number];
/** Several elements keep their proportions, so they are resized by the corners only. */
const CORNERS = HANDLES.filter(({ hx, hy }) => hx !== 0 && hy !== 0);

/** The one selected element; null when nothing or more than one is selected. */
let selectedId: string | null = null;
/** The selected elements when there are two or more, otherwise empty. */
let many: string[] = [];
/** "Select more" is on (for fingers, which have no Shift): a tap adds an element or takes it out. */
let adding = false;
/** Temporary values of the selected element not yet sent to the server (drag / typing). */
let draft: CanvasElement | null = null;
interface Drag {
  handle: Handle | null;
  /** Being turned: the angle from its middle to where the pointer took hold, less its own. */
  turnFrom?: number;
  /** Several are resized or turned as one: the box around them when it started, and the angle now. */
  frame?: Box;
  turnedBy?: number;
  startX: number;
  startY: number;
  /** The elements being moved, as they were; the one being resized. */
  origs: CanvasElement[];
  moved: boolean;
  /** What the press selects if it turns out to be a click on something already selected. */
  onClick: (() => void) | null;
  /** When it started: a long press opens the menu (touch.ts) and changes nothing. */
  since: number;
}
let drag: Drag | null = null;
/** The elements of a drag at their temporary places, when several are moved. */
let drafts: CanvasElement[] = [];
/** Lines the dragged element has stuck to. */
let guides: Guide[] = [];
/** A box being dragged over an empty part of the canvas; `base` = what stays selected with it. */
let marquee: { startX: number; startY: number; x: number; y: number; moved: boolean; base: string[]; under: string | null; since: number } | null = null;

/** How close (px on screen) an edge has to come to a line to stick to it. */
const SNAP_PX = COARSE ? 8 : 6;
const LONG_PRESS_MS = 450;

// ---------- Util ----------

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), Math.max(min, max));

function activeElements(state: CanvasState | null = getState()): CanvasElement[] {
  return state?.slides[state.activeSlide - 1]?.elements ?? [];
}

/** The selected element as the server has it (no draft). */
function selectedElement(): CanvasElement | null {
  return activeElements().find((e) => e.id === selectedId) ?? null;
}

/** All selected elements, bottom to top. */
function selectedElements(): CanvasElement[] {
  const ids = getSelectedIds();
  return activeElements().filter((e) => ids.includes(e.id));
}

/** The ids of all elements in the same group as `el`; its own when it is in none. */
const groupOf = (el: CanvasElement): string[] => (el.group ? activeElements().filter((e) => e.group === el.group).map((e) => e.id) : [el.id]);

/** What a click on `el` picks: its group, or only `el` when an element of that group was picked by itself. */
function pickOf(el: CanvasElement): string[] {
  const now = selectedElement();
  return now?.group && now.group === el.group ? [el.id] : groupOf(el);
}

/** The selection is one whole group. */
export function isGroup(): boolean {
  const picked = selectedElements();
  return picked.length > 1 && Boolean(picked[0]!.group) && groupOf(picked[0]!).length === picked.length && picked.every((el) => el.group === picked[0]!.group);
}

const canMove = (el: CanvasElement): boolean => el.type !== 'connector' && !el.locked;

/** It fills the canvas: a background. Dragging on it draws a selection box, as on an empty part. */
function covers(el: CanvasElement, state: CanvasState): boolean {
  return el.x <= 0 && el.y <= 0 && el.x + el.width >= state.width && el.y + el.height >= state.height;
}

/** What a selection box and Ctrl+A pick: not backgrounds, finishing layers, locked elements or connectors. */
const pickable = (state: CanvasState): CanvasElement[] => activeElements(state).filter((el) => canMove(el) && !el.effect && !covers(el, state));

/** Pointer position in canvas coordinates (native px, not screen px). */
function toCanvasPoint(event: PointerEvent | MouseEvent): { x: number; y: number } {
  const matrix = svg.getScreenCTM();
  if (!matrix) return { x: 0, y: 0 };
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  return { x: point.x, y: point.y };
}

/** How many canvas px per 1 screen px (the canvas is displayed scaled down). */
function unitsPerPixel(): number {
  const matrix = svg.getScreenCTM();
  return matrix && matrix.a > 0 ? 1 / matrix.a : 1;
}

/** Distance from point (px, py) to the line segment (x1,y1)-(x2,y2). */
function distanceToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - (x1 + dx * t), py - (y1 + dy * t));
}

function hits(el: CanvasElement, x: number, y: number, list: CanvasElement[]): boolean {
  if (el.type === 'connector') {
    // A connector is selected by clicking near its line, not inside its box.
    const line = connectorLine(el, list);
    if (!line) return false;
    const reach = el.strokeWidth / 2 + 6 * unitsPerPixel();
    return distanceToSegment(x, y, line.x1, line.y1, line.x2, line.y2) <= reach;
  }
  ({ x, y } = unturned(el, x, y));
  if (x < el.x || y < el.y || x > el.x + el.width || y > el.y + el.height) return false;
  if (el.type !== 'circle') return true;
  const dx = (x - (el.x + el.width / 2)) / (el.width / 2);
  const dy = (y - (el.y + el.height / 2)) / (el.height / 2);
  return dx * dx + dy * dy <= 1;
}

/** The topmost element at that point (last element = topmost). */
function elementAt(x: number, y: number): CanvasElement | null {
  const list = activeElements();
  // Connectors are thin and often covered by large boxes, so they are checked first.
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]!.type === 'connector' && hits(list[i]!, x, y, list)) return list[i]!;
  }
  // Finishing layers (a vignette or grain covers the whole slide) are not picked by a click, or
  // nothing under them could be; they are selected in the Layers panel.
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]!.type !== 'connector' && !list[i]!.effect && hits(list[i]!, x, y, list)) return list[i]!;
  }
  return null;
}

/** The active slide's elements with the draft (if any) replacing its server version. */
function elementsWithDraft(): CanvasElement[] {
  const changed = new Map((draft ? [draft] : drafts).map((el) => [el.id, el]));
  if (changed.size === 0) return activeElements();
  const list = activeElements();
  return list.map((el) => {
    const now = changed.get(el.id);
    if (now) return now;
    // Its shadow and corner marks travel with an element, as they will when it is saved.
    const owner = el.effect ? changed.get(el.from) : undefined;
    const before = owner && list.find((e) => e.id === owner.id);
    return owner && before ? { ...el, x: el.x + owner.x - before.x, y: el.y + owner.y - before.y } : el;
  });
}

/** The box around the element as it is seen on screen; for a connector = its line's bounding box. */
function visualBox(el: CanvasElement): Box {
  if (el.type !== 'connector') return turnedBox(el);
  const line = connectorLine(el, elementsWithDraft());
  if (!line) return el;
  return {
    x: Math.min(line.x1, line.x2),
    y: Math.min(line.y1, line.y2),
    width: Math.abs(line.x2 - line.x1),
    height: Math.abs(line.y2 - line.y1),
  };
}

/** Handle size on screen: larger for fingers, unless the element is too small to fit them. */
function handlePx(box: Box): number {
  return COARSE && Math.min(box.width, box.height) / unitsPerPixel() >= HANDLE_PX_TOUCH * 4 ? HANDLE_PX_TOUCH : HANDLE_PX;
}

function handleAt(box: CanvasElement, x: number, y: number, handles: readonly Handle[] = HANDLES): Handle | null {
  ({ x, y } = unturned(box, x, y));
  // The hit area is wider than the handle, but on a small element it leaves the middle free to drag it.
  const short = Math.min(box.width, box.height) / unitsPerPixel();
  const slack = COARSE ? clamp(short / 6, 3, 14) : 3;
  const reach = (handlePx(box) / 2 + slack) * unitsPerPixel();
  for (const handle of handles) {
    const hx = box.x + (box.width * (handle.hx + 1)) / 2;
    const hy = box.y + (box.height * (handle.hy + 1)) / 2;
    if (Math.abs(x - hx) <= reach && Math.abs(y - hy) <= reach) return handle;
  }
  return null;
}

/** Turning sticks to the eighths of a circle when this close to one (degrees); with Shift it goes in steps. */
const TURN_SNAP = 3;
const TURN_STEP = 15;

/**
 * Where the round handle that turns an element is: a little off the middle of a side, the first one
 * where it is on the canvas, or else inside the element.
 */
function turnHandle(el: CanvasElement): { x: number; y: number; from: { x: number; y: number }; r: number } {
  const state = getState();
  const unit = unitsPerPixel();
  const r = (COARSE ? 11 : 6) * unit;
  const off = (COARSE ? 34 : 22) * unit;
  const [cx, cy] = [el.x + el.width / 2, el.y + el.height / 2];
  const place = (hx: number, hy: number, out: number) => {
    const at = (away: number) => turnPoint(cx + hx * (el.width / 2 + away), cy + hy * (el.height / 2 + away), turnOf(el), cx, cy);
    return { ...at(out), from: at(0), r };
  };
  const spots = ([[0, 1], [1, 0], [-1, 0], [0, -1]] as const).map(([hx, hy]) => place(hx, hy, off));
  return spots.find(({ x, y }) => state && x >= r && y >= r && x <= state.width - r && y <= state.height - r) ?? place(0, 1, -off);
}

function onTurnHandle(el: CanvasElement, x: number, y: number): boolean {
  if (!canTurn(el)) return false;
  const spot = turnHandle(el);
  return Math.hypot(x - spot.x, y - spot.y) <= spot.r + (COARSE ? 8 : 4) * unitsPerPixel();
}

const angleTo = (el: Box, x: number, y: number) => (Math.atan2(y - (el.y + el.height / 2), x - (el.x + el.width / 2)) * 180) / Math.PI;

/** The box around several selected elements as one element, to pull and turn them by; null if one of them must stay as it is. */
function frameOf(elements: CanvasElement[]): CanvasElement | null {
  const own = elements.filter((el) => el.type !== 'connector');
  if (own.length < 2 || own.some((el) => !canMove(el) || el.effect)) return null;
  return { ...own[0]!, id: '', type: own.every(canTurn) ? 'rect' : 'video', rotation: 0, ...around(own.map(visualBox)) };
}

/** Convert any CSS color (name, rgb(), #abc) to #rrggbb for <input type="color">. */
const colorProbe = document.createElement('canvas').getContext('2d');
function toHex(color: string): string {
  if (!colorProbe) return '#000000';
  colorProbe.fillStyle = '#000000';
  colorProbe.fillStyle = color;
  const value = colorProbe.fillStyle;
  if (value.startsWith('#')) return value.slice(0, 7);
  const parts = value.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0];
  return '#' + parts.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('');
}

// ---------- Selection overlay ----------

/** Place the quick action bar above the selected element (or below it if it doesn't fit). */
function placeQuickActions(box: Box): void {
  const matrix = svg.getScreenCTM();
  if (!matrix) return;
  const area = stage.getBoundingClientRect();
  const top = new DOMPoint(box.x + box.width / 2, box.y).matrixTransform(matrix);
  const bottom = new DOMPoint(box.x + box.width / 2, box.y + box.height).matrixTransform(matrix);
  const barHeight = 36;
  let y = top.y - area.top - barHeight - 12;
  if (y < 4) y = bottom.y - area.top + 12;
  y = clamp(y, 4, area.height - barHeight - 4);
  // The bar is centered on this point: keep all of it inside the stage.
  const half = props.offsetWidth / 2 + 4;
  props.style.left = `${clamp(top.x - area.left, half, Math.max(half, area.width - half))}px`;
  props.style.top = `${y}px`;
}

const ACCENT = '#2f6bff';
const GUIDE = '#ff3d8b';

function overlayNode(name: 'rect' | 'line' | 'circle' | 'text', attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

/** What marks one selected element: a dashed box, or its line and both ends for a connector. */
function outline(el: CanvasElement, unit: number): SVGElement[] {
  if (el.type !== 'connector') {
    const { x, y, width, height } = el;
    return [
      overlayNode('rect', {
        x, y, width, height,
        transform: turnTransform(el, turnOf(el)),
        fill: 'none',
        stroke: el.locked ? '#8a8f98' : ACCENT,
        'stroke-width': 1.5 * unit,
        'stroke-dasharray': `${5 * unit} ${3 * unit}`,
      }),
    ];
  }
  const line = connectorLine(el, elementsWithDraft());
  if (!line) return [];
  return [
    overlayNode('line', { ...line, stroke: ACCENT, 'stroke-opacity': 0.45, 'stroke-width': el.strokeWidth + 6 * unit, 'stroke-linecap': 'round' }),
    ...[[line.x1, line.y1] as const, [line.x2, line.y2] as const].map(([cx, cy]) =>
      overlayNode('circle', { cx, cy, r: 5 * unit, fill: '#ffffff', stroke: ACCENT, 'stroke-width': 1.5 * unit }),
    ),
  ];
}

function drawOverlay(): void {
  svg.querySelector('[data-overlay]')?.remove();
  const ids = getSelectedIds();
  const selected = elementsWithDraft().filter((el) => ids.includes(el.id));
  if (selected.length === 0 && !marquee?.moved) return;

  const unit = unitsPerPixel();
  const group = document.createElementNS(SVG_NS, 'g');
  group.setAttribute('data-overlay', '');
  group.setAttribute('pointer-events', 'none'); // hit-testing is done by hand
  group.append(...selected.flatMap((el) => outline(el, unit)));

  if (selected.length > 0) placeQuickActions(around(selected.map(visualBox)));
  let frame: CanvasElement | null = null;
  if (selected.length > 1) {
    frame = frameOf(selected);
    // While they are being turned, the box turns with them.
    if (frame && drag?.frame && drag.turnedBy !== undefined) frame = { ...frame, ...drag.frame, rotation: drag.turnedBy };
    const { x, y, width, height } = frame ?? around(selected.map(visualBox));
    group.append(overlayNode('rect', { x, y, width, height, transform: frame ? turnTransform(frame, turnOf(frame)) : '', fill: 'none', stroke: ACCENT, 'stroke-width': unit, 'data-frame': '' }));
  }
  const only = frame ?? selected[0];
  if ((frame || selected.length === 1) && only && canMove(only)) {
    // A locked element has no handles: it cannot be resized.
    const size = handlePx(only) * unit;
    for (const handle of frame ? CORNERS : HANDLES) {
      group.append(
        overlayNode('rect', {
          x: only.x + (only.width * (handle.hx + 1)) / 2 - size / 2,
          y: only.y + (only.height * (handle.hy + 1)) / 2 - size / 2,
          width: size,
          height: size,
          transform: turnTransform(only, turnOf(only)),
          fill: '#ffffff',
          stroke: ACCENT,
          'stroke-width': 1.5 * unit,
        }),
      );
    }
    if (canTurn(only)) {
      const { x, y, from, r } = turnHandle(only);
      group.append(
        overlayNode('line', { x1: from.x, y1: from.y, x2: x, y2: y, stroke: ACCENT, 'stroke-width': 1.5 * unit }),
        overlayNode('circle', { cx: x, cy: y, r, fill: '#ffffff', stroke: ACCENT, 'stroke-width': 1.5 * unit, 'data-turn-handle': '' }),
      );
      if (drag?.moved && drag.turnFrom !== undefined) {
        const label = overlayNode('text', { x: x + (x - from.x) * 1.1, y: y + (y - from.y) * 1.1, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': 14 * unit, 'font-family': 'sans-serif', 'font-weight': 700, fill: ACCENT, stroke: '#ffffff', 'stroke-width': 4 * unit, 'paint-order': 'stroke' });
        label.textContent = `${Math.round(turnOf(only))}°`;
        group.append(label);
      }
    }
  }
  for (const { axis, at, from, to, margin } of guides) {
    const ends = axis === 'x' ? { x1: at, x2: at, y1: from, y2: to } : { x1: from, x2: to, y1: at, y2: at };
    group.append(overlayNode('line', { ...ends, 'data-guide': axis, stroke: GUIDE, 'stroke-width': unit, ...(margin ? { 'stroke-dasharray': `${4 * unit} ${4 * unit}` } : {}) }));
  }
  if (marquee?.moved) {
    group.append(overlayNode('rect', { ...marqueeBox(marquee), 'data-marquee': '', fill: ACCENT, 'fill-opacity': 0.1, stroke: ACCENT, 'stroke-width': unit }));
  }
  svg.append(group);
}

/** Show the draft (if any) in the main SVG, then draw the overlay. */
function showDraft(): void {
  if (draft || drafts.length > 0) previewElements(elementsWithDraft());
  drawOverlay();
}

/** While dragging, the numbers in the Properties panel follow along. */
function showDragDraft(): void {
  showDraft();
  syncPanel();
}

// ---------- Properties bar ----------

function syncPanel(): void {
  const el = draft ?? selectedElement();
  const several = many.length > 0;
  props.hidden = !el && !several; // quick action bar (duplicate, delete)
  hint.hidden = (!!el || several) && !connectFrom;
  propsEmpty.textContent = isGroup()
    ? `A group of ${many.length}. It moves, resizes and turns as one. Double-click an element in it to change only that one.`
    : several
      ? `${many.length} elements selected. Line them up, or make them a group, with the buttons above the canvas.`
      : EMPTY_PROPS;
  moreBtn.setAttribute('aria-pressed', String(adding));
  propsBody.hidden = !el;
  propsEmpty.hidden = !!el;
  propType.textContent = el ? TYPE_LABEL[el.type] : '';
  for (const listener of syncListeners) listener(el);
  if (several) {
    const picked = selectedElements();
    connectBtn.hidden = true;
    duplicateBtn.hidden = false;
    lockBtn.hidden = false;
    syncLock(picked.filter((e) => e.type !== 'connector').every((e) => e.locked));
    deleteBtn.disabled = picked.every((e) => e.locked);
  }
  if (!el) return;

  // Text: a text element's content, a flowchart/network item's label, or a connector's label.
  textField.hidden = !['text', 'node', 'connector'].includes(el.type);
  const isConnector = el.type === 'connector';
  boxField.hidden = isConnector; // a connector's position follows the elements it connects
  connectBtn.hidden = isConnector;
  duplicateBtn.hidden = isConnector;
  lockBtn.hidden = isConnector;
  const locked = Boolean(el.locked);
  syncLock(locked);
  deleteBtn.disabled = locked;
  for (const input of Object.values(boxInputs)) input.disabled = locked;
  turnInput.disabled = locked;
  turnField.hidden = !canTurn(el);
  pictureBtn.hidden = !takesPicture(el);
  pictureBtn.textContent = el.type === 'image' ? 'Replace picture…' : 'Put a picture in it…';
  colorField.hidden = el.type === 'image' || el.type === 'video'; // pictures have no fill color
  renderPalette();
  // Don't overwrite a field the user is typing in.
  const idle = (input: HTMLElement) => document.activeElement !== input;
  if (idle(fillInput)) fillInput.value = toHex(el.fill);
  if (idle(fillHexInput)) {
    fillHexInput.value = el.fill;
    fillHexInput.removeAttribute('aria-invalid');
  }
  if (idle(textInput)) textInput.value = el.text;
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    if (idle(boxInputs[key])) boxInputs[key].value = String(Math.round(el[key] * 100) / 100);
  }
  if (idle(turnInput)) turnInput.value = String(turnOf(el));
}

function syncLock(locked: boolean): void {
  lockBtn.setAttribute('aria-pressed', String(locked));
  lockBtn.title = locked ? 'Unlock' : 'Lock in place';
  lockBtn.setAttribute('aria-label', lockBtn.title);
}

// ---------- API for the contextual toolbar (toolbar.ts) ----------

const syncListeners = new Set<(el: CanvasElement | null) => void>();

/** Called whenever the selected element (or its values) changes; null when nothing is selected. */
export function onEditorSync(listener: (el: CanvasElement | null) => void): void {
  syncListeners.add(listener);
}

/** The selected element, including unsaved changes. */
export function getSelected(): CanvasElement | null {
  return draft ?? selectedElement();
}

/** Change the selected element with a live preview; saved after a short pause (for sliders/colors). */
export function editSelected(patch: Partial<CanvasElement>): void {
  editField(patch);
}

/** Change the selected element and save right away (for buttons). */
export async function commitSelected(patch: Partial<CanvasElement>): Promise<void> {
  await flushPending();
  const el = selectedElement();
  if (!el) return;
  await commit(el.id, patch);
  syncPanel();
}

/** Design system color buttons in the Properties panel; rebuilt only when the palette changes. */
const palette = document.querySelector<HTMLElement>('#prop-palette')!;
const PALETTE_LABELS = { primary: 'Primary', secondary: 'Secondary', accent: 'Accent', text: 'Text', background: 'Background' } as const;
let paletteKey = '';
function renderPalette(): void {
  const colors = getState()?.designSystem?.colors;
  const key = JSON.stringify(colors ?? null);
  if (key === paletteKey) return;
  paletteKey = key;
  palette.replaceChildren(
    ...(colors ? (Object.keys(PALETTE_LABELS) as (keyof typeof PALETTE_LABELS)[]) : []).map((name) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.style.background = colors![name];
      button.title = `${PALETTE_LABELS[name]} (${colors![name]})`;
      button.setAttribute('aria-label', `Use ${PALETTE_LABELS[name]} color`);
      button.addEventListener('click', () => void commitSelected({ fill: colors![name] }));
      return button;
    }),
  );
}

/** Ask for the right panel to be opened (the panel is managed by layers.ts). */
function openPanel(): void {
  document.dispatchEvent(new CustomEvent('mini-canvas:open-panel'));
}

/** An element at another angle; one that is upright again is put back inside the canvas. */
function atTurn(el: CanvasElement, degrees: number, state: CanvasState): CanvasElement {
  const rotation = normalTurn(degrees);
  return { ...el, rotation, ...(rotation === 0 && turnOf(el) !== 0 ? roundBox(moved({ ...el, rotation: 0 }, 0, 0, state)) : {}) };
}

const placeOf = ({ x, y, width, height, rotation }: CanvasElement) => ({ x, y, width, height, ...(rotation === undefined ? {} : { rotation }) });

async function applyTurn(): Promise<void> {
  const el = selectedElement();
  const state = getState();
  const value = Number(turnInput.value);
  if (!el || !state || turnInput.value.trim() === '' || !Number.isFinite(value)) return syncPanel();
  await flushPending();
  await commit(el.id, placeOf(atTurn(el, value, state)));
  const saved = selectedElement();
  if (saved) turnInput.value = String(turnOf(saved));
  syncPanel();
}

/** Apply the number from the X/Y/Width/Height fields, clamped to stay inside the canvas. */
async function applyBoxInput(key: keyof typeof boxInputs): Promise<void> {
  const el = selectedElement();
  const state = getState();
  const value = Number(boxInputs[key].value);
  if (!el || !state || boxInputs[key].value.trim() === '' || !Number.isFinite(value)) return syncPanel();

  await flushPending();
  let box: Box = { x: el.x, y: el.y, width: el.width, height: el.height };
  if (turnOf(el) !== 0) {
    if (key === 'width' || key === 'height') box[key] = clamp(value, MIN_SIZE, Math.max(state.width, state.height));
    else box[key] = value;
    box = moved({ ...el, ...box }, 0, 0, state);
  } else {
    if (key === 'x') box.x = clamp(value, 0, state.width - box.width);
    if (key === 'y') box.y = clamp(value, 0, state.height - box.height);
    if (key === 'width') box.width = clamp(value, MIN_SIZE, state.width - Math.max(box.x, 0));
    if (key === 'height') box.height = clamp(value, MIN_SIZE, state.height - Math.max(box.y, 0));
  }
  await commit(el.id, box);
  // Show the value that was actually saved (possibly clamped), even if the field still has focus.
  const saved = selectedElement();
  if (saved) boxInputs[key].value = String(Math.round(saved[key] * 100) / 100);
  syncPanel();
}

/** Free-text color field: accepts any valid CSS format (#hex, rgb(), color name). */
function applyFillText(): void {
  const value = fillHexInput.value.trim();
  if (!value || !CSS.supports('color', value)) {
    fillHexInput.setAttribute('aria-invalid', 'true');
    return;
  }
  fillHexInput.removeAttribute('aria-invalid');
  editField({ fill: value });
  fillInput.value = toHex(value);
}

// ---------- Selection (also used by the Layers panel) ----------

const selectionListeners = new Set<() => void>();

/** The selected element; null when nothing, or more than one, is selected. */
export function getSelectedId(): string | null {
  return selectedId;
}

/** Every selected element. */
export function getSelectedIds(): string[] {
  return selectedId ? [selectedId] : many;
}

/** Called when the selection changes. */
export function onSelectionChange(listener: () => void): void {
  selectionListeners.add(listener);
}

export function selectElement(id: string | null): void {
  select(id);
}

/** Add an element to the selection, or take it out if it is in it. */
export function toggleSelected(...these: string[]): void {
  const ids = getSelectedIds();
  selectAll(these.every((id) => ids.includes(id)) ? ids.filter((id) => !these.includes(id)) : [...new Set([...ids, ...these])]);
}

/** Select what a click on `el` picks, unless it is selected already. */
export function pickElement(el: CanvasElement): void {
  if (!getSelectedIds().includes(el.id)) selectAll(pickOf(el));
}

const select = (id: string | null): void => selectAll(id ? [id] : []);

/** Select exactly these elements. */
export function selectAll(ids: string[]): void {
  const before = getSelectedIds();
  const changed = ids.length !== before.length || ids.some((id) => !before.includes(id));
  if (changed) void flushPending();
  selectedId = ids.length === 1 ? ids[0]! : null;
  many = ids.length > 1 ? [...ids] : [];
  if (ids.length === 0) adding = false;
  draft = null;
  drafts = [];
  drawOverlay();
  syncPanel();
  if (changed) for (const listener of selectionListeners) listener();
}

// ---------- Save to the server ----------

async function commit(id: string, patch: Partial<CanvasElement>): Promise<void> {
  const state = await postAction({ action: 'update_element', id, patch });
  if (!state) rerender(); // rejected by the server -> back to the last valid state
}

/** Save new places (or other values) of several elements in one step. */
async function commitMany(changes: { id: string; patch: Partial<CanvasElement> }[]): Promise<void> {
  if (changes.length === 0) return;
  const state = await postAction({ action: 'update_elements', changes });
  if (!state) rerender();
}

/**
 * Changes from the color/text fields are sent after a short pause (not on every keystroke).
 * While waiting, polling is held so the preview isn't overwritten.
 */
let pending: { id: string; patch: Partial<CanvasElement>; timer: number } | null = null;

export async function flushPending(): Promise<void> {
  if (!pending) return;
  const { id, patch, timer } = pending;
  pending = null;
  window.clearTimeout(timer);
  await commit(id, patch);
  draft = null;
  holdUpdates(false);
  drawOverlay();
  syncPanel();
}

function editField(patch: Partial<CanvasElement>): void {
  const base = draft ?? selectedElement();
  if (!base) return;
  draft = { ...base, ...patch };
  showDraft();

  if (pending) window.clearTimeout(pending.timer);
  else holdUpdates(true);
  pending = {
    id: base.id,
    patch: { ...pending?.patch, ...patch },
    timer: window.setTimeout(() => void flushPending(), 300),
  };
}

// ---------- Drag: move & resize ----------

function resized(orig: Box, handle: Handle, dx: number, dy: number, state: CanvasState): Box {
  let left = orig.x;
  let top = orig.y;
  let right = orig.x + orig.width;
  let bottom = orig.y + orig.height;
  // The dragged side is limited by the canvas edge and the minimum size.
  if (handle.hx === -1) left = clamp(left + dx, 0, right - MIN_SIZE);
  if (handle.hx === 1) right = clamp(right + dx, left + MIN_SIZE, state.width);
  if (handle.hy === -1) top = clamp(top + dy, 0, bottom - MIN_SIZE);
  if (handle.hy === 1) bottom = clamp(bottom + dy, top + MIN_SIZE, state.height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Resize a turned element: the pointer is followed along its own sides, and the opposite side stays where it is. */
function resizedTurned(orig: CanvasElement, handle: Handle, dx: number, dy: number, state: CanvasState): Box {
  const turn = turnOf(orig);
  const by = turnPoint(dx, dy, -turn);
  const longest = Math.max(state.width, state.height);
  const width = Math.round(clamp(orig.width + handle.hx * by.x, MIN_SIZE, longest));
  const height = Math.round(clamp(orig.height + handle.hy * by.y, MIN_SIZE, longest));
  const shift = turnPoint((handle.hx * (width - orig.width)) / 2, (handle.hy * (height - orig.height)) / 2, turn);
  const box = { x: orig.x + (orig.width - width) / 2 + shift.x, y: orig.y + (orig.height - height) / 2 + shift.y, width, height };
  return { ...box, x: Math.round(box.x * 10) / 10, y: Math.round(box.y * 10) / 10 };
}

function moved(orig: Box & { type?: string; rotation?: number }, dx: number, dy: number, state: CanvasState): Box {
  if (turnOf(orig) !== 0) {
    // Its middle stays on the canvas (lib/canvas.ts, outOfBoundsReason).
    const { width, height } = orig;
    return { x: clamp(orig.x + dx, -width / 2, state.width - width / 2), y: clamp(orig.y + dy, -height / 2, state.height - height / 2), width, height };
  }
  // An element that (after a conversion without fitting) is larger than the canvas is shrunk first.
  const width = Math.min(orig.width, state.width);
  const height = Math.min(orig.height, state.height);
  return {
    x: clamp(orig.x + dx, 0, state.width - width),
    y: clamp(orig.y + dy, 0, state.height - height),
    width,
    height,
  };
}

const roundBox = (box: Box): Box => ({
  x: Math.round(box.x),
  y: Math.round(box.y),
  width: Math.round(box.width),
  height: Math.round(box.height),
});

// ---------- "Connect" mode ----------

/** Id of the source element while waiting for the user to click the target; null = not in this mode. */
let connectFrom: string | null = null;

function setConnectMode(fromId: string | null): void {
  connectFrom = fromId;
  connectBtn.setAttribute('aria-pressed', String(Boolean(fromId)));
  stage.classList.toggle('connecting', Boolean(fromId));
  hint.textContent = fromId ? 'Click the target element to connect (Esc to cancel)' : DEFAULT_HINT;
  syncPanel();
}

/** Create a connector from the source element to `target`, then select it. */
async function connectTo(target: CanvasElement): Promise<void> {
  const state = getState();
  const from = activeElements().find((e) => e.id === connectFrom);
  setConnectMode(null);
  if (!state || !from || from.id === target.id) return;

  const short = Math.min(state.width, state.height);
  const centers = [from, target].map((e) => [e.x + e.width / 2, e.y + e.height / 2] as const);
  // Network cables have no arrow; everything else (flowchart flow, plain shapes) gets an arrowhead.
  const network = [from, target].some((e) => e.type === 'node' && isNetworkKind(e.kind));
  await insertElement({
    type: 'connector',
    from: from.id,
    to: target.id,
    arrow: !network,
    strokeWidth: Math.max(2, Math.round(short * 0.005)),
    fill: state.designSystem?.colors.text ?? contrastingTextColor(state),
    // The box is only a formality (the line's position is computed from both elements).
    ...roundBox({
      x: Math.min(centers[0]![0], centers[1]![0]),
      y: Math.min(centers[0]![1], centers[1]![1]),
      width: Math.max(1, Math.abs(centers[0]![0] - centers[1]![0])),
      height: Math.max(1, Math.abs(centers[0]![1] - centers[1]![1])),
    }),
    ...(state.designSystem ? { fontFamily: state.designSystem.fontFamily } : {}),
  });
}

/** Pressing the canvas leaves the field that was being typed in (the chat, a number), so keys go to the canvas. */
function leaveField(): void {
  const field = document.activeElement;
  if (field instanceof HTMLElement && field.matches('input, textarea, select')) field.blur();
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return;
  leaveField();
  const { x, y } = toCanvasPoint(event);

  if (connectFrom) {
    // Connect mode: clicking another element = target; clicking empty space = cancel.
    const target = activeElements()
      .filter((e) => e.type !== 'connector' && e.id !== connectFrom)
      .reverse()
      .find((e) => hits(e, x, y, []));
    event.preventDefault();
    if (target) void connectTo(target);
    else setConnectMode(null);
    return;
  }

  const state = getState();
  if (!state) return;
  const current = selectedElement();
  const more = event.shiftKey || adding;
  const frame = many.length > 0 && !more ? frameOf(selectedElements()) : null;
  const resizable = frame ?? (current && canMove(current) ? current : null);
  const turning = resizable !== null && onTurnHandle(resizable, x, y);
  const handle = resizable && !turning ? handleAt(resizable, x, y, frame ? CORNERS : HANDLES) : null;
  if (frame && (handle || turning)) {
    void flushPending();
    const { x: fx, y: fy, width, height } = frame;
    const origs = selectedElements().filter((el) => el.type !== 'connector');
    drag = { handle, frame: { x: fx, y: fy, width, height }, ...(turning ? { turnFrom: angleTo(frame, x, y) } : {}), startX: x, startY: y, origs, moved: false, onClick: null, since: performance.now() };
    svg.setPointerCapture(event.pointerId);
    holdUpdates(true);
    event.preventDefault();
    return;
  }
  const target = handle || turning ? resizable : elementAt(x, y);

  // An empty part, or a background: a box to select with, unless it stays a click.
  if (!handle && !turning && (!target || covers(target, state))) return startMarquee(event, more ? getSelectedIds() : [], more ? null : (target?.id ?? null));
  if (!target) return;

  // A click on one of the selected elements changes the selection only once it is let go without
  // dragging, so that all of them can be dragged by any of them.
  let onClick: (() => void) | null = null;
  if (!getSelectedIds().includes(target.id)) {
    if (more) toggleSelected(...groupOf(target));
    else selectAll(pickOf(target));
  } else if (more && !handle && !turning) onClick = () => toggleSelected(...groupOf(target));
  else if (many.length > 0) onClick = () => selectAll(groupOf(target));

  void flushPending();
  // A connector can't be dragged: its position is set by the elements it connects.
  // A locked element is selected (to unlock or style it) but stays where it is.
  const origs = handle || turning ? [target] : canMove(target) ? selectedElements().filter(canMove) : [];
  drag = { handle, ...(turning ? { turnFrom: angleTo(target, x, y) - turnOf(target) } : {}), startX: x, startY: y, origs, moved: false, onClick, since: performance.now() };
  svg.setPointerCapture(event.pointerId);
  holdUpdates(true);
  event.preventDefault();
}

// ---------- Selection box ----------

function startMarquee(event: PointerEvent, base: string[], under: string | null): void {
  const { x, y } = toCanvasPoint(event);
  marquee = { startX: x, startY: y, x, y, moved: false, base, under, since: performance.now() };
  svg.setPointerCapture(event.pointerId);
  event.preventDefault();
}

const marqueeBox = (m: { startX: number; startY: number; x: number; y: number }): Box => ({
  x: Math.min(m.startX, m.x),
  y: Math.min(m.startY, m.y),
  width: Math.abs(m.x - m.startX),
  height: Math.abs(m.y - m.startY),
});

/** Everything the box touches is selected while it is being drawn. */
function dragMarquee(x: number, y: number, state: CanvasState): void {
  if (!marquee) return;
  if (!marquee.moved && Math.hypot(x - marquee.startX, y - marquee.startY) < 3 * unitsPerPixel()) return;
  Object.assign(marquee, { x, y, moved: true });
  const box = marqueeBox(marquee);
  const touched = pickable(state).filter((el) => {
    const seen = visualBox(el);
    return seen.x < box.x + box.width && seen.x + seen.width > box.x && seen.y < box.y + box.height && seen.y + seen.height > box.y;
  });
  selectAll([...new Set([...marquee.base, ...touched.flatMap(groupOf)])]);
}

function endMarquee(): void {
  const done = marquee;
  marquee = null;
  // A plain click: select the background under it, or nothing. With Shift the selection stays.
  if (done && !done.moved && !(done.base.length > 0 && done.under === null)) select(done.under);
  drawOverlay();
}

function onPointerMove(event: PointerEvent): void {
  const { x, y } = toCanvasPoint(event);
  const state = getState();

  if (marquee && state) return dragMarquee(x, y, state);
  if (!drag || !state) {
    // Not dragging: match the cursor to whatever is under it.
    if (connectFrom) {
      svg.style.cursor = 'crosshair';
      return;
    }
    const frame = many.length > 0 ? frameOf(selectedElements()) : null;
    const current = frame ?? selectedElement();
    if (current && canMove(current) && onTurnHandle(current, x, y)) {
      svg.style.cursor = 'grab';
      return;
    }
    const pulled = current && canMove(current) ? handleAt(current, x, y, frame ? CORNERS : HANDLES) : null;
    // The arrows of the cursor turn with the element, in eighths.
    const handle = pulled && current ? HANDLES[(HANDLES.indexOf(pulled) + Math.round(turnOf(current) / 45) + 8) % 8]! : null;
    const under = elementAt(x, y);
    svg.style.cursor = handle ? handle.cursor : !under || (state && covers(under, state)) ? 'default' : under.type === 'connector' || under.locked ? 'pointer' : 'move';
    return;
  }

  const dx = x - drag.startX;
  const dy = y - drag.startY;
  // Ignore small jitters so a plain click isn't treated as a drag.
  if (!drag.moved && Math.hypot(dx, dy) < 3 * unitsPerPixel()) return;
  drag.moved = true;
  if (drag.origs.length === 0) return;

  const { handle, origs } = drag;
  // Ctrl (or Cmd) held: the element goes exactly where the pointer does.
  const reach = event.ctrlKey || event.metaKey ? 0 : SNAP_PX * unitsPerPixel();
  const ids = new Set(origs.map((el) => el.id));
  const [first] = origs;
  if (drag.turnFrom !== undefined) {
    svg.style.cursor = 'grabbing';
    let angle = angleTo(drag.frame ?? first!, x, y) - drag.turnFrom;
    const eighth = Math.round(angle / 45) * 45;
    if (event.shiftKey) angle = Math.round(angle / TURN_STEP) * TURN_STEP;
    else if (reach > 0 && Math.abs(angle - eighth) <= TURN_SNAP) angle = eighth;
    if (drag.frame) {
      drag.turnedBy = normalTurn(Math.round(angle));
      const turned = turnedTogether(origs, drag.frame, drag.turnedBy);
      // Near an edge they are pushed back onto the canvas together.
      const by = allowedShift(turned, { dx: 0, dy: 0 }, state);
      drafts = turned.map((el) => ({ ...el, x: el.x + by.dx, y: el.y + by.dy }));
      return showDragDraft();
    }
    draft = atTurn(first!, Math.round(angle), state);
    return showDragDraft();
  }
  if (handle && drag.frame) {
    const { x: fx, y: fy, width, height } = drag.frame;
    const [ax, ay] = [handle.hx > 0 ? fx : fx + width, handle.hy > 0 ? fy : fy + height];
    drafts = scaledTogether(origs, scaleBy(drag.frame, handle, dx, dy, state), ax, ay, state);
    return showDragDraft();
  }
  if (handle && turnOf(first!) !== 0) {
    draft = { ...first!, ...resizedTurned(first!, handle, dx, dy, state) };
    return showDragDraft();
  }
  const others = activeElements().filter((el) => !ids.has(el.id) && !el.effect && el.type !== 'connector' && !covers(el, state)).map(visualBox);
  if (origs.some((el) => turnOf(el) !== 0)) return dragTurned(origs, others, dx, dy, state, reach);
  const start = around(origs);
  const free = handle ? resized(start, handle, dx, dy, state) : moved(start, dx, dy, state);
  const pull = reach > 0 ? snap(free, others, state, reach, handle ?? undefined) : { dx: 0, dy: 0 };
  const box = roundBox(handle ? resized(free, handle, pull.dx, pull.dy, state) : moved(free, pull.dx, pull.dy, state));
  guides = reach > 0 ? guidesFor(box, others, state, handle ?? undefined) : [];
  if (origs.length === 1) draft = { ...origs[0]!, ...box };
  else drafts = origs.map((el) => ({ ...el, x: el.x + box.x - start.x, y: el.y + box.y - start.y }));
  showDragDraft();
}

/** As far as all of the elements can go of a way to move them together. */
const allowedShift = (elements: CanvasElement[], by: { dx: number; dy: number }, state: CanvasState) =>
  elements.reduce((far, el) => {
    const to = moved(el, far.dx, far.dy, state);
    return { dx: to.x - el.x, dy: to.y - el.y };
  }, by);

/** Move elements of which some are turned: they stick to the guides by the box around what is seen. */
function dragTurned(origs: CanvasElement[], others: Box[], dx: number, dy: number, state: CanvasState, reach: number): void {
  const seen = around(origs.map(visualBox));
  const shifted = (by: { dx: number; dy: number }) => ({ ...seen, x: seen.x + by.dx, y: seen.y + by.dy });
  let by = allowedShift(origs, { dx, dy }, state);
  if (reach > 0) {
    const pull = snap(shifted(by), others, state, reach);
    by = allowedShift(origs, { dx: by.dx + pull.dx, dy: by.dy + pull.dy }, state);
  }
  const placed = origs.map((el) => ({ ...el, x: Math.round((el.x + by.dx) * 10) / 10, y: Math.round((el.y + by.dy) * 10) / 10 }));
  guides = reach > 0 ? guidesFor(shifted(by), others, state) : [];
  if (placed.length === 1) draft = placed[0]!;
  else drafts = placed;
  showDragDraft();
}

/** Drop a drag in progress without changing the element (a second finger came down). */
export function cancelDrag(): void {
  if (marquee) {
    marquee = null;
    drawOverlay();
  }
  if (!drag) return;
  drag = null;
  draft = null;
  drafts = [];
  guides = [];
  holdUpdates(false);
  rerender();
}

/** Open the text field of the selected element. */
export function editText(): void {
  if (selectedElement()?.type !== 'text') return;
  openPanel();
  textInput.focus();
  textInput.select();
}

/** The fields of an element that are not what they were. */
function changesOf(before: CanvasElement, after: CanvasElement): Partial<CanvasElement> {
  const keys = (Object.keys(after) as (keyof CanvasElement)[]).filter((key) => JSON.stringify(after[key]) !== JSON.stringify(before[key]));
  return Object.fromEntries(keys.map((key) => [key, after[key]]));
}

async function onPointerUp(event: PointerEvent): Promise<void> {
  if (marquee) return endMarquee();
  if (!drag) return;
  const finished = drag;
  drag = null;
  if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);

  guides = [];
  if (finished.moved && draft) {
    await commit(draft.id, placeOf(draft));
  } else if (finished.moved && drafts.length > 0) {
    await commitMany(finished.frame ? drafts.map((el, i) => ({ id: el.id, patch: changesOf(finished.origs[i]!, el) })) : drafts.map(({ id, x, y }) => ({ id, patch: { x, y } })));
  } else if (!finished.moved && performance.now() - finished.since < LONG_PRESS_MS) finished.onClick?.();
  draft = null;
  drafts = [];
  holdUpdates(false);
  drawOverlay();
  syncPanel();
}

// ---------- Add / delete / layers ----------

/** A text color that contrasts with the slide background (first full rect), so new text is visible. */
function contrastingTextColor(state: CanvasState): string {
  const bg = activeElements(state).find(
    (e) => e.type === 'rect' && e.x <= 0 && e.y <= 0 && e.width >= state.width && e.height >= state.height,
  );
  const hex = toHex(bg?.fill ?? '#ffffff');
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const luminance = (0.299 * r! + 0.587 * g! + 0.114 * b!) / 255;
  return luminance < 0.5 ? '#ffffff' : '#111827';
}

/** Font size of the text presets, relative to the canvas's shortest side. */
const TEXT_PRESETS: Record<string, { size: number; text: string; bold: boolean }> = {
  h1: { size: 0.15, text: 'Heading 1', bold: true },
  h2: { size: 0.12, text: 'Heading 2', bold: true },
  h3: { size: 0.095, text: 'Heading 3', bold: true },
  h4: { size: 0.075, text: 'Heading 4', bold: true },
  h5: { size: 0.06, text: 'Heading 5', bold: true },
  h6: { size: 0.048, text: 'Heading 6', bold: true },
  body: { size: 0.042, text: 'Body text', bold: false },
};

/** Send a new element to the active slide, then select the result. */
async function insertElement(element: Partial<CanvasElement> & Pick<CanvasElement, 'type'>): Promise<CanvasElement | null> {
  const state = getState();
  if (!state) return null;
  const before = new Set(activeElements(state).map((e) => e.id));
  const next = await postAction({ action: 'add_element', element });
  const created = activeElements(next).find((e) => !before.has(e.id)) ?? null;
  if (created) select(created.id);
  return created;
}

/** Add an uploaded image: its original ratio is kept, fitted within 60% of the canvas, centered. */
export async function addImageElement(src: string, naturalWidth: number, naturalHeight: number): Promise<void> {
  const state = getState();
  if (!state || !naturalWidth || !naturalHeight) return;
  const scale = Math.min((state.width * 0.6) / naturalWidth, (state.height * 0.6) / naturalHeight);
  const width = naturalWidth * scale;
  const height = naturalHeight * scale;
  await insertElement({
    type: 'image',
    src,
    ...roundBox({ x: (state.width - width) / 2, y: (state.height - height) / 2, width, height }),
  });
}

/**
 * An uploaded image as the slide's background: it covers the whole canvas (cropped to its ratio)
 * and goes right above the slide's background color (a canvas-sized rectangle at the bottom), or
 * to the bottom if there is none.
 */
export async function addImageBackground(src: string): Promise<void> {
  const state = getState();
  if (!state) return;
  const created = await insertElement({ type: 'image', src, x: 0, y: 0, width: state.width, height: state.height });
  if (!created) return;
  const first = activeElements(getState() ?? state)[0];
  const backdrop = first && first.id !== created.id && first.type === 'rect' && first.x <= 0 && first.y <= 0 && first.width >= state.width && first.height >= state.height;
  await postAction({ action: 'move_element', id: created.id, index: backdrop ? 1 : 0 });
}

/**
 * Add an element from the left menu. `preset` picks the variant:
 * rect -> "rounded"; polygon -> its shape; line -> "dashed"; arrow -> "both"; node -> its kind;
 * chart -> "bar" | "line" | "pie" | "donut"; diagram -> "flowchart" | "network";
 * text -> "h1".."h6" | "body".
 */
async function addElement(type: CanvasElement['type'], preset = ''): Promise<void> {
  const state = getState();
  if (!state) return;
  const { width: W, height: H } = state;
  const short = Math.min(W, H);
  // New elements follow the design's design system; without one the default colors are used.
  const ds = state.designSystem;
  const ink = ds?.colors.text ?? contrastingTextColor(state); // text/line color

  // Initial size is proportional to the canvas, placed in the center.
  let width = W * 0.3;
  let height = H * 0.2;
  let fill = ds?.colors.primary ?? '#3b82f6';
  const extra: Partial<CanvasElement> = ds ? { fontFamily: ds.fontFamily } : {};

  if (type === 'rect') {
    if (preset === 'rounded') extra.radius = Math.round(short * 0.04);
  } else if (type === 'circle') {
    width = height = short * 0.25;
    fill = ds?.colors.accent ?? '#f59e0b';
  } else if (type === 'triangle') {
    width = height = short * 0.25;
    fill = ds?.colors.secondary ?? '#10b981';
  } else if (type === 'polygon') {
    // Other filled shapes; `preset` = the shape.
    extra.shape = (preset || 'diamond') as CanvasElement['shape'];
    width = height = short * 0.25;
    if (extra.shape === 'callout') [width, height] = [short * 0.4, short * 0.28];
    if (extra.shape === 'cursor') [width, height] = [short * 0.05, short * 0.06];
    fill = extra.shape === 'cursor' ? '#111111' : (extra.shape === 'star' || extra.shape === 'heart' ? ds?.colors.accent : ds?.colors.secondary) ?? '#8b5cf6';
  } else if (type === 'line' || type === 'arrow') {
    // Short box = horizontal line; tall enough for the arrowhead and easy to click.
    extra.strokeWidth = Math.max(3, Math.round(short * 0.008));
    [width, height, fill] = [W * 0.4, Math.max(24, extra.strokeWidth * 5), ink];
    extra.direction = 'right';
    if (preset === 'dashed') extra.dashed = true;
    if (preset === 'both') extra.bothEnds = true;
  } else if (type === 'table') {
    [width, height, fill] = [W * 0.7, short * 0.36, ink];
    extra.cells = [
      ['Column 1', 'Column 2', 'Column 3'],
      ['Cell', 'Cell', 'Cell'],
      ['Cell', 'Cell', 'Cell'],
    ];
  } else if (type === 'node') {
    // Flowchart item / network device; `preset` = its kind.
    const kind = preset as CanvasElement['kind'];
    const labels: Record<string, string> = {
      terminator: 'Start',
      process: 'Process',
      decision: 'Decision?',
      data: 'Data',
      internet: 'Internet',
      router: 'Router',
      switch: 'Switch',
      firewall: 'Firewall',
      server: 'Server',
      database: 'Database',
      pc: 'PC',
      document: 'Document',
      subprocess: 'Subprocess',
      junction: '',
      wifi: 'Wi-Fi',
      laptop: 'Laptop',
      printer: 'Printer',
      smartphone: 'Smartphone',
    };
    // General icons (check, location, ...) get no default label.
    extra.kind = kind;
    extra.text = labels[kind] ?? '';
    fill = ink;
    if (kind === 'junction') width = height = short * 0.1;
    else if (!(kind in labels)) width = height = short * 0.14;
    else if (isNetworkKind(kind)) [width, height] = [short * 0.2, short * 0.24];
    else if (kind === 'decision') [width, height] = [short * 0.36, short * 0.22];
    else [width, height] = [short * 0.34, short * 0.14];
  } else if (type === 'diagram') {
    // A starter example that can be edited right away in the Properties panel.
    [width, height, fill] = [W * 0.8, H * 0.8, ink];
    if (preset === 'network') {
      extra.diagramType = 'network';
      extra.nodes = [
        { id: 'n1', label: 'Internet', kind: 'internet' },
        { id: 'n2', label: 'Firewall', kind: 'firewall' },
        { id: 'n3', label: 'Router', kind: 'router' },
        { id: 'n4', label: 'Switch', kind: 'switch' },
        { id: 'n5', label: 'Server', kind: 'server' },
        { id: 'n6', label: 'PC 1', kind: 'pc' },
        { id: 'n7', label: 'PC 2', kind: 'pc' },
      ];
      extra.edges = [
        { from: 'n1', to: 'n2', label: '' },
        { from: 'n2', to: 'n3', label: '' },
        { from: 'n3', to: 'n4', label: '' },
        { from: 'n4', to: 'n5', label: '' },
        { from: 'n4', to: 'n6', label: '' },
        { from: 'n4', to: 'n7', label: '' },
      ];
    } else {
      extra.diagramType = 'flowchart';
      extra.nodes = [
        { id: 'n1', label: 'Start', kind: 'terminator' },
        { id: 'n2', label: 'Process', kind: 'process' },
        { id: 'n3', label: 'Correct?', kind: 'decision' },
        { id: 'n4', label: 'Continue', kind: 'process' },
        { id: 'n5', label: 'Fix', kind: 'process' },
        { id: 'n6', label: 'End', kind: 'terminator' },
      ];
      extra.edges = [
        { from: 'n1', to: 'n2', label: '' },
        { from: 'n2', to: 'n3', label: '' },
        { from: 'n3', to: 'n4', label: 'Yes' },
        { from: 'n3', to: 'n5', label: 'No' },
        { from: 'n4', to: 'n6', label: '' },
        { from: 'n5', to: 'n6', label: '' },
      ];
    }
    extra.direction = 'down';
  } else if (type === 'chart') {
    const pie = preset === 'pie' || preset === 'donut';
    [width, height] = pie ? [W * 0.6, short * 0.45] : [W * 0.6, short * 0.55];
    extra.chartType = pie ? (preset as 'pie' | 'donut') : preset === 'line' ? 'line' : 'bar';
    extra.data = [
      { label: 'A', value: 40 },
      { label: 'B', value: 65 },
      { label: 'C', value: 30 },
      { label: 'D', value: 80 },
    ];
  } else {
    // The box height sets the font size (see the renderer).
    const chosen = TEXT_PRESETS[preset] ?? TEXT_PRESETS.h3!;
    [width, height, fill] = [W * 0.7, short * chosen.size, ink];
    extra.text = chosen.text;
    extra.bold = chosen.bold;
  }

  // Flowchart/network items are usually added one after another: shift a little each time
  // so they don't stack exactly in the center and are easy to drag one by one.
  const stacked = type === 'node' ? activeElements(state).filter((e) => e.type === 'node').length % 6 : 0;
  const offset = stacked * short * 0.04;
  const created = await insertElement({
    type,
    ...roundBox({
      x: clamp((W - width) / 2 + offset, 0, W - width),
      y: clamp((H - height) / 2 + offset, 0, H - height),
      width,
      height,
    }),
    fill,
    ...extra,
  });
  if (created?.type === 'text') {
    openPanel();
    textInput.focus();
    textInput.select();
  }
}

export async function deleteSelected(): Promise<void> {
  const ids = selectedElements().filter((el) => !el.locked).map((el) => el.id);
  if (ids.length === 0) return;
  await flushPending();
  select(null);
  await postAction({ action: 'delete_elements', ids });
}

/**
 * Line up the selected elements with each other, or give them equal gaps; what is inside a selected
 * card moves with it. Locked ones stay, and are lined up with.
 */
export async function arrangeSelected(how: Arrangement): Promise<void> {
  await flushPending();
  const picked = selectedElements().filter((el) => el.type !== 'connector');
  const free = picked.filter(canMove);
  const spread = how.startsWith('spread');
  // The elements of a group stay together, unless that group is all that is selected.
  const blobs = isGroup() ? free.map((el) => [el]) : [...new Set(free.map((el) => free.find((e) => e.group && e.group === el.group) ?? el))].map((head) => (head.group ? free.filter((el) => el.group === head.group) : [head]));
  const seen = blobs.map((blob) => around(blob.map(visualBox)));
  const units = unitsOf(seen);
  const outer = units.map(([first]) => seen[first!]!);
  const at = arranged(outer, how, spread ? undefined : around(picked.map(visualBox)));
  await commitMany(
    units.flatMap((unit, u) => {
      const [dx, dy] = [at[u]!.x - outer[u]!.x, at[u]!.y - outer[u]!.y];
      return dx === 0 && dy === 0 ? [] : unit.flatMap((i) => blobs[i]!.map((el) => ({ id: el.id, patch: { x: el.x + dx, y: el.y + dy } })));
    }),
  );
}

/** Move up/down one layer (used by the Layers panel). */
export async function reorderSelected(direction: 'forward' | 'backward'): Promise<void> {
  if (!selectedId) return;
  await flushPending();
  await postAction({ action: 'reorder_element', id: selectedId, direction });
}

/** Move the selected element to the very front or the very back. */
export async function restackSelected(to: 'front' | 'back'): Promise<void> {
  if (!selectedId) return;
  await flushPending();
  await postAction({ action: 'move_element', id: selectedId, index: to === 'front' ? activeElements().length - 1 : 0 });
}

/** Lock the selected elements in place, or unlock them when they all are. */
export async function toggleLock(): Promise<void> {
  await flushPending();
  const picked = selectedElements().filter((el) => el.type !== 'connector');
  if (picked.length === 0) return;
  const locked = !picked.every((el) => el.locked);
  await commitMany(picked.map(({ id }) => ({ id, patch: { locked } })));
  drawOverlay();
  syncPanel();
}

/** Make the selected elements a group, or take the selected group apart. */
export async function toggleGroup(): Promise<void> {
  await flushPending();
  const picked = selectedElements().filter((el) => el.type !== 'connector');
  if (picked.length < 2) return;
  adding = false; // the choosing is done
  const group = isGroup() ? '' : `gr_${Math.random().toString(36).slice(2, 10)}`;
  await commitMany(picked.map(({ id }) => ({ id, patch: { group } })));
  drawOverlay();
  syncPanel();
}

/** Show the picture `src` in element `id`, where it is: its place, size, motion and effects stay. */
export async function replacePicture(id: string, src: string): Promise<void> {
  await flushPending();
  await commit(id, { type: 'image', src });
  syncPanel();
}

/** Whether a picture can take the place of what is in this element: a picture, or a panel. */
export function takesPicture(el: CanvasElement | null): el is CanvasElement {
  const state = getState();
  return Boolean(el && state && !el.effect && !el.locked && (el.type === 'image' || (el.type === 'rect' && !covers(el, state))));
}

/** The topmost element under the pointer, or null. */
export function elementAtEvent(event: MouseEvent): CanvasElement | null {
  const { x, y } = toCanvasPoint(event);
  return elementAt(x, y);
}

// ---------- Copy and paste ----------
//
// The copied elements are kept in localStorage, so they can be pasted on another slide, in another
// design, or in another tab.

const CLIPBOARD_KEY = 'mini-canvas:clipboard';

interface Clip {
  elements: CanvasElement[];
}

function readClip(): Clip | null {
  try {
    const clip = JSON.parse(localStorage.getItem(CLIPBOARD_KEY) ?? 'null') as (Partial<Clip> & { element?: CanvasElement }) | null;
    // A tab opened before several could be copied stored a single `element`.
    const elements = clip?.elements ?? (clip?.element ? [clip.element] : []);
    return elements.length > 0 && elements.every((el) => el?.type) ? { elements } : null;
  } catch {
    return null;
  }
}

export function hasClipboard(): boolean {
  return readClip() !== null;
}

/** The selected elements with what belongs to them: lines between two of them, their glow and shadow. */
function selectionToCopy(): CanvasElement[] {
  const ids = getSelectedIds();
  return activeElements().filter(
    (el) =>
      ids.includes(el.id) ||
      (el.type === 'connector' && ids.includes(el.from) && ids.includes(el.to)) ||
      ((el.effect === 'glow' || el.effect === 'shadow') && ids.includes(el.from)),
  );
}

/** What decides where copies go: not their lines and shadows, unless there is nothing else. */
const placed = (elements: CanvasElement[]): CanvasElement[] => {
  const own = elements.filter((el) => el.type !== 'connector' && !(el.effect && el.from));
  return own.length > 0 ? own : elements;
};

/** Add copies to the active slide, shifted, and select them. */
async function insertCopies(elements: CanvasElement[], dx: number, dy: number): Promise<void> {
  const state = getState();
  if (!state) return;
  const own = placed(elements);
  const copies = elements
    .map((el) => (el.type === 'connector' ? el : { ...el, locked: false, ...(own.includes(el) ? roundBox({ ...el, x: el.x + dx, y: el.y + dy }) : { x: el.x + dx, y: el.y + dy }) }))
    // A shadow that would stick out of the canvas is left out.
    .filter((el) => own.length === elements.length || !el.effect || !el.from || (el.x >= 0 && el.y >= 0 && el.x + el.width <= state.width && el.y + el.height <= state.height));
  const before = new Set(activeElements(state).map((e) => e.id));
  const next = await postAction({ action: 'add_elements', elements: copies });
  if (next) selectAll(placed(activeElements(next).filter((e) => !before.has(e.id))).map((e) => e.id));
}

/** Copy the selected elements. Returns false if there is nothing to copy. */
export function copySelected(): boolean {
  const elements = selectionToCopy();
  if (elements.length === 0) return false;
  try {
    localStorage.setItem(CLIPBOARD_KEY, JSON.stringify({ elements } satisfies Clip));
    return true;
  } catch {
    return false; // storage full / unavailable
  }
}

/** Paste the copied elements on the active slide, then select them. */
export async function pasteClipboard(): Promise<void> {
  const clip = readClip();
  const state = getState();
  if (!clip || !state) return;
  await flushPending();
  const list = activeElements();
  const known = new Set([...list, ...clip.elements].map((e) => e.id));
  if (clip.elements.some((el) => el.type === 'connector' && !(known.has(el.from) && known.has(el.to)))) {
    window.alert('A connector can only be pasted on the slide that has the two elements it connects.');
    return;
  }
  // On a slide that already has something at that exact spot, step aside so the copies are seen.
  const own = placed(clip.elements);
  const first = own[0]!;
  if (own.some((el) => turnOf(el) !== 0)) {
    let by = allowedShift(own, { dx: 0, dy: 0 }, state);
    for (let i = 0; i < 12 && list.some((e) => Math.abs(e.x - first.x - by.dx) < 1 && Math.abs(e.y - first.y - by.dy) < 1); i++) by = allowedShift(own, { dx: by.dx + 24, dy: by.dy + 24 }, state);
    return insertCopies(clip.elements, by.dx, by.dy);
  }
  const start = around(own);
  let box = moved(start, 0, 0, state);
  const taken = () => list.some((e) => e.x === Math.round(first.x + box.x - start.x) && e.y === Math.round(first.y + box.y - start.y));
  for (let i = 0; i < 12 && taken(); i++) {
    const next = moved(box, 24, 24, state);
    if (next.x === box.x && next.y === box.y) break; // against the canvas edge
    box = next;
  }
  // Copied from a larger canvas: a single element is made to fit, as when it is dragged.
  const fits = own.length > 1 ? clip.elements : clip.elements.map((el) => (el === first ? { ...el, width: box.width, height: box.height } : el));
  await insertCopies(fits, box.x - start.x, box.y - start.y);
}

/** Copy the selected elements, slightly offset, then select the copies. */
export async function duplicateSelected(): Promise<void> {
  await flushPending();
  const elements = selectionToCopy();
  const state = getState();
  if (elements.length === 0 || !state) return;
  if (elements.some((el) => turnOf(el) !== 0)) {
    const by = allowedShift(placed(elements), { dx: 24, dy: 24 }, state);
    return insertCopies(elements, by.dx, by.dy);
  }
  const start = around(placed(elements));
  const box = moved(start, 24, 24, state);
  await insertCopies(elements, box.x - start.x, box.y - start.y);
}

async function nudge(dx: number, dy: number): Promise<void> {
  const state = getState();
  const free = selectedElements().filter(canMove);
  if (free.length === 0 || !state) return;
  if (free.some((el) => turnOf(el) !== 0)) {
    const by = allowedShift(free, { dx, dy }, state);
    return commitMany(free.map((el) => ({ id: el.id, patch: { x: el.x + by.dx, y: el.y + by.dy } })));
  }
  const start = around(free);
  const box = roundBox(moved(start, dx, dy, state));
  if (free.length === 1) return commit(free[0]!.id, box);
  await commitMany(free.map((el) => ({ id: el.id, patch: { x: el.x + box.x - start.x, y: el.y + box.y - start.y } })));
}

function onKeyDown(event: KeyboardEvent): void {
  // Don't hijack keys while the user is typing in a field or a dialog is open.
  const target = event.target as HTMLElement | null;
  if (target?.closest('input, textarea, select, dialog, [contenteditable]')) return;
  // Esc/Delete while a toolbar popover is open belongs to that popover, not the selected element.
  if (document.querySelector(':popover-open')) return;
  if (connectFrom && event.key === 'Escape') return setConnectMode(null);
  if (event.altKey) return;
  const anySelected = getSelectedIds().length > 0;
  if (event.metaKey || event.ctrlKey) {
    const key = event.key.toLowerCase();
    if (key === 'v' && !event.shiftKey) {
      if (!hasClipboard()) return;
      event.preventDefault();
      void pasteClipboard();
    } else if (key === 'a' && !event.shiftKey) {
      const state = getState();
      event.preventDefault();
      if (state) selectAll(pickable(state).map((el) => el.id));
    } else if (key === 'c' && anySelected) {
      if (window.getSelection()?.toString()) return; // text on the page is being copied
      event.preventDefault();
      copySelected();
    } else if (key === 'd' && anySelected) {
      event.preventDefault(); // prevent the browser's default "bookmark page"
      void duplicateSelected();
    } else if (key === 'g' && anySelected) {
      event.preventDefault(); // "find next"
      if (isGroup() === event.shiftKey) void toggleGroup();
    }
    return;
  }
  if (!anySelected) return;

  const step = event.shiftKey ? 10 : 1;
  const arrows: Record<string, [number, number]> = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step],
    ArrowDown: [0, step],
  };
  const delta = arrows[event.key];
  if (delta) {
    event.preventDefault();
    void nudge(...delta);
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault();
    void deleteSelected();
  } else if (event.key === 'Escape') {
    select(null);
  }
}

export function initEditor(): void {
  svg.addEventListener('pointerdown', onPointerDown);
  svg.addEventListener('pointermove', onPointerMove);
  svg.addEventListener('pointerup', (e) => void onPointerUp(e));
  svg.addEventListener('pointercancel', (e) => void onPointerUp(e));
  // Double-clicking picks one element out of a group; double-clicking text opens its text field right away.
  svg.addEventListener('dblclick', (event) => {
    const el = elementAtEvent(event);
    if (el && many.length > 0 && groupOf(el).length > 1) select(el.id);
    editText();
  });
  // Clicking the empty area outside the canvas clears the selection.
  stage.addEventListener('pointerdown', (e) => {
    if (e.target !== stage || e.button !== 0) return;
    leaveField();
    startMarquee(e, e.shiftKey || adding ? getSelectedIds() : [], null);
  });
  document.addEventListener('keydown', onKeyDown);

  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-add]')) {
    button.addEventListener('click', () => {
      void addElement(button.dataset.add as CanvasElement['type'], button.dataset.preset);
    });
  }
  fillInput.addEventListener('input', () => {
    editField({ fill: fillInput.value });
    fillHexInput.value = fillInput.value;
  });
  fillHexInput.addEventListener('input', applyFillText);
  fillHexInput.addEventListener('blur', () => void flushPending().then(syncPanel));
  turnInput.addEventListener('change', () => void applyTurn());
  for (const key of Object.keys(boxInputs) as (keyof typeof boxInputs)[]) {
    boxInputs[key].addEventListener('change', () => void applyBoxInput(key));
  }
  textInput.addEventListener('input', () => editField({ text: textInput.value }));
  fillInput.addEventListener('change', () => void flushPending());
  textInput.addEventListener('blur', () => void flushPending());
  pictureBtn.addEventListener('click', () => document.dispatchEvent(new CustomEvent('mini-canvas:replace-picture')));
  duplicateBtn.addEventListener('click', () => void duplicateSelected());
  connectBtn.addEventListener('click', () => setConnectMode(connectFrom ? null : selectedId));
  // The network icon tiles use the same paths as the renderer.
  for (const path of document.querySelectorAll<SVGPathElement>('path[data-icon]')) {
    path.setAttribute('d', ICONS[path.dataset.icon!] ?? '');
  }
  deleteBtn.addEventListener('click', () => void deleteSelected());
  lockBtn.addEventListener('click', () => void toggleLock());
  moreBtn.addEventListener('click', () => {
    adding = !adding;
    syncPanel();
  });

  // Every re-render (polling, agent action, slide switch) removes the overlay -> draw it again.
  onCanvasChange(() => {
    // The selected element can disappear (deleted by the agent / slide switched).
    const left = selectedElements().map((el) => el.id);
    if (left.length < getSelectedIds().length) {
      if (selectedId) draft = null;
      selectAll(left);
    }
    showDraft();
    syncPanel();
  });
  // The handle size depends on the display scale.
  new ResizeObserver(drawOverlay).observe(svg);
  document.addEventListener('mini-canvas:view', drawOverlay);
}
