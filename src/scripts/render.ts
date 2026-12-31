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

export interface ElementEffects {
  glow?: { strength: number; color: string; fill: string; opacity: number; reach: number };
  shadow?: { strength: number; opacity: number; blur: number };
  corners?: { strength: number; color: string; fill: string; stroke: number; gap: number };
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
  shape: 'diamond' | 'pentagon' | 'hexagon' | 'star' | 'callout' | 'heart' | 'cursor';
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
  /** The color letters start in, or pixels have ('' = its own). */
  animColor?: string;
  /** The same name on elements of two scenes makes them one thing under the `morph` transition. */
  match?: string;
  /** Made by morph.ts for the scene being shown; never stored. */
  morph?: Morph;
  /** Its own motion during the scene (animation.ts). */
  keyframes?: Keyframe[];
  /** true = the scene's camera does not move it. */
  pinned?: boolean;
  /** true = locked in place in the editor: it cannot be dragged, resized or deleted. */
  locked?: boolean;
  /** A finishing layer made by the harness (lib/effects.ts): backdrop, dots, vignette, grain or ripple. */
  effect?: string;
  /** What the effect was asked to look like (lib/canvas.ts, effectLookSchema). */
  look?: { strength?: number; color?: string; from?: string };
  /** A second color the fill runs to, and where to (degrees clockwise, 90 = down). */
  fillTo?: string;
  fillAngle?: number;
  /** A border on the edge of a shape or picture; an outline around the letters of a text. */
  borderWidth?: number;
  borderColor?: string;
  /** Text: extra space between letters (share of the font size), and the distance between lines (1 = the usual). */
  letterSpacing?: number;
  lineSpacing?: number;
  /** Elements of a slide with the same name here are picked, moved, resized and turned as one. */
  group?: string;
  /** Degrees clockwise it is turned around the middle of its box (turn.ts). */
  rotation?: number;
  /** Its own glow, shadow and corner marks, drawn with it (lib/canvas.ts, elementEffectsSchema). */
  effects?: ElementEffects;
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
  transition: 'none' | 'fade' | 'slide' | 'morph';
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

import { FONT_RATIO, fontSizeOf } from './text-size.ts';
import { normalTurn, turnOf, turnTransform, turnedBox } from './turn.ts';
import { cameraMatrix, type AnimIn, type AnimOut, type AnimationState, type CameraKey, type CameraState, type Keyframe, type Morph } from './animation.ts';
import { renderDiagram } from './diagram.ts';
import { renderConnector, renderNode } from './nodes.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * The first font of each comes with the app (fonts/): the browser (fonts.ts) and the server
 * (lib/render-png.ts) draw with the same files, so a design looks the same everywhere. The
 * others are for writing systems those do not have.
 */
export const FONT_STACKS: Record<CanvasElement['fontFamily'], string> = {
  sans: '"Noto Sans", system-ui, sans-serif',
  serif: '"Liberation Serif", Georgia, serif',
  mono: '"Liberation Mono", ui-monospace, monospace',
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
 * Must be called after the SVG is attached to the document (needs text measurement). Can be
 * called again when the widths have changed (a font has arrived).
 */
export function fitTexts(root: ParentNode): void {
  for (const text of root.querySelectorAll<SVGTextElement>('text[data-max-width]')) {
    for (const name of text.dataset.fitted?.split(' ') ?? []) text.removeAttribute(name);
    delete text.dataset.fitted;
    const max = Number(text.dataset.maxWidth);
    // Browsers also put letter spacing after the last letter, where it is not seen: leave it out.
    const after = Number(text.parentElement?.getAttribute('letter-spacing') ?? 0);
    const width = text.getComputedTextLength() - after;
    const anchor = text.getAttribute('text-anchor');
    if (width > max) {
      squeezeText(text, width, max);
      text.dataset.fitted = text.hasAttribute('textLength') ? 'textLength lengthAdjust' : 'transform';
    } else if (after && anchor !== 'start') {
      text.setAttribute('dx', String(anchor === 'end' ? after : after / 2));
      text.dataset.fitted = 'dx';
    }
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
    'font-size': fontSizeOf(el),
    ...(el.letterSpacing ? { 'letter-spacing': el.letterSpacing * fontSizeOf(el) } : {}),
    ...(decoration ? { 'text-decoration': decoration } : {}),
  });
  // Alignment is relative to the box: the anchor point is at the box's left / center / right.
  const anchor = el.align === 'center' ? 'middle' : el.align === 'right' ? 'end' : 'start';
  const anchorX = el.align === 'center' ? el.x + el.width / 2 : el.align === 'right' ? el.x + el.width : el.x;
  // Word-by-word reveal: every word is its own <tspan> so applyAnimation can fade them in one by one.
  const byWord = el.animIn === 'words';
  // Letter by letter: the same with every letter (whole words in scripts whose letters join up).
  const byLetter = el.animIn === 'letters' || el.animOut === 'letters';
  let letter = 0;
  let word = 0;
  rows.forEach((row, i) => {
    const content = el.uppercase ? row.toUpperCase() : row;
    const line = label(byWord || byLetter ? '' : content, anchorX, el.y + rowHeight * (i + 0.5), el.width, { 'text-anchor': anchor });
    if (byWord) {
      const words = content.split(/\s+/).filter(Boolean);
      words.forEach((text, k) => {
        const span = svgEl('tspan', { 'data-word': word++ });
        span.textContent = k < words.length - 1 ? `${text} ` : text;
        line.append(span);
      });
    }
    if (!byWord && byLetter) {
      for (const text of lettersOf(content)) {
        const span = svgEl('tspan', { 'data-letter': letter++ });
        span.textContent = text;
        line.append(span);
      }
    }
    group.append(line);
  });
  return group;
}

const JOINED_SCRIPTS = /[\u0590-\u1CFF\uA800-\uABFF\uFB1D-\uFEFC]/;
/** The pieces a text comes in with, letter by letter; a space belongs to the letter before it. */
function lettersOf(text: string): string[] {
  if (JOINED_SCRIPTS.test(text)) return text.match(/\S+\s*/g) ?? [];
  const out: string[] = [];
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (/^\s+$/.test(segment) && out.length > 0) out[out.length - 1] += segment;
    else out.push(segment);
  }
  return out;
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
    case 'cursor':
      // The arrow of a mouse, its tip at the top left; the light edge keeps it visible on anything.
      return svgEl('path', {
        d: 'M.06,.04 L.94,.55 L.56,.62 L.36,.96 Z',
        transform: `translate(${x} ${y}) scale(${w} ${h})`,
        fill: el.fill,
        stroke: '#ffffff',
        'stroke-width': 0.075,
        'stroke-linejoin': 'round',
        'paint-order': 'stroke',
      });
    case 'heart':
      return svgEl('path', {
        d: 'M0,.5 C-.62,.08 -.56,-.5 -.25,-.5 C-.1,-.5 0,-.36 0,-.24 C0,-.36 .1,-.5 .25,-.5 C.56,-.5 .62,.08 0,.5 Z'.replace(
          /(-?[\d.]+),(-?[\d.]+)/g,
          (_, px, py) => `${x + w * (0.5 + Number(px))},${y + h * (0.5 + Number(py))}`,
        ),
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
  const rx = Math.min(el.radius ?? 0, el.width / 2, el.height / 2);
  if (!el.id || !(blur > 0 || rx > 0)) return image;
  // Blurred: the picture is drawn a little larger than its box and cut back to it, so the
  // edges stay full instead of fading out.
  const group = svgEl('g', { 'clip-path': `url(#blur-clip-${el.id})` });
  const clip = svgEl('clipPath', { id: `blur-clip-${el.id}` });
  clip.append(svgEl('rect', { x: el.x, y: el.y, width: el.width, height: el.height, rx }));
  if (!(blur > 0)) {
    group.append(clip, image);
    return group;
  }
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

/** Four corner marks just inside a box. */
function cornersPath(box: { x: number; y: number; width: number; height: number }, stroke: number): string {
  const [l, t, r, b] = [box.x + stroke / 2, box.y + stroke / 2, box.x + box.width - stroke / 2, box.y + box.height - stroke / 2];
  const arm = Math.min(stroke * 6, box.width * 0.3, box.height * 0.3);
  const n = (value: number) => value.toFixed(2);
  return [[l, t, 1, 1], [r, t, -1, 1], [r, b, -1, -1], [l, b, 1, -1]]
    .map(([x, y, sx, sy]) => `M${n(x! + sx! * arm)} ${n(y!)}H${n(x!)}V${n(y! + sy! * arm)}`)
    .join('');
}

function renderShape(el: CanvasElement, siblings: CanvasElement[]): SVGElement {
  if (el.effect === 'ripple') return svgEl('g'); // only seen while it runs
  if (el.effect === 'corners') return svgEl('path', { d: cornersPath(el, el.strokeWidth), fill: 'none', stroke: el.fill, 'stroke-width': el.strokeWidth, 'data-corners': '' });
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

// ---------- Gradient and border ----------

const isShape = (el: Pick<CanvasElement, 'type' | 'shape'>) => ['rect', 'circle', 'triangle'].includes(el.type) || (el.type === 'polygon' && el.shape !== 'cursor');
/** What can have a gradient, and a border. */
export const hasGradient = (el: CanvasElement): boolean => !el.effect && (isShape(el) || el.type === 'text');
export const hasBorder = (el: CanvasElement): boolean => !el.effect && (isShape(el) || el.type === 'text' || el.type === 'image');

/** The line a gradient runs along: through the middle of the box, from edge to edge. */
function gradientLine(box: Box, degrees = 90): Attrs {
  const angle = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const half = (box.width * Math.abs(cos) + box.height * Math.abs(sin)) / 2;
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const n = (value: number) => value.toFixed(2);
  return { x1: n(cx - cos * half), y1: n(cy - sin * half), x2: n(cx + cos * half), y2: n(cy + sin * half) };
}

/** A shape, picture or text with its gradient and border. */
function dressed(el: CanvasElement, node: SVGElement): SVGElement {
  if (el.borderWidth && hasBorder(el)) {
    const line = { stroke: el.borderColor || '#000000', 'stroke-linejoin': 'round' };
    if (el.type === 'image') {
      const group = svgEl('g');
      group.append(node, svgEl('rect', { x: el.x, y: el.y, width: el.width, height: el.height, rx: el.radius ?? 0, fill: 'none', 'stroke-width': el.borderWidth, stroke: line.stroke }));
      node = group;
    } else {
      // Under the letters, half of the line is hidden: twice as wide, so all of the width is seen.
      const text = el.type === 'text';
      for (const [name, value] of Object.entries({ ...line, 'stroke-width': el.borderWidth * (text ? 2 : 1), ...(text ? { 'paint-order': 'stroke' } : { 'stroke-linejoin': 'miter' }) })) node.setAttribute(name, String(value));
    }
  }
  if (!hasGradient(el) || !(el.fillTo || el.morph?.fillTo)) return node;
  const key = [el.id, el.x, el.y, el.width, el.height, el.fillAngle ?? 90, el.fill, el.fillTo].join('-').replace(/[^\w.-]/g, '');
  const colors = svgEl('linearGradient', { id: `fill-${key}`, gradientUnits: 'userSpaceOnUse', ...gradientLine(el, el.fillAngle), 'data-fill': '' });
  colors.append(svgEl('stop', { offset: 0, 'stop-color': el.fill }), svgEl('stop', { offset: 1, 'stop-color': el.fillTo || el.fill }));
  node.setAttribute('fill', `url(#fill-${key})`);
  const group = svgEl('g');
  group.append(colors, node);
  return group;
}

// ---------- Glow, shadow and corner marks of an element ----------

type Box = Pick<CanvasElement, 'x' | 'y' | 'width' | 'height'>;

/** Something of an element, turned with it. While it morphs, applyAnimation changes the angle. */
function turned(el: CanvasElement, node: SVGElement): SVGElement {
  if (!turnOf(el) && !el.morph?.turn) return node;
  const group = svgEl('g', { transform: turnTransform(el, turnOf(el)), 'data-turn': '' });
  group.append(node);
  return group;
}

/** Where the light of a glow falls: wider than what it lights, but never a fog over the whole slide. */
const glowCircle = (box: Box, reach: number) => ({ cx: box.x + box.width / 2, cy: box.y + box.height / 2, r: Math.min(Math.max(box.width, box.height) * 0.8, reach) });

/** One light for the whole design: it comes from above, so every shadow falls straight down. */
const shadowDrop = (blur: number) => blur * 0.7;

/** The part of the canvas an element and its shadow can take up. */
export function shadowBox(el: CanvasElement, box: Box = el): Box {
  const blur = el.effects?.shadow?.blur ?? 0;
  box = turnedBox({ ...box, type: el.type, rotation: el.rotation });
  // Strokes and letters reach a little out of their box.
  const reach = blur * 3 + (el.strokeWidth ?? 0) + (el.borderWidth ?? 0) + (el.type === 'text' ? el.height * 0.4 : 0);
  return { x: box.x - reach, y: box.y - reach, width: box.width + reach * 2, height: box.height + reach * 2 + shadowDrop(blur) };
}

/**
 * The element with its glow and corner marks behind it and its shadow under it. The shadow is a
 * filter over the element's own drawing: so it has its shape, whatever that is, and follows words
 * and letters that come in one by one.
 */
function withEffects(el: CanvasElement, { glow, shadow, corners }: ElementEffects, shape: SVGElement): SVGElement {
  const group = svgEl('g');
  // Copies of a slide (its thumbnail) are in the same page: the same id is always the same drawing.
  const key = [el.id, el.x, el.y, el.width, el.height, turnOf(el)].join('-').replace(/[^\w.-]/g, '');
  const halo = svgEl('g', { 'data-halo': '' });
  if (glow) {
    const id = `glow-${key}-${glow.fill.replace(/\W/g, '')}-${glow.opacity}`;
    const light = svgEl('radialGradient', { id });
    for (const [offset, share] of [[0, 1], [0.55, 0.35], [1, 0]] as const) light.append(svgEl('stop', { offset, 'stop-color': glow.fill, 'stop-opacity': glow.opacity * share }));
    halo.append(light, svgEl('circle', { ...glowCircle(el, glow.reach), fill: `url(#${id})`, 'data-glow': '' }));
  }
  if (corners) {
    const marks = svgEl('path', { d: cornersAround(el, corners), fill: 'none', stroke: corners.fill, 'stroke-width': corners.stroke, 'data-corners': '' });
    halo.append(turned(el, marks));
  }
  if (glow || corners) group.append(halo);
  if (!shadow) {
    group.append(shape);
    return group;
  }
  const id = `shadow-${key}-${shadow.blur}-${shadow.opacity}`;
  const filter = svgEl('filter', { id, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB', ...shadowBox(el) });
  const merge = svgEl('feMerge');
  merge.append(svgEl('feMergeNode', { in: 'shadow' }), svgEl('feMergeNode', { in: 'SourceGraphic' }));
  filter.append(
    svgEl('feGaussianBlur', { in: 'SourceAlpha', stdDeviation: shadow.blur, result: 'blur' }),
    svgEl('feOffset', { in: 'blur', dy: shadowDrop(shadow.blur), result: 'fallen' }),
    svgEl('feFlood', { 'flood-color': '#000', 'flood-opacity': shadow.opacity, result: 'dark' }),
    svgEl('feComposite', { in: 'dark', in2: 'fallen', operator: 'in', result: 'shadow' }),
    merge,
  );
  const casting = svgEl('g', { filter: `url(#${id})`, 'data-shadow': id });
  casting.append(shape);
  group.append(filter, casting);
  return group;
}

const cornersAround = (box: Box, { stroke, gap }: NonNullable<ElementEffects['corners']>) =>
  cornersPath({ x: box.x - gap, y: box.y - gap, width: box.width + gap * 2, height: box.height + gap * 2 }, stroke);

/** Turn an element that is on its way from the scene before to the angle it has there. */
function turnTo(wrapper: Element, box: Box, degrees: number): void {
  for (const node of wrapper.querySelectorAll('[data-turn]')) node.setAttribute('transform', turnTransform(box, degrees));
}

/** Draw the effects for another box, while the element passes through it. */
function fitEffects(wrapper: Element, el: CanvasElement, box: Box): void {
  const set = (selector: string, attrs: Attrs) => {
    const node = wrapper.querySelector(selector);
    if (node) for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  };
  const { glow, shadow, corners } = el.effects ?? {};
  if (glow) set('[data-glow]', glowCircle(box, glow.reach));
  if (corners) set('[data-corners]', { d: cornersAround(box, corners) });
  if (shadow) set('filter', { ...shadowBox(el, box) });
}

/** The glow and corner marks of a text come up with its words or letters. */
function applyHalo(wrapper: Element, state: AnimationState): void {
  const halo = wrapper.querySelector('[data-halo]');
  if (!halo) return;
  const words = state.words === Infinity ? 1 : state.words / Math.max(1, wrapper.querySelectorAll('[data-word]').length);
  const seen = Math.min(1, words) * state.letters * (1 - state.lettersOut);
  if (seen < 1) halo.setAttribute('opacity', seen.toFixed(3));
  else halo.removeAttribute('opacity');
}

/**
 * Draw one element. `siblings` = all elements on the same slide; a connector needs
 * them to find the positions of the two elements it links.
 */
export function renderElement(el: CanvasElement, siblings: CanvasElement[] = []): SVGElement {
  const shape = turned(el, dressed(el, renderShape(el, siblings)));
  const node = el.effects ? withEffects(el, el.effects, shape) : shape;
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
  const drawn = renderElement(el, siblings);
  if (el.animIn === 'pixels' || el.animOut === 'pixels') {
    // The element itself, which can be faded apart from the bits it breaks into.
    const body = svgEl('g', { 'data-body': '' });
    body.append(drawn);
    const own = el.animColor || el.fill;
    const bits = [own, own, '#ffffff'].map((fill, i) => svgEl('path', { 'data-bits': i, transform: turnTransform(el, turnOf(el)), fill, 'fill-opacity': [1, 0.55, 0.9][i]! }));
    wrapper.append(body, ...bits);
  } else if (el.effect === 'ripple') wrapper.append(svgEl('path', { 'data-ripple': '', fill: el.fill }));
  else wrapper.append(drawn);
  return wrapper;
}

/** A number 0..1 that is always the same for the same place in a list. */
const scatter = (i: number, salt: number) => {
  const v = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return v - Math.floor(v);
};

/** Most squares an element breaks into. */
const MAX_BITS = 420;

/** The squares of an element that is `apart` (0..1) broken up, as one path per shade. */
function bitPaths(el: CanvasElement, apart: number): string[] {
  const paths = ['', '', ''];
  const cell = Math.max(5, Math.sqrt((el.width * el.height) / MAX_BITS));
  const [cols, rows] = [Math.max(1, Math.floor(el.width / cell)), Math.max(1, Math.floor(el.height / cell))];
  const reach = Math.min(Math.max(el.width, el.height) * 0.4, Math.min(el.width, el.height) + cell * 6);
  const far = 1 - (1 - apart) ** 2;
  for (let i = 0; i < Math.min(MAX_BITS, cols * rows); i++) {
    const cx = ((i % cols) + 0.5) / cols - 0.5;
    const cy = (Math.floor(i / cols) + 0.5) / rows - 0.5;
    if (el.type === 'circle' && cx * cx + cy * cy > 0.26) continue;
    const turn = Math.atan2(cy * el.height, cx * el.width) + (scatter(i, 1) - 0.5) * 1.6;
    const way = reach * (0.15 + 0.85 * scatter(i, 2)) * far;
    const size = cell * (0.35 + 0.5 * scatter(i, 3)) * Math.min(1, (1 - apart) * (1.4 + scatter(i, 4)));
    if (size < 0.4) continue;
    const x = el.x + el.width * (0.5 + cx) + Math.cos(turn) * way - size / 2;
    const y = el.y + el.height * (0.5 + cy) + Math.sin(turn) * way - size / 2;
    paths[Math.floor(scatter(i, 5) * 3)] += `M${x.toFixed(1)} ${y.toFixed(1)}h${size.toFixed(1)}v${size.toFixed(1)}h${(-size).toFixed(1)}z`;
  }
  return paths;
}

/** The dots of the grid (`strokeWidth` px apart) that a ring running out from the middle of `el` lights up. */
function ripplePath(el: CanvasElement, p: number): string {
  if (p <= 0 || p >= 1) return '';
  const gap = Math.max(8, el.strokeWidth);
  const [cx, cy] = [el.x + el.width / 2, el.y + el.height / 2];
  const ring = el.radius * (1 - (1 - p) ** 2);
  const band = el.radius * 0.26;
  let path = '';
  for (let row = Math.floor((cy - ring - band) / gap); row <= (cy + ring + band) / gap; row++) {
    for (let col = Math.floor((cx - ring - band) / gap); col <= (cx + ring + band) / gap; col++) {
      const [x, y] = [(col + 0.5) * gap, (row + 0.5) * gap];
      const off = Math.abs(Math.hypot(x - cx, y - cy) - ring) / band;
      if (off >= 1) continue;
      const r = gap * 0.13 * (1 - off * off);
      if (r > 0.3) path += `M${(x - r).toFixed(1)} ${y.toFixed(1)}a${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${(2 * r).toFixed(2)} 0a${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${(-2 * r).toFixed(2)} 0z`;
    }
  }
  return path;
}

const hexOf = (color: string): [number, number, number] | null => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return null;
  const full = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join('') : m[1]!;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
};
/** A color on the way from `a` to `b`. Only hex colors can be mixed; others change halfway. */
function mixColor(a: string, b: string, p: number): string {
  const [from, to] = [hexOf(a), hexOf(b)];
  if (!from || !to) return p < 0.5 ? a : b;
  return `#${from.map((v, i) => Math.round(v + (to[i]! - v) * p).toString(16).padStart(2, '0')).join('')}`;
}

/** Fade a word or letter, with its outline. */
function fadeSpan(span: Element, el: CanvasElement, seen: number): void {
  for (const name of el.borderWidth ? ['fill-opacity', 'stroke-opacity'] : ['fill-opacity']) {
    if (seen < 1) span.setAttribute(name, seen.toFixed(3));
    else span.removeAttribute(name);
  }
}

/** The color, or colors, of a rect at a point of its way from the scene before, in the box it is in there. */
function fillAlong(wrapper: Element, shape: Element, el: CanvasElement, box: Box, e: number): void {
  const { fill = el.fill, fillTo } = el.morph!;
  const from = mixColor(fill, el.fill, e);
  const colors = wrapper.querySelector('[data-fill]');
  if (!colors) return shape.setAttribute('fill', from);
  for (const [name, value] of Object.entries(gradientLine(box, el.fillAngle))) colors.setAttribute(name, String(value));
  const [first, last] = colors.querySelectorAll('stop');
  first!.setAttribute('stop-color', from);
  last!.setAttribute('stop-color', mixColor(fillTo || fill, el.fillTo || el.fill, e));
}

/** The letters of a text while a wave runs through it: each rises into place, faded in, its color settling after it. */
function applyLetters(wrapper: Element, el: CanvasElement, state: AnimationState): void {
  const spans = [...wrapper.querySelectorAll('tspan[data-letter]')];
  if (spans.length === 0) return;
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const wave = Math.max(5, spans.length * 0.6);
  const [head, tail] = [state.letters * (spans.length + wave), state.lettersOut * (spans.length + wave)];
  const size = fontSizeOf(el) / FONT_RATIO;
  let [shift, line] = [0, null as Element | null];
  spans.forEach((span, i) => {
    const come = clamp((head - i) / (wave * 0.5));
    const go = clamp((tail - i) / (wave * 0.5));
    // `dy` adds up along a line, so each letter only gets the difference to the one before.
    if (span.parentElement !== line) [shift, line] = [0, span.parentElement];
    const dy = size * 0.38 * ((1 - come) ** 3 - go ** 3);
    if (Math.abs(dy - shift) > 0.005) span.setAttribute('dy', (dy - shift).toFixed(2));
    else span.removeAttribute('dy');
    shift = dy;
    fadeSpan(span, el, come * (1 - go));
    const settled = clamp((head - i) / wave);
    if (el.animColor && el.animIn === 'letters' && settled < 1) span.setAttribute('fill', mixColor(el.animColor, el.fill, settled ** 2));
    else span.removeAttribute('fill');
  });
}

/** Draw an element in the box it is passing through on its way from the scene before; returns the transform that puts it there. */
function morphTransform(wrapper: Element, el: CanvasElement, state: AnimationState): string {
  const { from, role, radius, turn = turnOf(el) } = el.morph!;
  // The short way round.
  const angle = state.morph ? turn + normalTurn(turnOf(el) - turn) * state.morph.e : turnOf(el);
  const corners = el.effect === 'corners' ? wrapper.querySelector('[data-corners]') : null;
  if (corners) {
    corners.setAttribute('d', cornersPath(state.morph?.box ?? el, el.strokeWidth));
    return '';
  }
  const shape = el.type === 'rect' && role === 'whole' ? wrapper.querySelector('rect') : null;
  turnTo(wrapper, shape ? (state.morph?.box ?? el) : el, angle);
  if (!state.morph) {
    if (shape) fitEffects(wrapper, el, el);
    if (shape) for (const [name, value] of Object.entries({ x: el.x, y: el.y, width: el.width, height: el.height, rx: el.radius ?? 0 })) shape.setAttribute(name, String(value));
    if (shape) fillAlong(wrapper, shape, el, el, 1);
    return '';
  }
  const { e, box } = state.morph;
  if (shape) {
    // Redrawn, not stretched: its corners stay round.
    fitEffects(wrapper, { ...el, rotation: angle }, box);
    const rx = (radius ?? 0) + ((el.radius ?? 0) - (radius ?? 0)) * e;
    for (const [name, value] of Object.entries({ x: box.x, y: box.y, width: box.width, height: box.height, rx })) shape.setAttribute(name, value.toFixed(2));
    fillAlong(wrapper, shape, el, box, e);
    return '';
  }
  // Text keeps its proportions and stays on the side it is aligned to; anything else fills the box.
  const at = el.type !== 'text' ? 0 : el.align === 'center' ? 0.5 : el.align === 'right' ? 1 : 0;
  const sy = box.height / el.height;
  const sx = el.type === 'text' || from.width <= 0 ? sy : box.width / el.width;
  return `translate(${(box.x + box.width * at).toFixed(2)} ${box.y.toFixed(2)}) scale(${sx.toFixed(5)} ${sy.toFixed(5)}) translate(${-(el.x + el.width * at)} ${-el.y})`;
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
  if (el.morph) {
    const there = morphTransform(wrapper, el, state);
    if (there) parts.push(there);
  }
  if (parts.length > 0) wrapper.setAttribute('transform', parts.join(' '));
  else wrapper.removeAttribute('transform');

  if (el.animIn === 'letters' || el.animOut === 'letters') applyLetters(wrapper, el, state);
  if (el.effects) applyHalo(wrapper, state);
  if (el.animIn === 'pixels' || el.animOut === 'pixels') {
    const whole = Math.min(1, Math.max(0, 1 - state.pixels * 3.5));
    wrapper.querySelector('[data-body]')?.setAttribute('opacity', whole.toFixed(3));
    const paths = state.pixels > 0 && state.pixels < 1 ? bitPaths(el, state.pixels) : ['', '', ''];
    wrapper.querySelectorAll('[data-bits]').forEach((path, i) => path.setAttribute('d', paths[i]!));
  }
  if (el.effect === 'ripple') {
    const path = wrapper.querySelector('[data-ripple]');
    path?.setAttribute('d', ripplePath(el, state.ripple));
    path?.setAttribute('fill-opacity', (1 - state.ripple).toFixed(3));
  }
  for (const span of wrapper.querySelectorAll('tspan[data-word]')) {
    fadeSpan(span, el, Math.min(1, Math.max(0, state.words - Number(span.getAttribute('data-word')))));
  }
}

/** The SVG `transform` that shows a canvas the way a camera sees it ('' = the whole canvas). */
export function cameraTransform(camera: CameraState, width: number, height: number): string {
  if (camera.zoom === 1 && camera.x === 0.5 && camera.y === 0.5) return '';
  const m = cameraMatrix(camera, width, height);
  return `translate(${m.dx.toFixed(3)} ${m.dy.toFixed(3)}) scale(${m.scale.toFixed(5)})`;
}
