/**
 * Standalone flowchart / network items (type "node") and the connecting
 * lines between elements (type "connector").
 *
 * A connector stores no coordinates: its line is computed from the positions of the
 * `from` and `to` elements every time it is drawn, so it follows when an element is moved.
 */
import { turnOf, turnPoint } from './turn.ts';
import { ICONS } from './diagram.ts';
import type { CanvasElement } from './render.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
type Attrs = Record<string, string | number>;

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function label(content: string, x: number, y: number, maxWidth: number, attrs: Attrs = {}): SVGTextElement {
  const node = el('text', {
    x,
    y,
    'text-anchor': 'middle',
    'dominant-baseline': 'central',
    'data-max-width': Math.max(1, maxWidth), // compressed by fitTexts() if too long
    ...attrs,
  });
  node.textContent = content;
  return node;
}

const FLOW_KINDS = new Set(['terminator', 'process', 'decision', 'data', 'document', 'subprocess', 'junction']);
/** true for icon-shaped items (network devices & general icons), false for flowchart shapes. */
export const isNetworkKind = (kind: string) => !FLOW_KINDS.has(kind);

// ---------- Node ----------

export function renderNode(node: CanvasElement, fontStack: string): SVGElement {
  const { x, y, width: w, height: h } = node;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const stroke = Math.max(1.5, Math.min(w, h) * 0.035);
  const rows = (node.text || '').split('\n');
  // "currentColor" is used for the outline, so one color attribute on the group is enough.
  const group = el('g', { fill: node.fill, color: node.fill, 'font-family': fontStack, 'font-weight': 600 });

  if (isNetworkKind(node.kind)) {
    // Icon in the upper part of the box, label below it.
    const font = Math.min(h * 0.16, w * 0.2);
    const labelH = node.text ? font * 1.3 * rows.length : 0;
    const size = Math.max(4, Math.min(w, h - labelH));
    const iconY = y + (h - labelH) / 2;
    group.append(
      el('path', {
        d: ICONS[node.kind] ?? ICONS.server!,
        transform: `translate(${cx} ${iconY}) scale(${size})`,
        'fill-opacity': 0.14,
        stroke: 'currentColor',
        'stroke-width': stroke / size, // divided by the scale so the line weight stays constant
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
      }),
    );
    if (node.text) {
      rows.forEach((row, i) => {
        group.append(label(row, cx, y + h - labelH + font * 1.3 * (i + 0.5), w, { 'font-size': font }));
      });
    }
    return group;
  }

  const style = { 'fill-opacity': 0.14, stroke: 'currentColor', 'stroke-width': stroke, 'stroke-linejoin': 'round' };
  let textWidth = w * 0.86;
  switch (node.kind) {
    case 'terminator':
      group.append(el('rect', { x, y, width: w, height: h, rx: Math.min(w, h) / 2, ...style }));
      break;
    case 'decision':
      group.append(el('polygon', { points: `${cx},${y} ${x + w},${cy} ${cx},${y + h} ${x},${cy}`, ...style }));
      textWidth = w * 0.56;
      break;
    case 'data': {
      const skew = Math.min(h * 0.35, w * 0.25);
      group.append(el('polygon', { points: `${x + skew},${y} ${x + w},${y} ${x + w - skew},${y + h} ${x},${y + h}`, ...style }));
      textWidth = w * 0.7;
      break;
    }
    case 'document': {
      // Wavy bottom edge.
      const base = y + h * 0.86;
      group.append(
        el('path', {
          d: `M${x},${y} H${x + w} V${base} Q${x + w * 0.75},${y + h * 0.66} ${cx},${base} T${x},${base} Z`,
          ...style,
        }),
      );
      break;
    }
    case 'subprocess': {
      // A box with double lines on the left and right.
      const inset = Math.min(w * 0.1, h * 0.25);
      group.append(
        el('rect', { x, y, width: w, height: h, ...style }),
        el('path', { d: `M${x + inset},${y} V${y + h} M${x + w - inset},${y} V${y + h}`, ...style, fill: 'none' }),
      );
      textWidth = w * 0.7;
      break;
    }
    case 'junction':
      group.append(el('ellipse', { cx, cy, rx: w / 2, ry: h / 2, ...style }));
      textWidth = w * 0.7;
      break;
    default:
      group.append(el('rect', { x, y, width: w, height: h, rx: Math.min(h * 0.12, 8), ...style }));
  }
  if (node.text) {
    const font = Math.min((h * 0.36) / Math.max(1, rows.length * 0.75), w * 0.14);
    rows.forEach((row, i) => {
      group.append(label(row, cx, cy + font * 1.2 * (i - (rows.length - 1) / 2), textWidth, { 'font-size': font }));
    });
  }
  return group;
}

// ---------- Connector ----------

/** The point on the element's edge in direction (dx, dy) from its center, following the element's shape. */
function edgePoint(target: CanvasElement, dx: number, dy: number, gap: number): [number, number] {
  const cx = target.x + target.width / 2;
  const cy = target.y + target.height / 2;
  const halfW = target.width / 2 + gap;
  const halfH = target.height / 2 + gap;
  // Worked out on the element as if it were upright, then turned with it.
  const turn = turnOf(target);
  ({ x: dx, y: dy } = turnPoint(dx, dy, -turn));
  let t: number;
  if (target.type === 'node' && target.kind === 'decision') {
    t = 1 / (Math.abs(dx) / halfW + Math.abs(dy) / halfH || 1); // diamond
  } else if (target.type === 'circle' || (target.type === 'node' && target.kind === 'junction')) {
    t = 1 / Math.hypot(dx / halfW, dy / halfH || 0) || 0; // ellipse
  } else {
    t = Math.min(dx ? halfW / Math.abs(dx) : Infinity, dy ? halfH / Math.abs(dy) : Infinity); // box
  }
  if (!Number.isFinite(t)) t = 0;
  const edge = turnPoint(dx * t, dy * t, turn);
  return [cx + edge.x, cy + edge.y];
}

/**
 * The endpoints of a connector's line, or null if one of its elements
 * is missing / the two overlap.
 */
export function connectorLine(
  connector: CanvasElement,
  elements: CanvasElement[],
): { x1: number; y1: number; x2: number; y2: number } | null {
  const from = elements.find((e) => e.id === connector.from && e.type !== 'connector');
  const to = elements.find((e) => e.id === connector.to && e.type !== 'connector');
  if (!from || !to) return null;
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);
  if (dx === 0 && dy === 0) return null;
  const gap = Math.max(1, connector.strokeWidth) * 0.8; // a small gap from the element's edge
  const [x1, y1] = edgePoint(from, dx, dy, gap);
  const [x2, y2] = edgePoint(to, -dx, -dy, gap);
  // The elements touch/overlap: the line would point backward, so it is not drawn.
  if ((x2 - x1) * dx + (y2 - y1) * dy <= 0) return null;
  return { x1, y1, x2, y2 };
}

export function renderConnector(connector: CanvasElement, elements: CanvasElement[], fontStack: string): SVGElement {
  const group = el('g', { fill: connector.fill, 'font-family': fontStack });
  const line = connectorLine(connector, elements);
  if (!line) return group; // nothing to draw
  const { x1, y1, x2, y2 } = line;
  const stroke = Math.max(0.5, connector.strokeWidth || 1);
  const length = Math.hypot(x2 - x1, y2 - y1) || 1;
  const ux = (x2 - x1) / length;
  const uy = (y2 - y1) / length;
  const lineStyle: Attrs = { stroke: connector.fill, 'stroke-width': stroke, 'stroke-linecap': 'round' };
  if (connector.dashed) lineStyle['stroke-dasharray'] = `${stroke * 3} ${stroke * 2.5}`;

  if (connector.arrow) {
    const head = Math.min(stroke * 4.5, length * 0.6);
    const bx = x2 - ux * head;
    const by = y2 - uy * head;
    group.append(
      el('line', { x1, y1, x2: bx, y2: by, ...lineStyle }),
      el('polygon', {
        points: `${x2},${y2} ${bx - uy * head * 0.5},${by + ux * head * 0.5} ${bx + uy * head * 0.5},${by - ux * head * 0.5}`,
      }),
    );
  } else {
    group.append(el('line', { x1, y1, x2, y2, ...lineStyle }));
  }

  if (connector.text) {
    // Label at the middle of the line, shifted sideways so the line does not cover it.
    const font = Math.max(10, stroke * 5);
    group.append(
      label(connector.text, (x1 + x2) / 2 - uy * font * 0.9, (y1 + y2) / 2 + ux * font * 0.9, Math.max(40, length), {
        'font-size': font,
        'font-weight': 600,
      }),
    );
  }
  return group;
}
