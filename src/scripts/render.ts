/**
 * Canvas element -> SVG renderer. Used for the main canvas, slide thumbnails,
 * and (via thumbnail clones) downloaded files, so they always look the same.
 *
 * The types are duplicated (not imported from lib/canvas.ts) so the browser bundle
 * does not pull in zod / the node:fs module.
 */

export type ElementType =
  | 'rect'
  | 'text'
  | 'circle'
  | 'triangle'
  | 'line'
  | 'arrow'
  | 'image'
  | 'video'
  | 'table'
  | 'chart'
  | 'diagram'
  | 'node'
  | 'connector'
  | 'polygon';

export type Direction =
  | 'right'
  | 'left'
  | 'down'
  | 'up'
  | 'down-right'
  | 'down-left'
  | 'up-right'
  | 'up-left';

export interface ChartPoint {
  label: string;
  value: number;
}

export type NodeKind =
  | 'terminator'
  | 'process'
  | 'decision'
  | 'data'
  | 'internet'
  | 'router'
  | 'switch'
  | 'firewall'
  | 'server'
  | 'database'
  | 'pc'
  | 'document'
  | 'subprocess'
  | 'junction'
  | 'wifi'
  | 'laptop'
  | 'printer'
  | 'smartphone'
  | 'check'
  | 'cross'
  | 'info'
  | 'warning'
  | 'pin'
  | 'phone'
  | 'mail'
  | 'calendar'
  | 'user';

export interface DiagramNode {
  id: string;
  label: string;
  kind: NodeKind;
}
export interface DiagramEdge {
  from: string;
  to: string;
  label: string;
}

export interface CanvasElement {
  id: string;
  type: ElementType;
  x: number;
  y: number;
  width: number;
  height: number;
  fill: string;
  text: string;
  src: string;
  /** type "video": the clip (`src` is its poster frame). */
  video: string;
  trimStart: number;
  muted: boolean;
  strokeWidth: number;
  direction: Direction;
  cells: string[][];
  chartType: 'bar' | 'line' | 'pie' | 'donut';
  data: ChartPoint[];
  shape: 'diamond' | 'pentagon' | 'hexagon' | 'star' | 'callout' | 'heart';
  dashed: boolean;
  bothEnds: boolean;
  kind: NodeKind;
  from: string;
  to: string;
  arrow: boolean;
  diagramType: 'flowchart' | 'network';
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  /** Animation in the video (see animation.ts). */
  /** Blur in px (image). */
  blur?: number;
  animIn: AnimIn;
  animStart: number;
  animDuration: number;
  animOut: AnimOut;
  animEnd: number;
  /** Its own motion during the scene (animation.ts). */
  keyframes?: Keyframe[];
  /** true = the scene's camera does not move it. */
  pinned?: boolean;
  /** true = locked in place in the editor: it cannot be dragged, resized or deleted. */
  locked?: boolean;
  /** A finishing layer made by the harness (lib/effects.ts): backdrop, glow, shadow, vignette or grain. */
  effect?: string;
  opacity: number;
  radius: number;
  fontFamily: 'sans' | 'serif' | 'mono';
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  uppercase: boolean;
  align: 'left' | 'center' | 'right';
}
export interface Slide {
  id: string;
  elements: CanvasElement[];
  /** Video export: seconds on screen, and the transition into this slide. */
  duration: number;
  transition: 'none' | 'fade' | 'slide';
  /** Video export: the camera's keyframes during this slide. */
  camera?: CameraKey[];
}
export interface DesignSystem {
  name: string;
  source: string;
  colors: { background: string; text: string; primary: string; secondary: string; accent: string };
  fontFamily: CanvasElement['fontFamily'];
  notes: string;
}
export interface MusicClip {
  id: string;
  src: string;
  volume: number;
  name: string;
  duration: number;
  start: number;
  offset: number;
  length: number;
  fadeIn?: number;
  fadeOut?: number;
  loop?: boolean;
}
/** A clip of the voice-over: timed like a music clip; it turns the music down to `duckLevel` while it plays when it `duck`s. */
export interface VoiceClip extends Omit<MusicClip, 'loop'> {
  duck: boolean;
  duckLevel?: number;
}
export interface CanvasState {
  preset: string;
  width: number;
  height: number;
  activeSlide: number; // 1-based
  slides: Slide[];
  designSystem: DesignSystem | null;
  /**
   * Background music of the video: its clips, each a layer that plays from second `start` of the
   * video, reading its file from `offset`, for `length` seconds (0 = to the end). Fades in
   * seconds; `loop` = its file again from the start when it ends before the clip does.
   */
  music: MusicClip[];
  /** Voice-over of the video (its own track, apart from the music), or null. `duckLevel` = how loud the music stays under it. */
  voice: VoiceClip[];
  /** Subtitles of the video (see captions.ts), or null. */
  captions: {
    size: number;
    position: number;
    color: string;
    maxWords: number;
    plate: boolean;
    highlight?: 'none' | 'color' | 'box';
    highlightColor?: string;
    /** Center of the line sideways, as a share of the canvas width (0.5 = the middle). */
    x?: number;
    font?: 'sans' | 'serif' | 'mono';
    /** Left out = bold when the spoken word is marked. */
    bold?: boolean;
    uppercase?: boolean;
    plateColor?: string;
    plateOpacity?: number;
  } | null;
}

import { cameraMatrix, type AnimIn, type AnimOut, type AnimationState, type CameraKey, type CameraState, type Keyframe } from './animation.ts';
import { renderDiagram } from './diagram.ts';
import { renderConnector, renderNode } from './nodes.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const FONT_STACKS: Record<CanvasElement['fontFamily'], string> = {
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, Menlo, Consolas, "Liberation Mono", monospace',
};

type Attrs = Record<string, string | number>;

export function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  // setAttribute (not innerHTML) -> values from the agent cannot inject markup.
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

/** A single-line <text>; data-max-width is used by fitTexts() to compress text that is too long. */
function label(content: string, x: number, y: number, maxWidth: number, attrs: Attrs = {}): SVGTextElement {
  const text = svgEl('text', { x, y, 'dominant-baseline': 'central', 'data-max-width': Math.max(1, maxWidth), ...attrs });
  text.textContent = content;
  return text;
}

/**
 * Text wider than its allotment is compressed so it stays inside the box.
 * Must be called after the SVG is attached to the document (needs text measurement).
 */
export function fitTexts(root: SVGSVGElement): void {
  for (const text of root.querySelectorAll<SVGTextElement>('text[data-max-width]')) {
    const max = Number(text.dataset.maxWidth);
    const width = text.getComputedTextLength();
    if (width > max) squeezeText(text, width, max);
  }
}

/**
 * Compress one <text> from `width` to `max`. Text split into word <tspan>s (the word-by-word
 * reveal) is narrowed around its anchor instead of with textLength, which the server renderer
 * ignores there; the result looks the same.
 */
export function squeezeText(text: Element, width: number, max: number): void {
  if (text.querySelector('tspan')) {
    const x = Number(text.getAttribute('x')) || 0;
    text.setAttribute('transform', `translate(${x} 0) scale(${max / width} 1) translate(${-x} 0)`);
    return;
  }
  text.setAttribute('textLength', String(max));
  text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
}

// ---------- Text ----------

function renderText(el: CanvasElement): SVGElement {
  // Each line gets the same share of the height; the font follows the line height.
  const rows = (el.text || '').split('\n');
  const rowHeight = el.height / rows.length;
  const decoration = [el.underline && 'underline', el.strike && 'line-through'].filter(Boolean).join(' ');
  const group = svgEl('g', {
    fill: el.fill,
    'font-family': FONT_STACKS[el.fontFamily] ?? FONT_STACKS.sans,
    'font-weight': el.bold === false ? 400 : 700,
    'font-style': el.italic ? 'italic' : 'normal',
    'font-size': rowHeight * 0.8,
    ...(decoration ? { 'text-decoration': decoration } : {}),
  });
  // Alignment is relative to the box: the anchor point is at the box's left / center / right.
  const anchor = el.align === 'center' ? 'middle' : el.align === 'right' ? 'end' : 'start';
  const anchorX = el.align === 'center' ? el.x + el.width / 2 : el.align === 'right' ? el.x + el.width : el.x;
  // Word-by-word reveal: every word is its own <tspan> so applyAnimation can fade them in one by one.
  const byWord = el.animIn === 'words';
  let word = 0;
  rows.forEach((row, i) => {
    const content = el.uppercase ? row.toUpperCase() : row;
    const line = label(byWord ? '' : content, anchorX, el.y + rowHeight * (i + 0.5), el.width, { 'text-anchor': anchor });
    if (byWord) {
      const words = content.split(/\s+/).filter(Boolean);
      words.forEach((text, k) => {
        const span = svgEl('tspan', { 'data-word': word++ });
        span.textContent = k < words.length - 1 ? `${text} ` : text;
        line.append(span);
      });
    }
    group.append(line);
  });
  return group;
}

// ---------- Lines & arrows ----------

/** The line's start and end points inside its box, by direction. */
export function lineEndpoints(el: Pick<CanvasElement, 'x' | 'y' | 'width' | 'height' | 'direction'>): {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
} {
  const { x, y, width: w, height: h } = el;
  const cx = x + w / 2;
  const cy = y + h / 2;
  switch (el.direction) {
    case 'left':
      return { x1: x + w, y1: cy, x2: x, y2: cy };
    case 'down':
      return { x1: cx, y1: y, x2: cx, y2: y + h };
    case 'up':
      return { x1: cx, y1: y + h, x2: cx, y2: y };
    case 'down-right':
      return { x1: x, y1: y, x2: x + w, y2: y + h };
    case 'up-left':
      return { x1: x + w, y1: y + h, x2: x, y2: y };
    case 'up-right':
      return { x1: x, y1: y + h, x2: x + w, y2: y };
    case 'down-left':
      return { x1: x + w, y1: y, x2: x, y2: y + h };
    default:
      return { x1: x, y1: cy, x2: x + w, y2: cy };
  }
}

function renderLine(el: CanvasElement): SVGElement {
  const { x1, y1, x2, y2 } = lineEndpoints(el);
  const stroke = Math.max(0.5, el.strokeWidth || 1);
  const style: Attrs = { stroke: el.fill, 'stroke-width': stroke, 'stroke-linecap': 'round' };
  if (el.dashed) style['stroke-dasharray'] = `${stroke * 3} ${stroke * 2.5}`;
  if (el.type === 'line') return svgEl('line', { x1, y1, x2, y2, ...style });

  // Arrow: the shaft stops just short of the end, then the head triangle sits right at the tip.
  const length = Math.hypot(x2 - x1, y2 - y1) || 1;
  const ux = (x2 - x1) / length;
  const uy = (y2 - y1) / length;
  const head = Math.min(stroke * 4, length * (el.bothEnds ? 0.3 : 0.6));
  const half = head * 0.55;
  /** An arrowhead at (tx, ty) pointing along (dx, dy). */
  const headAt = (tx: number, ty: number, dx: number, dy: number) => {
    const bx = tx - dx * head;
    const by = ty - dy * head;
    return {
      base: [bx, by] as const,
      shape: svgEl('polygon', { points: `${tx},${ty} ${bx - dy * half},${by + dx * half} ${bx + dy * half},${by - dx * half}` }),
    };
  };
  const end = headAt(x2, y2, ux, uy);
  const start = el.bothEnds ? headAt(x1, y1, -ux, -uy) : null;
  const group = svgEl('g', { fill: el.fill });
  group.append(
    svgEl('line', {
      x1: start ? start.base[0] : x1,
      y1: start ? start.base[1] : y1,
      x2: end.base[0],
      y2: end.base[1],
      ...style,
    }),
    end.shape,
  );
  if (start) group.append(start.shape);
  return group;
}

// ---------- Filled shapes (type "polygon") ----------

/** Points of a regular n-gon / star, normalized to exactly fill the element's box. */
function fittedPoints(el: CanvasElement, raw: [number, number][]): string {
  const xs = raw.map((p) => p[0]);
  const ys = raw.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return raw
    .map(([px, py]) => `${el.x + ((px - minX) / (maxX - minX)) * el.width},${el.y + ((py - minY) / (maxY - minY)) * el.height}`)
    .join(' ');
}

function regular(sides: number, innerRatio = 1): [number, number][] {
  // innerRatio < 1 produces a star: outer and inner points alternate.
  const count = innerRatio < 1 ? sides * 2 : sides;
  return Array.from({ length: count }, (_, i) => {
    const radius = innerRatio < 1 && i % 2 === 1 ? innerRatio : 1;
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / count;
    return [Math.cos(angle) * radius, Math.sin(angle) * radius] as [number, number];
  });
}

function renderPolygon(el: CanvasElement): SVGElement {
  const { x, y, width: w, height: h } = el;
  switch (el.shape) {
    case 'pentagon':
      return svgEl('polygon', { points: fittedPoints(el, regular(5)), fill: el.fill });
    case 'hexagon':
      return svgEl('polygon', {
        points: `${x + w * 0.25},${y} ${x + w * 0.75},${y} ${x + w},${y + h / 2} ${x + w * 0.75},${y + h} ${x + w * 0.25},${y + h} ${x},${y + h / 2}`,
        fill: el.fill,
      });
    case 'star':
      return svgEl('polygon', { points: fittedPoints(el, regular(5, 0.42)), fill: el.fill });
    case 'callout': {
      // Speech bubble: rounded box + tail at the bottom left.
      const body = h * 0.78;
      const r = Math.min(w, body) * 0.18;
      return svgEl('path', {
        d:
          `M${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + body - r} ` +
          `Q${x + w},${y + body} ${x + w - r},${y + body} H${x + w * 0.38} L${x + w * 0.16},${y + h} ` +
          `L${x + w * 0.2},${y + body} H${x + r} Q${x},${y + body} ${x},${y + body - r} V${y + r} Q${x},${y} ${x + r},${y} Z`,
        fill: el.fill,
      });
    }
    case 'heart':
      return svgEl('path', {
        d: 'M0,.5 C-.62,.08 -.56,-.5 -.25,-.5 C-.1,-.5 0,-.36 0,-.24 C0,-.36 .1,-.5 .25,-.5 C.56,-.5 .62,.08 0,.5 Z',
        transform: `translate(${x + w / 2} ${y + h / 2}) scale(${w} ${h})`,
        fill: el.fill,
      });
    default:
      return svgEl('polygon', {
        points: `${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`,
        fill: el.fill,
      });
  }
}

// ---------- Images ----------

function renderImage(el: CanvasElement): SVGElement {
  if (!el.src) {
    return svgEl('rect', { x: el.x, y: el.y, width: el.width, height: el.height, fill: '#d4d4d8' });
  }
  // "slice" = fills the whole box; the excess is cropped, centered.
  const image = svgEl('image', {
    href: el.src,
    x: el.x,
    y: el.y,
    width: el.width,
    height: el.height,
    preserveAspectRatio: 'xMidYMid slice',
  });
  const blur = el.blur ?? 0;
  if (!(blur > 0) || !el.id) return image;
  // Blurred: the picture is drawn a little larger than its box and cut back to it, so the
  // edges stay full instead of fading out.
  const group = svgEl('g', { 'clip-path': `url(#blur-clip-${el.id})` });
  const clip = svgEl('clipPath', { id: `blur-clip-${el.id}` });
  clip.append(svgEl('rect', { x: el.x, y: el.y, width: el.width, height: el.height }));
  const filter = svgEl('filter', {
    id: `blur-${el.id}`,
    filterUnits: 'userSpaceOnUse',
    x: el.x - blur * 3,
    y: el.y - blur * 3,
    width: el.width + blur * 6,
    height: el.height + blur * 6,
  });
  filter.append(svgEl('feGaussianBlur', { stdDeviation: blur }));
  for (const [name, value] of [['x', el.x - blur * 2], ['y', el.y - blur * 2], ['width', el.width + blur * 4], ['height', el.height + blur * 4]] as const) {
    image.setAttribute(name, String(value));
  }
  image.setAttribute('filter', `url(#blur-${el.id})`);
  group.append(clip, filter, image);
  return group;
}

/**
 * A video clip as a still: its poster frame with a play badge, so it reads as a clip on the
 * canvas and in picture exports. Playback (preview and MP4 export) uses the clip itself.
 */
function renderVideo(el: CanvasElement): SVGElement {
  const group = svgEl('g');
  group.append(
    el.src
      ? renderImage(el)
      : svgEl('rect', { x: el.x, y: el.y, width: el.width, height: el.height, fill: '#18181b' }),
  );
  const r = Math.max(10, Math.min(el.width, el.height) * 0.09);
  const cx = el.x + el.width / 2;
  const cy = el.y + el.height / 2;
  group.append(
    svgEl('circle', { cx, cy, r, fill: '#000', 'fill-opacity': 0.55 }),
    svgEl('polygon', {
      points: `${cx - r * 0.3},${cy - r * 0.45} ${cx + r * 0.5},${cy} ${cx - r * 0.3},${cy + r * 0.45}`,
      fill: '#fff',
    }),
  );
  return group;
}

// ---------- Tables ----------

function renderTable(el: CanvasElement): SVGElement {
  const rows = el.cells.length ? el.cells : [['']];
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const rowH = el.height / rows.length;
  const colW = el.width / cols;
  const line = Math.max(1, Math.min(el.width, el.height) * 0.004);
  const pad = Math.min(rowH * 0.3, colW * 0.12);
  const group = svgEl('g', {
    fill: el.fill,
    stroke: 'none',
    'font-family': FONT_STACKS[el.fontFamily] ?? FONT_STACKS.sans,
    // The font follows the row height, but is capped by the column width so it does not crowd.
    'font-size': Math.min(rowH * 0.42, colW * 0.16),
  });

  // First row = table header: faint background + bold text.
  group.append(svgEl('rect', { x: el.x, y: el.y, width: el.width, height: rowH, 'fill-opacity': 0.16 }));

  const grid = svgEl('g', { stroke: el.fill, 'stroke-width': line, fill: 'none' });
  grid.append(svgEl('rect', { x: el.x, y: el.y, width: el.width, height: el.height }));
  for (let r = 1; r < rows.length; r++) {
    grid.append(svgEl('line', { x1: el.x, y1: el.y + r * rowH, x2: el.x + el.width, y2: el.y + r * rowH }));
  }
  for (let c = 1; c < cols; c++) {
    grid.append(svgEl('line', { x1: el.x + c * colW, y1: el.y, x2: el.x + c * colW, y2: el.y + el.height }));
  }
  group.append(grid);

  rows.forEach((row, r) => {
    row.forEach((cell, c) => {
      if (!cell) return;
      group.append(
        label(cell, el.x + c * colW + pad, el.y + (r + 0.5) * rowH, colW - pad * 2, {
          'font-weight': r === 0 ? 700 : 400,
        }),
      );
    });
  });
  return group;
}

// ---------- Charts ----------

/** Color strength levels for pie slices (one base color, progressively fainter). */
const SHADES = [1, 0.78, 0.6, 0.46, 0.35, 0.27, 0.2];

const formatValue = (n: number) => String(Math.round(n * 100) / 100);

function renderBarOrLine(el: CanvasElement, group: SVGGElement): void {
  const data = el.data;
  const n = data.length;
  const slot = el.width / n;
  const font = Math.min(el.height * 0.08, slot * 0.3);
  const top = font * 1.8; // room for the numbers above
  const bottom = font * 2; // room for the labels below
  const plotH = Math.max(1, el.height - top - bottom);
  const baseY = el.y + top + plotH;
  const max = Math.max(...data.map((d) => d.value), 0) || 1;
  group.setAttribute('font-size', String(font));

  const points: string[] = [];
  data.forEach((d, i) => {
    const cx = el.x + slot * (i + 0.5);
    const valueH = (d.value / max) * plotH;
    const topY = baseY - valueH;
    if (el.chartType === 'bar') {
      const barW = slot * 0.62;
      group.append(svgEl('rect', { x: cx - barW / 2, y: topY, width: barW, height: valueH, rx: Math.min(barW * 0.08, 6) }));
    } else {
      points.push(`${cx},${topY}`);
      group.append(svgEl('circle', { cx, cy: topY, r: Math.max(2, font * 0.28) }));
    }
    group.append(
      label(formatValue(d.value), cx, topY - font * 0.9, slot * 0.95, { 'text-anchor': 'middle', 'font-weight': 700 }),
      label(d.label, cx, baseY + font * 1.1, slot * 0.95, { 'text-anchor': 'middle', 'fill-opacity': 0.85 }),
    );
  });
  if (el.chartType === 'line' && points.length > 1) {
    group.prepend(
      svgEl('polyline', {
        points: points.join(' '),
        fill: 'none',
        stroke: el.fill,
        'stroke-width': Math.max(1.5, font * 0.16),
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
      }),
    );
  }
  // Baseline
  group.append(
    svgEl('line', {
      x1: el.x,
      y1: baseY,
      x2: el.x + el.width,
      y2: baseY,
      stroke: el.fill,
      'stroke-opacity': 0.5,
      'stroke-width': Math.max(1, font * 0.08),
    }),
  );
}

function renderPie(el: CanvasElement, group: SVGGElement): void {
  const data = el.data;
  const total = data.reduce((sum, d) => sum + d.value, 0);
  // Circle on the left, legend on the right.
  const radius = Math.min(el.height, el.width * 0.5) / 2;
  const inner = el.chartType === 'donut' ? radius * 0.56 : 0; // donut = pie with a hole
  const cx = el.x + radius;
  const cy = el.y + el.height / 2;
  const at = (r: number, angle: number) => `${cx + r * Math.cos(angle)} ${cy + r * Math.sin(angle)}`;

  let angle = -Math.PI / 2; // start at 12 o'clock
  data.forEach((d, i) => {
    const share = total > 0 ? d.value / total : 1 / data.length;
    const shade = SHADES[i % SHADES.length]!;
    if (share >= 0.9999) {
      // One full slice: a circle (pie) or a ring (donut).
      group.append(
        inner
          ? svgEl('circle', {
              cx,
              cy,
              r: (radius + inner) / 2,
              fill: 'none',
              stroke: el.fill,
              'stroke-width': radius - inner,
              'stroke-opacity': shade,
            })
          : svgEl('circle', { cx, cy, r: radius, 'fill-opacity': shade }),
      );
      return;
    }
    const end = angle + share * Math.PI * 2;
    const large = share > 0.5 ? 1 : 0;
    const path = inner
      ? `M ${at(radius, angle)} A ${radius} ${radius} 0 ${large} 1 ${at(radius, end)} ` +
        `L ${at(inner, end)} A ${inner} ${inner} 0 ${large} 0 ${at(inner, angle)} Z`
      : `M ${cx} ${cy} L ${at(radius, angle)} A ${radius} ${radius} 0 ${large} 1 ${at(radius, end)} Z`;
    group.append(svgEl('path', { d: path, 'fill-opacity': shade }));
    angle = end;
  });

  const legendX = el.x + radius * 2 + el.width * 0.05;
  const legendW = el.x + el.width - legendX;
  if (legendW < 20) return;
  const rowH = Math.min(el.height / data.length, el.height * 0.16);
  const font = rowH * 0.5;
  const startY = cy - (rowH * data.length) / 2;
  group.setAttribute('font-size', String(font));
  data.forEach((d, i) => {
    const y = startY + rowH * (i + 0.5);
    group.append(
      svgEl('rect', { x: legendX, y: y - font / 2, width: font, height: font, 'fill-opacity': SHADES[i % SHADES.length]! }),
      label(`${d.label} (${formatValue(d.value)})`, legendX + font * 1.5, y, legendW - font * 1.5),
    );
  });
}

function renderChart(el: CanvasElement): SVGElement {
  const group = svgEl('g', { fill: el.fill, 'font-family': FONT_STACKS[el.fontFamily] ?? FONT_STACKS.sans });
  if (el.data.length === 0) {
    // No data yet: a placeholder box so the element stays visible and selectable.
    group.append(
      svgEl('rect', { x: el.x, y: el.y, width: el.width, height: el.height, 'fill-opacity': 0.12 }),
      label('Chart (no data yet)', el.x + el.width / 2, el.y + el.height / 2, el.width * 0.9, {
        'text-anchor': 'middle',
        'font-size': Math.min(el.height * 0.12, el.width * 0.06),
      }),
    );
  } else if (el.chartType === 'pie' || el.chartType === 'donut') {
    renderPie(el, group);
  } else {
    renderBarOrLine(el, group);
  }
  return group;
}

// ---------- Entry point ----------

function renderShape(el: CanvasElement, siblings: CanvasElement[]): SVGElement {
  switch (el.type) {
    case 'rect':
      return svgEl('rect', { x: el.x, y: el.y, width: el.width, height: el.height, rx: el.radius ?? 0, fill: el.fill });
    case 'circle':
      // An ellipse that fits the bounding box (a circle if width == height).
      return svgEl('ellipse', {
        cx: el.x + el.width / 2,
        cy: el.y + el.height / 2,
        rx: el.width / 2,
        ry: el.height / 2,
        fill: el.fill,
      });
    case 'triangle':
      return svgEl('polygon', {
        points: `${el.x + el.width / 2},${el.y} ${el.x + el.width},${el.y + el.height} ${el.x},${el.y + el.height}`,
        fill: el.fill,
      });
    case 'polygon':
      return renderPolygon(el);
    case 'line':
    case 'arrow':
      return renderLine(el);
    case 'image':
      return renderImage(el);
    case 'video':
      return renderVideo(el);
    case 'table':
      return renderTable(el);
    case 'chart':
      return renderChart(el);
    case 'node':
      return renderNode(el, FONT_STACKS[el.fontFamily] ?? FONT_STACKS.sans);
    case 'connector':
      return renderConnector(el, siblings, FONT_STACKS[el.fontFamily] ?? FONT_STACKS.sans);
    case 'diagram':
      return renderDiagram(el, FONT_STACKS[el.fontFamily] ?? FONT_STACKS.sans);
    default:
      return renderText(el);
  }
}

/**
 * Draw one element. `siblings` = all elements on the same slide; a connector needs
 * them to find the positions of the two elements it links.
 */
export function renderElement(el: CanvasElement, siblings: CanvasElement[] = []): SVGElement {
  const node = renderShape(el, siblings);
  if ((el.opacity ?? 1) < 1) node.setAttribute('opacity', String(el.opacity));
  return node;
}

// ---------- Animation (video) ----------

/**
 * Draw one element inside a wrapper that applyAnimation can move, scale, fade and hide without
 * touching the element's own attributes (some shapes already use `transform` and `opacity`).
 */
export function renderAnimated(el: CanvasElement, siblings: CanvasElement[] = []): SVGGElement {
  const wrapper = svgEl('g', { 'data-anim': el.id });
  wrapper.append(renderElement(el, siblings));
  return wrapper;
}

/** Put a wrapper from renderAnimated in the given state (see animationAt in animation.ts). */
export function applyAnimation(wrapper: Element, el: CanvasElement, state: AnimationState): void {
  if (!state.visible) {
    wrapper.setAttribute('display', 'none');
    return;
  }
  wrapper.removeAttribute('display');
  if (state.opacity < 1) wrapper.setAttribute('opacity', String(Math.round(state.opacity * 1000) / 1000));
  else wrapper.removeAttribute('opacity');

  const parts: string[] = [];
  if (state.dx !== 0 || state.dy !== 0) parts.push(`translate(${state.dx.toFixed(2)} ${state.dy.toFixed(2)})`);
  if (state.scale !== 1 || state.rotate !== 0) {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    const turn = state.rotate !== 0 ? ` rotate(${state.rotate.toFixed(3)})` : '';
    const size = state.scale !== 1 ? ` scale(${state.scale.toFixed(4)})` : '';
    parts.push(`translate(${cx} ${cy})${turn}${size} translate(${-cx} ${-cy})`);
  }
  if (parts.length > 0) wrapper.setAttribute('transform', parts.join(' '));
  else wrapper.removeAttribute('transform');

  for (const span of wrapper.querySelectorAll('tspan[data-word]')) {
    const shown = Math.min(1, Math.max(0, state.words - Number(span.getAttribute('data-word'))));
    if (shown < 1) span.setAttribute('fill-opacity', String(Math.round(shown * 1000) / 1000));
    else span.removeAttribute('fill-opacity');
  }
}

/** The SVG `transform` that shows a canvas the way a camera sees it ('' = the whole canvas). */
export function cameraTransform(camera: CameraState, width: number, height: number): string {
  if (camera.zoom === 1 && camera.x === 0.5 && camera.y === 0.5) return '';
  const m = cameraMatrix(camera, width, height);
  return `translate(${m.dx.toFixed(3)} ${m.dy.toFixed(3)}) scale(${m.scale.toFixed(5)})`;
}
