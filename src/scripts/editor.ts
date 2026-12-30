/**
 * Manual editor on top of the canvas:
 * - click an element to select it, drag to move it, pull a handle to resize it
 * - add Text/Rectangle/Circle; duplicate & delete from the quick action bar near the element
 * - element styles are handled by the contextual toolbar (toolbar.ts)
 * - "Connect": select an element, click the button, then click the target element -> connector
 * - Properties panel (right): position, size, color, and text of the selected element
 *   (layer order lives in the Layers panel, see layers.ts)
 * - keyboard: Delete = delete, Ctrl+D = duplicate, arrows = nudge 1px (Shift = 10px), Esc = deselect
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
import { ICONS } from './diagram.ts';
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
const boxInputs = {
  x: document.querySelector<HTMLInputElement>('#prop-x')!,
  y: document.querySelector<HTMLInputElement>('#prop-y')!,
  width: document.querySelector<HTMLInputElement>('#prop-w')!,
  height: document.querySelector<HTMLInputElement>('#prop-h')!,
};
const colorField = document.querySelector<HTMLElement>('#prop-color-field')!;
const boxField = document.querySelector<HTMLElement>('#prop-box')!;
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

type Box = Pick<CanvasElement, 'x' | 'y' | 'width' | 'height'>;

let selectedId: string | null = null;
/** Temporary values of the selected element not yet sent to the server (drag / typing). */
let draft: CanvasElement | null = null;
let drag: { handle: Handle | null; startX: number; startY: number; orig: CanvasElement; moved: boolean } | null =
  null;

// ---------- Util ----------

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), Math.max(min, max));

function activeElements(state: CanvasState | null = getState()): CanvasElement[] {
  return state?.slides[state.activeSlide - 1]?.elements ?? [];
}

/** The selected element as the server has it (no draft). */
function selectedElement(): CanvasElement | null {
  return activeElements().find((e) => e.id === selectedId) ?? null;
}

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
  const current = draft;
  return current ? activeElements().map((e) => (e.id === current.id ? current : e)) : activeElements();
}

/** The box that represents the element on screen; for a connector = its line's bounding box. */
function visualBox(el: CanvasElement): Box {
  if (el.type !== 'connector') return el;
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

function handleAt(box: Box, x: number, y: number): Handle | null {
  // The hit area is wider than the handle, but on a small element it leaves the middle free to drag it.
  const short = Math.min(box.width, box.height) / unitsPerPixel();
  const slack = COARSE ? clamp(short / 6, 3, 14) : 3;
  const reach = (handlePx(box) / 2 + slack) * unitsPerPixel();
  for (const handle of HANDLES) {
    const hx = box.x + (box.width * (handle.hx + 1)) / 2;
    const hy = box.y + (box.height * (handle.hy + 1)) / 2;
    if (Math.abs(x - hx) <= reach && Math.abs(y - hy) <= reach) return handle;
  }
  return null;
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

function drawOverlay(): void {
  svg.querySelector('[data-overlay]')?.remove();
  const selected = draft ?? selectedElement();
  if (!selected) return;
  placeQuickActions(visualBox(selected));

  const unit = unitsPerPixel();
  const group = document.createElementNS(SVG_NS, 'g');
  group.setAttribute('data-overlay', '');
  group.setAttribute('pointer-events', 'none'); // hit-testing is done by hand
  const set = (node: SVGElement, attrs: Record<string, string | number>) => {
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    return node;
  };

  if (selected.type === 'connector') {
    // Connector: highlight its line and mark both ends (no resize handles).
    const line = connectorLine(selected, elementsWithDraft());
    if (line) {
      group.append(
        set(document.createElementNS(SVG_NS, 'line'), {
          ...line,
          stroke: '#2f6bff',
          'stroke-opacity': 0.45,
          'stroke-width': selected.strokeWidth + 6 * unit,
          'stroke-linecap': 'round',
        }),
      );
      for (const [cx, cy] of [
        [line.x1, line.y1],
        [line.x2, line.y2],
      ]) {
        group.append(
          set(document.createElementNS(SVG_NS, 'circle'), {
            cx: cx!,
            cy: cy!,
            r: 5 * unit,
            fill: '#ffffff',
            stroke: '#2f6bff',
            'stroke-width': 1.5 * unit,
          }),
        );
      }
    }
    svg.append(group);
    return;
  }

  const box = selected;
  group.append(
    set(document.createElementNS(SVG_NS, 'rect'), {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      fill: 'none',
      stroke: box.locked ? '#8a8f98' : '#2f6bff',
      'stroke-width': 1.5 * unit,
      'stroke-dasharray': `${5 * unit} ${3 * unit}`,
    }),
  );
  const size = handlePx(box) * unit;
  // A locked element has no handles: it cannot be resized.
  for (const handle of box.locked ? [] : HANDLES) {
    group.append(
      set(document.createElementNS(SVG_NS, 'rect'), {
        x: box.x + (box.width * (handle.hx + 1)) / 2 - size / 2,
        y: box.y + (box.height * (handle.hy + 1)) / 2 - size / 2,
        width: size,
        height: size,
        fill: '#ffffff',
        stroke: '#2f6bff',
        'stroke-width': 1.5 * unit,
      }),
    );
  }
  svg.append(group);
}

/** Show the draft (if any) in the main SVG, then draw the overlay. */
function showDraft(): void {
  if (draft) {
    const current = draft;
    void current;
    previewElements(elementsWithDraft());
  }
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
  props.hidden = !el; // quick action bar (duplicate, delete)
  hint.hidden = !!el && !connectFrom;
  propsBody.hidden = !el;
  propsEmpty.hidden = !!el;
  propType.textContent = el ? TYPE_LABEL[el.type] : '';
  for (const listener of syncListeners) listener(el);
  if (!el) return;

  // Text: a text element's content, a flowchart/network item's label, or a connector's label.
  textField.hidden = !['text', 'node', 'connector'].includes(el.type);
  const isConnector = el.type === 'connector';
  boxField.hidden = isConnector; // a connector's position follows the elements it connects
  connectBtn.hidden = isConnector;
  duplicateBtn.hidden = isConnector;
  lockBtn.hidden = isConnector;
  const locked = Boolean(el.locked);
  lockBtn.setAttribute('aria-pressed', String(locked));
  lockBtn.title = locked ? 'Unlock' : 'Lock in place';
  lockBtn.setAttribute('aria-label', lockBtn.title);
  deleteBtn.disabled = locked;
  for (const input of Object.values(boxInputs)) input.disabled = locked;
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

/** Apply the number from the X/Y/Width/Height fields, clamped to stay inside the canvas. */
async function applyBoxInput(key: keyof typeof boxInputs): Promise<void> {
  const el = selectedElement();
  const state = getState();
  const value = Number(boxInputs[key].value);
  if (!el || !state || boxInputs[key].value.trim() === '' || !Number.isFinite(value)) return syncPanel();

  await flushPending();
  const box: Box = { x: el.x, y: el.y, width: el.width, height: el.height };
  if (key === 'x') box.x = clamp(value, 0, state.width - box.width);
  if (key === 'y') box.y = clamp(value, 0, state.height - box.height);
  if (key === 'width') box.width = clamp(value, MIN_SIZE, state.width - Math.max(box.x, 0));
  if (key === 'height') box.height = clamp(value, MIN_SIZE, state.height - Math.max(box.y, 0));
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

export function getSelectedId(): string | null {
  return selectedId;
}

/** Called when the selected element changes. */
export function onSelectionChange(listener: () => void): void {
  selectionListeners.add(listener);
}

export function selectElement(id: string | null): void {
  select(id);
}

function select(id: string | null): void {
  if (id !== selectedId) void flushPending();
  const changed = id !== selectedId;
  selectedId = id;
  draft = null;
  drawOverlay();
  syncPanel();
  if (changed) for (const listener of selectionListeners) listener();
}

// ---------- Save to the server ----------

async function commit(id: string, patch: Partial<CanvasElement>): Promise<void> {
  const state = await postAction({ action: 'update_element', id, patch });
  if (!state) rerender(); // rejected by the server -> back to the last valid state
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

function resized(orig: CanvasElement, handle: Handle, dx: number, dy: number, state: CanvasState): Box {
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

function moved(orig: CanvasElement, dx: number, dy: number, state: CanvasState): Box {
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

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return;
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

  const current = selectedElement();
  const resizable = current && current.type !== 'connector' && !current.locked ? current : null;
  const handle = resizable ? handleAt(resizable, x, y) : null;
  const target = handle ? resizable : elementAt(x, y);

  if (!target) return select(null);
  if (target.id !== selectedId) select(target.id);
  // A connector can't be dragged: its position is set by the elements it connects.
  // A locked element is selected (to unlock or style it) but stays where it is.
  if (target.type === 'connector' || target.locked) return;

  void flushPending();
  drag = { handle, startX: x, startY: y, orig: target, moved: false };
  svg.setPointerCapture(event.pointerId);
  holdUpdates(true);
  event.preventDefault();
}

function onPointerMove(event: PointerEvent): void {
  const { x, y } = toCanvasPoint(event);
  const state = getState();

  if (!drag || !state) {
    // Not dragging: match the cursor to whatever is under it.
    if (connectFrom) {
      svg.style.cursor = 'crosshair';
      return;
    }
    const current = selectedElement();
    const handle = current && current.type !== 'connector' && !current.locked ? handleAt(current, x, y) : null;
    const under = elementAt(x, y);
    svg.style.cursor = handle ? handle.cursor : !under ? 'default' : under.type === 'connector' || under.locked ? 'pointer' : 'move';
    return;
  }

  const dx = x - drag.startX;
  const dy = y - drag.startY;
  // Ignore small jitters so a plain click isn't treated as a drag.
  if (!drag.moved && Math.hypot(dx, dy) < 3 * unitsPerPixel()) return;
  drag.moved = true;

  const box = drag.handle ? resized(drag.orig, drag.handle, dx, dy, state) : moved(drag.orig, dx, dy, state);
  draft = { ...drag.orig, ...roundBox(box) };
  showDragDraft();
}

/** Drop a drag in progress without changing the element (a second finger came down). */
export function cancelDrag(): void {
  if (!drag) return;
  drag = null;
  draft = null;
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

async function onPointerUp(event: PointerEvent): Promise<void> {
  if (!drag) return;
  const finished = drag;
  drag = null;
  if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);

  if (finished.moved && draft) {
    const { x, y, width, height } = draft;
    await commit(finished.orig.id, { x, y, width, height });
  }
  draft = null;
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
  if (!selectedId || selectedElement()?.locked) return;
  const id = selectedId;
  await flushPending();
  select(null);
  await postAction({ action: 'delete_element', id });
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

/** Lock the selected element in place, or unlock it. */
export async function toggleLock(): Promise<void> {
  await flushPending();
  const el = selectedElement();
  if (!el || el.type === 'connector') return;
  await commit(el.id, { locked: !el.locked });
  drawOverlay();
  syncPanel();
}

/** The topmost element under the pointer, or null. */
export function elementAtEvent(event: MouseEvent): CanvasElement | null {
  const { x, y } = toCanvasPoint(event);
  return elementAt(x, y);
}

// ---------- Copy and paste ----------
//
// The copied element is kept in localStorage, so it can be pasted on another slide, in another
// design, or in another tab.

const CLIPBOARD_KEY = 'mini-canvas:clipboard';

interface Clip {
  element: CanvasElement;
  /** The slide it was copied from: pasting there again offsets the copy. */
  slideId: string;
}

function readClip(): Clip | null {
  try {
    const clip = JSON.parse(localStorage.getItem(CLIPBOARD_KEY) ?? 'null') as Clip | null;
    return clip?.element?.type ? clip : null;
  } catch {
    return null;
  }
}

export function hasClipboard(): boolean {
  return readClip() !== null;
}

/** Copy the selected element. Returns false if there is nothing to copy. */
export function copySelected(): boolean {
  const el = selectedElement();
  const state = getState();
  if (!el || !state) return false;
  try {
    const clip: Clip = { element: el, slideId: state.slides[state.activeSlide - 1]?.id ?? '' };
    localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(clip));
    return true;
  } catch {
    return false; // storage full / unavailable
  }
}

/** Paste the copied element on the active slide, then select it. */
export async function pasteClipboard(): Promise<void> {
  const clip = readClip();
  const state = getState();
  if (!clip || !state) return;
  await flushPending();
  const list = activeElements(state);
  const { id: _id, ...copy } = clip.element;
  if (copy.type === 'connector' && !(list.some((e) => e.id === copy.from) && list.some((e) => e.id === copy.to))) {
    window.alert('A connector can only be pasted on the slide that has the two elements it connects.');
    return;
  }
  // On a slide that already has something at that exact spot, step aside so the copy is seen.
  let box = moved(clip.element, 0, 0, state);
  for (let i = 0; i < 12 && list.some((e) => e.x === Math.round(box.x) && e.y === Math.round(box.y)); i++) {
    const next = moved({ ...clip.element, ...box }, 24, 24, state);
    if (next.x === box.x && next.y === box.y) break; // against the canvas edge
    box = next;
  }
  const before = new Set(list.map((e) => e.id));
  const next = await postAction({ action: 'add_element', element: { ...copy, ...roundBox(box), locked: false } });
  const created = activeElements(next).find((e) => !before.has(e.id));
  if (created) select(created.id);
}

/** Copy the selected element, slightly offset, then select the copy. */
export async function duplicateSelected(): Promise<void> {
  await flushPending();
  const el = selectedElement();
  const state = getState();
  if (!el || !state) return;
  const { id: _id, ...copy } = el;
  const box = roundBox(moved(el, 24, 24, state));
  const before = new Set(activeElements(state).map((e) => e.id));
  const next = await postAction({ action: 'add_element', element: { ...copy, ...box, locked: false } });
  const created = activeElements(next).find((e) => !before.has(e.id));
  if (created) select(created.id);
}

async function nudge(dx: number, dy: number): Promise<void> {
  const el = selectedElement();
  const state = getState();
  if (!el || !state || el.type === 'connector' || el.locked) return;
  const box = roundBox(moved(el, dx, dy, state));
  await commit(el.id, box);
}

function onKeyDown(event: KeyboardEvent): void {
  // Don't hijack keys while the user is typing in a field or a dialog is open.
  const target = event.target as HTMLElement | null;
  if (target?.closest('input, textarea, select, dialog, [contenteditable]')) return;
  // Esc/Delete while a toolbar popover is open belongs to that popover, not the selected element.
  if (document.querySelector(':popover-open')) return;
  if (connectFrom && event.key === 'Escape') return setConnectMode(null);
  if (event.altKey) return;
  if (event.metaKey || event.ctrlKey) {
    const key = event.key.toLowerCase();
    if (key === 'v' && !event.shiftKey) {
      if (!hasClipboard()) return;
      event.preventDefault();
      void pasteClipboard();
    } else if (key === 'c' && selectedId) {
      if (window.getSelection()?.toString()) return; // text on the page is being copied
      event.preventDefault();
      copySelected();
    } else if (key === 'd' && selectedId) {
      event.preventDefault(); // prevent the browser's default "bookmark page"
      void duplicateSelected();
    }
    return;
  }
  if (!selectedId) return;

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
  // Double-clicking text opens its text field right away.
  svg.addEventListener('dblclick', editText);
  // Clicking the empty area outside the canvas clears the selection.
  stage.addEventListener('pointerdown', (e) => {
    if (e.target === stage) select(null);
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
  for (const key of Object.keys(boxInputs) as (keyof typeof boxInputs)[]) {
    boxInputs[key].addEventListener('change', () => void applyBoxInput(key));
  }
  textInput.addEventListener('input', () => editField({ text: textInput.value }));
  fillInput.addEventListener('change', () => void flushPending());
  textInput.addEventListener('blur', () => void flushPending());
  duplicateBtn.addEventListener('click', () => void duplicateSelected());
  connectBtn.addEventListener('click', () => setConnectMode(connectFrom ? null : selectedId));
  // The network icon tiles use the same paths as the renderer.
  for (const path of document.querySelectorAll<SVGPathElement>('path[data-icon]')) {
    path.setAttribute('d', ICONS[path.dataset.icon!] ?? '');
  }
  deleteBtn.addEventListener('click', () => void deleteSelected());
  lockBtn.addEventListener('click', () => void toggleLock());

  // Every re-render (polling, agent action, slide switch) removes the overlay -> draw it again.
  onCanvasChange(() => {
    // The selected element can disappear (deleted by the agent / slide switched).
    if (selectedId && !selectedElement()) {
      selectedId = null;
      draft = null;
      for (const listener of selectionListeners) listener();
    }
    showDraft();
    syncPanel();
  });
  // The handle size depends on the display scale.
  new ResizeObserver(drawOverlay).observe(svg);
  document.addEventListener('mini-canvas:view', drawOverlay);
}
