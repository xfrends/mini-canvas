/**
 * The "diagram" element: flowcharts and network diagrams.
 *
 * Its data is just nodes + connecting lines; positions are computed automatically:
 * nodes are arranged in layers following the line direction (roots in the first layer),
 * then each layer is spaced evenly. That way the user and the agent only specify the
 * content and its relationships, not coordinates.
 */
import type { CanvasElement, DiagramNode } from './render.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
type Attrs = Record<string, string | number>;

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function text(content: string, x: number, y: number, maxWidth: number, attrs: Attrs = {}): SVGTextElement {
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

// ---------- Layout ----------

interface Placed {
  node: DiagramNode;
  cx: number;
  cy: number;
}

/**
 * Each node's layer = the longest distance from a root. Lines that form a cycle
 * (e.g. "back to the previous step") are ignored when computing layers so
 * the computation always terminates.
 */
function assignLayers(nodes: DiagramNode[], edges: { from: string; to: string }[]): Map<string, number> {
  const ids = new Set(nodes.map((n) => n.id));
  const out = new Map<string, string[]>();
  for (const n of nodes) out.set(n.id, []);
  for (const e of edges) {
    if (e.from !== e.to && ids.has(e.from) && ids.has(e.to)) out.get(e.from)!.push(e.to);
  }

  // DFS: a line to a node that is still "being visited" is a back edge (cycle).
  const forward = new Map<string, string[]>();
  const state = new Map<string, 'open' | 'done'>();
  const visit = (id: string) => {
    state.set(id, 'open');
    const kept: string[] = [];
    for (const next of out.get(id)!) {
      if (state.get(next) === 'open') continue;
      kept.push(next);
      if (!state.has(next)) visit(next);
    }
    forward.set(id, kept);
    state.set(id, 'done');
  };
  // Start from nodes with no incoming lines so the true roots end up in the first layer.
  const hasIncoming = new Set([...out.values()].flat());
  for (const n of nodes) if (!hasIncoming.has(n.id) && !state.has(n.id)) visit(n.id);
  for (const n of nodes) if (!state.has(n.id)) visit(n.id);

  const layer = new Map<string, number>();
  for (const n of nodes) layer.set(n.id, 0);
  // Acyclic graph: at most N rounds until all layers are stable.
  for (let round = 0; round < nodes.length; round++) {
    let changed = false;
    for (const [from, targets] of forward) {
      for (const to of targets) {
        if (layer.get(to)! < layer.get(from)! + 1) {
          layer.set(to, layer.get(from)! + 1);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return layer;
}

function layout(elm: CanvasElement): { placed: Placed[]; cellW: number; cellH: number } {
  const horizontal = elm.direction === 'right';
  const layerOf = assignLayers(elm.nodes, elm.edges);
  const layerCount = Math.max(0, ...layerOf.values()) + 1;

  const layers: DiagramNode[][] = Array.from({ length: layerCount }, () => []);
  for (const node of elm.nodes) layers[layerOf.get(node.id)!]!.push(node);

  // Sort each layer by the average position of its parents, so lines rarely cross.
  const slot = new Map<string, number>();
  layers.forEach((nodes, depth) => {
    if (depth > 0) {
      const average = (id: string) => {
        const parents = elm.edges.filter((e) => e.to === id && slot.has(e.from)).map((e) => slot.get(e.from)!);
        return parents.length ? parents.reduce((a, b) => a + b, 0) / parents.length : 0.5;
      };
      const rank = new Map(nodes.map((n) => [n.id, average(n.id)]));
      nodes.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
    }
    nodes.forEach((n, i) => slot.set(n.id, (i + 0.5) / nodes.length));
  });

  // The "flow" axis (between layers) and the "width" axis (within a layer) are swapped for the horizontal direction.
  const flowSize = horizontal ? elm.width : elm.height;
  const crossSize = horizontal ? elm.height : elm.width;
  const widest = Math.max(1, ...layers.map((l) => l.length));
  const placed: Placed[] = [];
  layers.forEach((nodes, depth) => {
    for (const node of nodes) {
      const flow = (flowSize * (depth + 0.5)) / layerCount;
      const cross = crossSize * slot.get(node.id)!;
      placed.push({
        node,
        cx: elm.x + (horizontal ? flow : cross),
        cy: elm.y + (horizontal ? cross : flow),
      });
    }
  });
  return {
    placed,
    cellW: horizontal ? elm.width / layerCount : elm.width / widest,
    cellH: horizontal ? elm.height / widest : elm.height / layerCount,
  };
}

// ---------- Node shapes ----------

/** Network device icons, drawn in a unit box (-0.5..0.5) and then scaled. */
export const ICONS: Record<string, string> = {
  internet: 'M-.3,.24 a.19,.19 0 0 1 -.02,-.38 a.27,.27 0 0 1 .5,-.09 a.2,.2 0 0 1 .14,.47 z',
  router: 'M-.42,0 a.42,.42 0 1 0 .84,0 a.42,.42 0 1 0 -.84,0 M-.24,0 h.48 M0,-.24 v.48 M.14,-.1 l.1,.1 l-.1,.1 M-.14,-.1 l-.1,.1 l.1,.1 M-.1,-.14 l.1,-.1 l.1,.1 M-.1,.14 l.1,.1 l.1,-.1',
  switch: 'M-.45,-.24 h.9 v.48 h-.9 z M-.28,-.08 h.5 M.12,-.16 l.1,.08 l-.1,.08 M.28,.1 h-.5 M-.12,.02 l-.1,.08 l.1,.08',
  firewall: 'M-.42,-.36 h.84 v.72 h-.84 z M-.42,-.12 h.84 M-.42,.12 h.84 M-.14,-.36 v.24 M.14,-.36 v.24 M0,-.12 v.24 M-.28,-.12 v.24 M.28,-.12 v.24 M-.14,.12 v.24 M.14,.12 v.24',
  server: 'M-.32,-.42 h.64 v.26 h-.64 z M-.32,-.13 h.64 v.26 h-.64 z M-.32,.16 h.64 v.26 h-.64 z M-.2,-.29 h.12 M-.2,0 h.12 M-.2,.29 h.12',
  database: 'M-.34,-.26 a.34,.14 0 0 1 .68,0 a.34,.14 0 0 1 -.68,0 v.52 a.34,.14 0 0 0 .68,0 v-.52 M-.34,0 a.34,.14 0 0 0 .68,0',
  pc: 'M-.42,-.36 h.84 v.54 h-.84 z M-.12,.18 v.16 M.12,.18 v.16 M-.26,.36 h.52',
  // Additional devices
  wifi: 'M-.3,.26 h.6 v.14 h-.6 z M0,.26 v-.16 M-.14,-.02 a.2,.2 0 0 1 .28,0 M-.26,-.16 a.37,.37 0 0 1 .52,0 M-.38,-.3 a.54,.54 0 0 1 .76,0',
  laptop: 'M-.34,-.32 h.68 v.44 h-.68 z M-.46,.3 h.92 l-.1,-.18 h-.72 z',
  printer: 'M-.26,-.42 h.52 v.2 h-.52 z M-.42,-.22 h.84 v.4 h-.84 z M-.24,.04 h.48 v.38 h-.48 z',
  smartphone: 'M-.2,-.44 h.4 a.06,.06 0 0 1 .06,.06 v.76 a.06,.06 0 0 1 -.06,.06 h-.4 a.06,.06 0 0 1 -.06,-.06 v-.76 a.06,.06 0 0 1 .06,-.06 z M-.07,.3 h.14',
  // General icons
  check: 'M-.42,0 a.42,.42 0 1 0 .84,0 a.42,.42 0 1 0 -.84,0 M-.19,.01 l.13,.14 l.25,-.28',
  cross: 'M-.42,0 a.42,.42 0 1 0 .84,0 a.42,.42 0 1 0 -.84,0 M-.15,-.15 l.3,.3 M.15,-.15 l-.3,.3',
  info: 'M-.42,0 a.42,.42 0 1 0 .84,0 a.42,.42 0 1 0 -.84,0 M0,-.05 v.26 M0,-.2 v.02',
  warning: 'M0,-.4 l.45,.78 h-.9 z M0,-.12 v.24 M0,.24 v.02',
  pin: 'M0,.44 c-.2,-.3 -.3,-.46 -.3,-.6 a.3,.3 0 0 1 .6,0 c0,.14 -.1,.3 -.3,.6 z M-.1,-.16 a.1,.1 0 1 0 .2,0 a.1,.1 0 1 0 -.2,0',
  phone: 'M-.34,-.42 h.2 l.1,.24 l-.14,.1 a.5,.5 0 0 0 .26,.26 l.1,-.14 l.24,.1 v.2 a.06,.06 0 0 1 -.06,.06 a.76,.76 0 0 1 -.76,-.76 a.06,.06 0 0 1 .06,-.06 z',
  mail: 'M-.42,-.28 h.84 v.56 h-.84 z M-.42,-.28 l.42,.32 l.42,-.32',
  calendar: 'M-.38,-.3 h.76 v.7 h-.76 z M-.38,-.1 h.76 M-.2,-.42 v.2 M.2,-.42 v.2',
  user: 'M-.17,-.2 a.17,.17 0 1 0 .34,0 a.17,.17 0 1 0 -.34,0 M-.36,.42 a.36,.32 0 0 1 .72,0 z',
};

interface NodeBox {
  halfW: number;
  halfH: number;
  /** The outline shape used to clip connecting lines exactly at the node's boundary. */
  outline: 'box' | 'diamond';
}

function drawFlowNode(group: SVGGElement, p: Placed, w: number, h: number, stroke: number, font: number): NodeBox {
  const x = p.cx - w / 2;
  const y = p.cy - h / 2;
  const style = { 'fill-opacity': 0.14, stroke: 'currentColor', 'stroke-width': stroke, 'stroke-linejoin': 'round' };
  let textWidth = w * 0.86;
  let outline: NodeBox['outline'] = 'box';
  switch (p.node.kind) {
    case 'terminator':
      group.append(el('rect', { x, y, width: w, height: h, rx: h / 2, ...style }));
      break;
    case 'decision':
      group.append(el('polygon', { points: `${p.cx},${y} ${x + w},${p.cy} ${p.cx},${y + h} ${x},${p.cy}`, ...style }));
      textWidth = w * 0.56;
      outline = 'diamond';
      break;
    case 'data': {
      const skew = h * 0.35;
      group.append(
        el('polygon', { points: `${x + skew},${y} ${x + w},${y} ${x + w - skew},${y + h} ${x},${y + h}`, ...style }),
      );
      textWidth = w * 0.7;
      break;
    }
    default:
      group.append(el('rect', { x, y, width: w, height: h, rx: Math.min(h * 0.12, 8), ...style }));
  }
  if (p.node.label) group.append(text(p.node.label, p.cx, p.cy, textWidth, { 'font-size': font, 'font-weight': 600 }));
  return { halfW: w / 2, halfH: h / 2, outline };
}

function drawNetworkNode(group: SVGGElement, p: Placed, size: number, stroke: number, font: number): NodeBox {
  // The icon is raised slightly so icon + label stay centered on the node's point.
  const iconY = p.cy - font * 0.7;
  const path = ICONS[p.node.kind] ?? ICONS.server!;
  group.append(
    el('path', {
      d: path,
      transform: `translate(${p.cx} ${iconY}) scale(${size})`,
      'fill-opacity': 0.14,
      stroke: 'currentColor',
      'stroke-width': stroke / size, // divided by the scale so the line weight stays constant
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    }),
  );
  if (p.node.label) {
    group.append(text(p.node.label, p.cx, iconY + size * 0.5 + font * 0.9, size * 1.9, { 'font-size': font, 'font-weight': 600 }));
  }
  // The node's bounds cover the icon AND its label, so connecting lines do not cover the label.
  return { halfW: size * 0.62, halfH: size * 0.5 + font * 0.95, outline: 'box' };
}

/** The point on the node's edge in direction (dx, dy) from its center. */
function edgePoint(p: Placed, box: NodeBox, dx: number, dy: number): [number, number] {
  let t: number;
  if (box.outline === 'diamond') {
    t = 1 / (Math.abs(dx) / box.halfW + Math.abs(dy) / box.halfH || 1);
  } else {
    t = Math.min(dx ? box.halfW / Math.abs(dx) : Infinity, dy ? box.halfH / Math.abs(dy) : Infinity);
  }
  return [p.cx + dx * t, p.cy + dy * t];
}

// ---------- Entry point ----------

export function renderDiagram(elm: CanvasElement, fontStack: string): SVGElement {
  // "currentColor" is used for the outline, so one color attribute on the group is enough.
  const group = el('g', { fill: elm.fill, color: elm.fill, 'font-family': fontStack });

  if (elm.nodes.length === 0) {
    group.append(
      el('rect', { x: elm.x, y: elm.y, width: elm.width, height: elm.height, 'fill-opacity': 0.12 }),
      text('Diagram (no nodes yet)', elm.x + elm.width / 2, elm.y + elm.height / 2, elm.width * 0.9, {
        'font-size': Math.min(elm.height * 0.12, elm.width * 0.06),
      }),
    );
    return group;
  }

  const network = elm.diagramType === 'network';
  const { placed, cellW, cellH } = layout(elm);

  // Node size follows the smallest cell so all nodes are uniform and do not overlap.
  const nodeW = Math.min(cellW * 0.8, cellH * 2.4);
  const nodeH = Math.min(cellH * 0.56, nodeW * 0.62);
  const iconSize = Math.min(cellW, cellH) * 0.46;
  const stroke = Math.max(1.5, (network ? iconSize : nodeH) * 0.04);
  const font = network ? iconSize * 0.26 : Math.min(nodeH * 0.34, nodeW * 0.13);

  const nodesLayer = el('g');
  const boxes = new Map<string, { p: Placed; box: NodeBox }>();
  for (const p of placed) {
    const box = network ? drawNetworkNode(nodesLayer, p, iconSize, stroke, font) : drawFlowNode(nodesLayer, p, nodeW, nodeH, stroke, font);
    boxes.set(p.node.id, { p, box });
  }

  // Connecting lines are drawn beneath the nodes; flowcharts get arrowheads, networks do not.
  const edgesLayer = el('g', { stroke: 'currentColor', 'stroke-width': stroke, 'stroke-linecap': 'round' });
  const labelsLayer = el('g', { 'font-size': font * 0.82 });
  const head = stroke * 4.5;
  for (const edge of elm.edges) {
    const a = boxes.get(edge.from);
    const b = boxes.get(edge.to);
    if (!a || !b || a === b) continue; // lines to nonexistent nodes are ignored
    const dx = b.p.cx - a.p.cx;
    const dy = b.p.cy - a.p.cy;
    const [x1, y1] = edgePoint(a.p, a.box, dx, dy);
    const [x2, y2] = edgePoint(b.p, b.box, -dx, -dy);
    const length = Math.hypot(x2 - x1, y2 - y1) || 1;
    const ux = (x2 - x1) / length;
    const uy = (y2 - y1) / length;

    if (network) {
      edgesLayer.append(el('line', { x1, y1, x2, y2 }));
    } else {
      const bx = x2 - ux * head;
      const by = y2 - uy * head;
      edgesLayer.append(
        el('line', { x1, y1, x2: bx, y2: by }),
        el('polygon', {
          points: `${x2},${y2} ${bx - uy * head * 0.5},${by + ux * head * 0.5} ${bx + uy * head * 0.5},${by - ux * head * 0.5}`,
          stroke: 'none',
        }),
      );
    }
    if (edge.label) {
      // The label is shifted to the side of the line so the line does not cover it.
      const mx = (x1 + x2) / 2 - uy * font * 0.9;
      const my = (y1 + y2) / 2 + ux * font * 0.9;
      labelsLayer.append(text(edge.label, mx, my, Math.max(cellW, cellH) * 0.5, { 'fill-opacity': 0.9 }));
    }
  }

  group.append(edgesLayer, nodesLayer, labelsLayer);
  return group;
}
