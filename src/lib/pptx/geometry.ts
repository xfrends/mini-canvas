/**
 * The outlines of PowerPoint shapes as SVG paths, in a box of w x h px. Rectangles, ellipses and the
 * other shapes the canvas has itself are not drawn this way unless a picture is cut to them.
 */
import { attr, kid, kids, nameOf, num, type Node } from './package.ts';

const RAD = Math.PI / 180;
const f = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);
const poly = (points: [number, number][]) => `M${points.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}Z`;

/** An arc on the ellipse (rx, ry) from the point the pen is at, which lies at angle `from`. */
function arc(at: { x: number; y: number }, rx: number, ry: number, from: number, sweep: number): string {
  if (!(rx > 0) || !(ry > 0) || sweep === 0) return '';
  const [cx, cy] = [at.x - rx * Math.cos(from * RAD), at.y - ry * Math.sin(from * RAD)];
  // SVG cannot draw more than one turn, nor a whole one in one go.
  const parts = Math.ceil(Math.abs(Math.max(-360, Math.min(360, sweep))) / 170);
  const step = Math.max(-360, Math.min(360, sweep)) / parts;
  let out = '';
  for (let i = 1; i <= parts; i++) {
    at.x = cx + rx * Math.cos((from + step * i) * RAD);
    at.y = cy + ry * Math.sin((from + step * i) * RAD);
    out += `A${f(rx)} ${f(ry)} 0 0 ${step > 0 ? 1 : 0} ${f(at.x)} ${f(at.y)}`;
  }
  return out;
}

const ellipse = (cx: number, cy: number, rx: number, ry: number, clockwise = true) => {
  const s = clockwise ? 1 : 0;
  return `M${f(cx - rx)} ${f(cy)}A${f(rx)} ${f(ry)} 0 1 ${s} ${f(cx + rx)} ${f(cy)}A${f(rx)} ${f(ry)} 0 1 ${s} ${f(cx - rx)} ${f(cy)}Z`;
};

/** The edge of an ellipse and of a (round) rectangle as many points, clockwise. */
const ellipsePoints = (w: number, h: number): [number, number][] =>
  Array.from({ length: 120 }, (_, i) => [w / 2 + (w / 2) * Math.cos(i * 3 * RAD), h / 2 + (h / 2) * Math.sin(i * 3 * RAD)]);
function boxPoints(w: number, h: number, r: number): [number, number][] {
  const side = (x1: number, y1: number, x2: number, y2: number) => Array.from({ length: 40 }, (_, i): [number, number] => [x1 + ((x2 - x1) * i) / 40, y1 + ((y2 - y1) * i) / 40]);
  const corner = (cx: number, cy: number, from: number) => Array.from({ length: r > 0 ? 9 : 1 }, (_, i): [number, number] => [cx + r * Math.cos((from + i * 10) * RAD), cy + r * Math.sin((from + i * 10) * RAD)]);
  return [...side(r, 0, w - r, 0), ...corner(w - r, r, 270), ...side(w, r, w, h - r), ...corner(w - r, h - r, 0), ...side(w - r, h, r, h), ...corner(r, h - r, 90), ...side(0, h - r, 0, r), ...corner(r, r, 180)];
}

/** A rectangle whose corners (top left, top right, bottom right, bottom left) are round, or cut off. */
function corners(w: number, h: number, [a, b, c, d]: [number, number, number, number], cut = false): string {
  const turn = (r: number, x: number, y: number) => (r <= 0 ? '' : cut ? `L${f(x)} ${f(y)}` : `A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(y)}`);
  return `M${f(a)} 0H${f(w - b)}${turn(b, w, b)}V${f(h - c)}${turn(c, w - c, h)}H${f(d)}${turn(d, 0, h - d)}V${f(a)}${turn(a, a, 0)}Z`;
}

function star(w: number, h: number, points: number, inner: number): string {
  return poly(
    Array.from({ length: points * 2 }, (_, i) => {
      const [r, t] = [i % 2 ? inner : 0.5, (i * 180) / points - 90];
      return [w / 2 + r * w * Math.cos(t * RAD), h / 2 + r * h * Math.sin(t * RAD)];
    }),
  );
}

/** Turn an outline drawn to the right so that it points another way. */
const pointing = (w: number, h: number, way: 'right' | 'left' | 'up' | 'down', draw: (w: number, h: number) => [number, number][]) => {
  const upright = way === 'up' || way === 'down';
  const points = upright ? draw(h, w) : draw(w, h);
  return poly(points.map(([x, y]) => (way === 'right' ? [x, y] : way === 'left' ? [w - x, y] : way === 'down' ? [y, x] : [y, h - x])));
};

function arrow(w: number, h: number, thick: number, head: number): [number, number][] {
  const [top, neck] = [(h * (1 - thick)) / 2, Math.max(0, w - Math.min(w, h) * head)];
  return [[0, top], [neck, top], [neck, 0], [w, h / 2], [neck, h], [neck, h - top], [0, h - top]];
}

export interface Outline {
  d: string;
  /** Not a closed shape: it has a line but no fill. */
  open?: boolean;
  /** How far it sticks out of its box, in px. */
  reach?: number;
}

/** `adj` gives the shape's own settings (adj, adj1, ...) as shares, or the usual value. */
export function presetOutline(name: string, w: number, h: number, adj: (key: string, usual: number) => number): Outline | null {
  const small = Math.min(w, h);
  const one = (usual: number) => Math.max(0, adj('adj', adj('adj1', usual)));
  const closed = (d: string): Outline => ({ d });
  switch (name) {
    case 'rect':
    case 'flowChartProcess':
    case 'flowChartInternalStorage':
    case 'flowChartPredefinedProcess':
    case 'bevel':
    case 'actionButtonBlank':
      return closed(corners(w, h, [0, 0, 0, 0]));
    case 'roundRect':
    case 'flowChartAlternateProcess': {
      const r = Math.min(0.5, one(0.16667)) * small;
      return closed(corners(w, h, [r, r, r, r]));
    }
    case 'flowChartTerminator': {
      const r = small / 2;
      return closed(corners(w, h, [r, r, r, r]));
    }
    case 'round1Rect':
      return closed(corners(w, h, [0, Math.min(0.5, one(0.16667)) * small, 0, 0]));
    case 'round2SameRect': {
      const [a, b] = [Math.min(0.5, adj('adj1', 0.16667)) * small, Math.min(0.5, adj('adj2', 0)) * small];
      return closed(corners(w, h, [a, a, b, b]));
    }
    case 'round2DiagRect': {
      const [a, b] = [Math.min(0.5, adj('adj1', 0.16667)) * small, Math.min(0.5, adj('adj2', 0)) * small];
      return closed(corners(w, h, [a, b, a, b]));
    }
    case 'snip1Rect':
      return closed(corners(w, h, [0, Math.min(0.5, one(0.16667)) * small, 0, 0], true));
    case 'snip2SameRect': {
      const [a, b] = [Math.min(0.5, adj('adj1', 0.16667)) * small, Math.min(0.5, adj('adj2', 0)) * small];
      return closed(corners(w, h, [a, a, b, b], true));
    }
    case 'snip2DiagRect': {
      const [a, b] = [Math.min(0.5, adj('adj1', 0)) * small, Math.min(0.5, adj('adj2', 0.16667)) * small];
      return closed(corners(w, h, [a, b, a, b], true));
    }
    case 'foldedCorner':
      return closed(corners(w, h, [0, 0, Math.min(0.5, one(0.16667)) * small, 0], true));
    case 'octagon': {
      const r = Math.min(0.5, one(0.29289)) * small;
      return closed(corners(w, h, [r, r, r, r], true));
    }
    case 'plaque': {
      const r = Math.min(0.5, one(0.16667)) * small;
      return closed(`M0 ${f(r)}A${f(r)} ${f(r)} 0 0 0 ${f(r)} 0H${f(w - r)}A${f(r)} ${f(r)} 0 0 0 ${f(w)} ${f(r)}V${f(h - r)}A${f(r)} ${f(r)} 0 0 0 ${f(w - r)} ${f(h)}H${f(r)}A${f(r)} ${f(r)} 0 0 0 0 ${f(h - r)}Z`);
    }
    case 'ellipse':
    case 'flowChartConnector':
      return closed(ellipse(w / 2, h / 2, w / 2, h / 2));
    case 'donut': {
      const t = Math.min(0.5, one(0.25)) * small;
      return closed(ellipse(w / 2, h / 2, w / 2, h / 2) + ellipse(w / 2, h / 2, w / 2 - t, h / 2 - t, false));
    }
    case 'frame': {
      const t = Math.min(0.5, one(0.125)) * small;
      return closed(`M0 0H${f(w)}V${f(h)}H0ZM${f(t)} ${f(t)}V${f(h - t)}H${f(w - t)}V${f(t)}Z`);
    }
    case 'halfFrame': {
      const [a, b] = [adj('adj1', 0.33333) * small, adj('adj2', 0.33333) * small];
      return closed(poly([[0, 0], [w, 0], [w - (a * w) / h, a], [b, a], [b, h - (b * h) / w], [0, h]]));
    }
    case 'corner': {
      const [a, b] = [adj('adj1', 0.5) * small, adj('adj2', 0.5) * small];
      return closed(poly([[0, 0], [b, 0], [b, h - a], [w, h - a], [w, h], [0, h]]));
    }
    case 'diagStripe': {
      const a = one(0.5);
      return closed(poly([[0, h * a], [w * a, 0], [w, 0], [0, h]]));
    }
    case 'triangle':
    case 'flowChartExtract':
      return closed(poly([[w * Math.min(1, one(0.5)), 0], [w, h], [0, h]]));
    case 'flowChartMerge':
      return closed(poly([[0, 0], [w, 0], [w / 2, h]]));
    case 'rtTriangle':
      return closed(poly([[0, 0], [w, h], [0, h]]));
    case 'diamond':
    case 'flowChartDecision':
      return closed(poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]));
    case 'parallelogram': {
      const s = Math.min(w, one(0.25) * small);
      return closed(poly([[s, 0], [w, 0], [w - s, h], [0, h]]));
    }
    case 'flowChartInputOutput':
      return closed(poly([[w / 5, 0], [w, 0], [w * 0.8, h], [0, h]]));
    case 'trapezoid': {
      const s = Math.min(w / 2, one(0.25) * small);
      return closed(poly([[s, 0], [w - s, 0], [w, h], [0, h]]));
    }
    case 'flowChartManualOperation':
      return closed(poly([[0, 0], [w, 0], [w * 0.8, h], [w / 5, h]]));
    case 'flowChartManualInput':
      return closed(poly([[0, h / 5], [w, 0], [w, h], [0, h]]));
    case 'flowChartOffpageConnector':
      return closed(poly([[0, 0], [w, 0], [w, h * 0.8], [w / 2, h], [0, h * 0.8]]));
    case 'flowChartPreparation':
      return closed(poly([[w / 5, 0], [w * 0.8, 0], [w, h / 2], [w * 0.8, h], [w / 5, h], [0, h / 2]]));
    case 'flowChartDocument':
      return closed(`M0 0H${f(w)}V${f(h * 0.8)}C${f(w / 2)} ${f(h * 0.8)} ${f(w / 2)} ${f(h * 1.1)} 0 ${f(h * 0.93)}Z`);
    case 'flowChartDelay':
      return closed(`M0 0H${f(w / 2)}A${f(w / 2)} ${f(h / 2)} 0 0 1 ${f(w / 2)} ${f(h)}H0Z`);
    case 'pentagon':
    case 'hexagon':
      if (name === 'hexagon') {
        const s = Math.min(w / 2, one(0.25) * small);
        return closed(poly([[s, 0], [w - s, 0], [w, h / 2], [w - s, h], [s, h], [0, h / 2]]));
      }
      return closed(poly([[w / 2, 0], [w, h * 0.382], [w * 0.809, h], [w * 0.191, h], [0, h * 0.382]]));
    case 'homePlate': {
      const s = Math.min(w, one(0.5) * small);
      return closed(poly([[0, 0], [w - s, 0], [w, h / 2], [w - s, h], [0, h]]));
    }
    case 'chevron': {
      const s = Math.min(w, one(0.5) * small);
      return closed(poly([[0, 0], [w - s, 0], [w, h / 2], [w - s, h], [0, h], [s, h / 2]]));
    }
    case 'rightArrow':
    case 'leftArrow':
    case 'upArrow':
    case 'downArrow':
      return closed(pointing(w, h, name.replace('Arrow', '') as 'right', (a, b) => arrow(a, b, Math.min(1, adj('adj1', 0.5)), adj('adj2', 0.5))));
    case 'notchedRightArrow': {
      const outline = arrow(w, h, Math.min(1, adj('adj1', 0.5)), adj('adj2', 0.5));
      return closed(poly([...outline, [(outline[0]![1] === h / 2 ? 0 : h / 2 - outline[0]![1]) * adj('adj2', 0.5), h / 2]]));
    }
    case 'leftRightArrow':
    case 'upDownArrow':
      return closed(
        pointing(w, h, name === 'leftRightArrow' ? 'right' : 'down', (a, b) => {
          const [top, s] = [(b * (1 - Math.min(1, adj('adj1', 0.5)))) / 2, Math.min(a / 2, adj('adj2', 0.5) * Math.min(a, b))];
          return [[0, b / 2], [s, 0], [s, top], [a - s, top], [a - s, 0], [a, b / 2], [a - s, b], [a - s, b - top], [s, b - top], [s, b]];
        }),
      );
    case 'plus':
    case 'flowChartOr': {
      const t = Math.min(0.5, one(0.25)) * small;
      return closed(poly([[t, 0], [w - t, 0], [w - t, t], [w, t], [w, h - t], [w - t, h - t], [w - t, h], [t, h], [t, h - t], [0, h - t], [0, t], [t, t]]));
    }
    case 'mathPlus': {
      const [t, x, y] = [(one(0.2352) * small) / 2, w * 0.1325, h * 0.1325];
      const [cx, cy] = [w / 2, h / 2];
      return closed(poly([[cx - t, y], [cx + t, y], [cx + t, cy - t], [w - x, cy - t], [w - x, cy + t], [cx + t, cy + t], [cx + t, h - y], [cx - t, h - y], [cx - t, cy + t], [x, cy + t], [x, cy - t], [cx - t, cy - t]]));
    }
    case 'mathMinus': {
      const [t, x] = [(one(0.2352) * h) / 2, w * 0.1325];
      return closed(poly([[x, h / 2 - t], [w - x, h / 2 - t], [w - x, h / 2 + t], [x, h / 2 + t]]));
    }
    case 'star4':
      return closed(star(w, h, 4, one(0.125)));
    case 'star5':
      return closed(star(w * 1.0515, h * 1.1056, 5, one(0.19098)).replace(/([\d.-]+) ([\d.-]+)/g, (_, x: string, y: string) => `${f(Number(x) - w * 0.02575)} ${y}`));
    case 'star6':
      return closed(star(w, h, 6, one(0.28868)));
    case 'star7':
    case 'star8':
    case 'star10':
    case 'star12':
    case 'star16':
    case 'star24':
    case 'star32':
      return closed(star(w, h, Number(name.slice(4)), one(0.375)));
    case 'irregularSeal1':
    case 'irregularSeal2':
      return closed(star(w, h, 12, 0.33));
    case 'heart':
      return closed(`M${f(w / 2)} ${f(h / 4)}C${f(w * 0.708)} ${f(-h / 3)} ${f(w * 1.521)} ${f(h / 4)} ${f(w / 2)} ${f(h)}C${f(-w * 0.521)} ${f(h / 4)} ${f(w * 0.292)} ${f(-h / 3)} ${f(w / 2)} ${f(h / 4)}Z`);
    case 'teardrop':
      return closed(`M${f(w / 2)} 0H${f(w)}V${f(h / 2)}A${f(w / 2)} ${f(h / 2)} 0 1 1 ${f(w / 2)} 0Z`);
    case 'moon':
      return closed(`M${f(w)} 0A${f(w)} ${f(h / 2)} 0 0 0 ${f(w)} ${f(h)}A${f(w * 0.6)} ${f(h * 0.55)} 0 0 1 ${f(w)} 0Z`);
    case 'cloud':
    case 'cloudCallout': {
      const at = (x: number, y: number) => `${f(w * x)} ${f(h * y)}`;
      return closed(`M${at(0.1, 0.35)}C${at(0.08, 0.12)} ${at(0.27, 0)} ${at(0.34, 0.12)}C${at(0.42, -0.02)} ${at(0.55, 0)} ${at(0.6, 0.09)}C${at(0.7, -0.03)} ${at(0.88, 0.03)} ${at(0.88, 0.2)}C${at(1.0, 0.27)} ${at(1.02, 0.45)} ${at(0.93, 0.55)}C${at(0.95, 0.76)} ${at(0.8, 0.85)} ${at(0.7, 0.79)}C${at(0.65, 1.0)} ${at(0.45, 1.04)} ${at(0.38, 0.9)}C${at(0.26, 1.0)} ${at(0.1, 0.92)} ${at(0.12, 0.76)}C${at(-0.02, 0.72)} ${at(-0.03, 0.42)} ${at(0.1, 0.35)}Z`);
    }
    case 'can':
    case 'flowChartMagneticDisk': {
      const r = (Math.min(1, one(0.25)) * small) / 2;
      return closed(`M0 ${f(r)}A${f(w / 2)} ${f(r)} 0 0 1 ${f(w)} ${f(r)}V${f(h - r)}A${f(w / 2)} ${f(r)} 0 0 1 0 ${f(h - r)}ZM${f(w)} ${f(r)}A${f(w / 2)} ${f(r)} 0 0 1 0 ${f(r)}`);
    }
    case 'cube': {
      const s = Math.min(1, one(0.25)) * small;
      return closed(`${poly([[s, 0], [w, 0], [w, h - s], [w - s, h], [0, h], [0, s]])}M0 ${f(s)}H${f(w - s)}V${f(h)}M${f(w - s)} ${f(s)}L${f(w)} 0`);
    }
    case 'pie':
    case 'chord':
    case 'arc': {
      // These two are angles, in 60000ths of a degree like all angles in the file.
      const usual = name === 'pie' ? [0, 270] : name === 'chord' ? [45, 270] : [270, 0];
      const [from, to] = [adj('adj1', (usual[0]! * 60_000) / 100_000), adj('adj2', (usual[1]! * 60_000) / 100_000)].map((v) => (v * 100_000) / 60_000) as [number, number];
      const start = { x: w / 2 + (w / 2) * Math.cos(from * RAD), y: h / 2 + (h / 2) * Math.sin(from * RAD) };
      const move = `M${f(start.x)} ${f(start.y)}`;
      const d = move + arc(start, w / 2, h / 2, from, (((to - from) % 360) + 360) % 360 || 360);
      return name === 'arc' ? { d, open: true } : closed(`${d}${name === 'pie' ? `L${f(w / 2)} ${f(h / 2)}` : ''}Z`);
    }
    case 'blockArc': {
      const angle = (key: string, usual: number) => (adj(key, (usual * 60_000) / 100_000) * 100_000) / 60_000;
      const [from, to, t] = [angle('adj1', 180), angle('adj2', 0), Math.min(0.5, adj('adj3', 0.25)) * small];
      const sweep = (((to - from) % 360) + 360) % 360 || 360;
      const on = (rx: number, ry: number, a: number) => ({ x: w / 2 + rx * Math.cos(a * RAD), y: h / 2 + ry * Math.sin(a * RAD) });
      const [outer, inner] = [on(w / 2, h / 2, from), on(w / 2 - t, h / 2 - t, from + sweep)];
      return closed(`M${f(outer.x)} ${f(outer.y)}${arc(outer, w / 2, h / 2, from, sweep)}L${f(inner.x)} ${f(inner.y)}${arc(inner, w / 2 - t, h / 2 - t, from + sweep, -sweep)}Z`);
    }
    case 'leftBracket':
      return { d: `M${f(w)} 0A${f(w)} ${f(small * 0.0833)} 0 0 0 0 ${f(small * 0.0833)}V${f(h - small * 0.0833)}A${f(w)} ${f(small * 0.0833)} 0 0 0 ${f(w)} ${f(h)}`, open: true };
    case 'rightBracket':
      return { d: `M0 0A${f(w)} ${f(small * 0.0833)} 0 0 1 ${f(w)} ${f(small * 0.0833)}V${f(h - small * 0.0833)}A${f(w)} ${f(small * 0.0833)} 0 0 1 0 ${f(h)}`, open: true };
    case 'leftBrace':
    case 'rightBrace': {
      const [x, m] = [(v: number) => f(name === 'leftBrace' ? w * v : w * (1 - v)), h * Math.min(1, adj('adj2', 0.5))];
      const q = Math.min(m, h - m, small * 0.5 * 0.5);
      return { d: `M${x(1)} 0Q${x(0.5)} 0 ${x(0.5)} ${f(q)}V${f(m - q)}Q${x(0.5)} ${f(m)} ${x(0)} ${f(m)}Q${x(0.5)} ${f(m)} ${x(0.5)} ${f(m + q)}V${f(h - q)}Q${x(0.5)} ${f(h)} ${x(1)} ${f(h)}`, open: true };
    }
    case 'wedgeRectCallout':
    case 'wedgeRoundRectCallout':
    case 'wedgeEllipseCallout': {
      const tip: [number, number] = [w / 2 + adj('adj1', -0.20833) * w, h / 2 + adj('adj2', 0.625) * h];
      const body = name === 'wedgeEllipseCallout' ? ellipsePoints(w, h) : boxPoints(w, h, name === 'wedgeRectCallout' ? 0 : small * 0.16667);
      const reach = Math.max(0, -tip[0], -tip[1], tip[0] - w, tip[1] - h);
      // Seen from the middle, the points toward the tip make way for it.
      const angle = ([x, y]: [number, number]) => Math.atan2((y - h / 2) / h, (x - w / 2) / w) / RAD;
      const away = (point: [number, number]) => Math.abs(((angle(point) - angle(tip) + 540) % 360) - 180);
      const open = body.findIndex((point, i) => away(point) < 11 && away(body.at(i - 1)!) >= 11);
      if (open < 0) return closed(poly(body));
      const turned = [...body.slice(open), ...body.slice(0, open)];
      return { d: poly([tip, ...turned.filter((point) => away(point) >= 11)]), reach };
    }
    case 'line':
    case 'straightConnector1':
      return { d: `M0 0L${f(w)} ${f(h)}`, open: true };
    case 'bentConnector2':
      return { d: `M0 0H${f(w)}V${f(h)}`, open: true };
    case 'bentConnector3':
    case 'bentConnector4':
    case 'bentConnector5': {
      const x = f(w * adj('adj1', 0.5));
      return { d: `M0 0H${x}V${f(h)}H${f(w)}`, open: true };
    }
    case 'curvedConnector2':
      return { d: `M0 0Q${f(w)} 0 ${f(w)} ${f(h)}`, open: true };
    case 'curvedConnector3':
    case 'curvedConnector4':
    case 'curvedConnector5': {
      const x = w * adj('adj1', 0.5);
      return { d: `M0 0C${f(x)} 0 ${f(x)} ${f(h)} ${f(w)} ${f(h)}`, open: true };
    }
    default:
      return null;
  }
}

// ---------- Freeform shapes ----------

/** The numbers a freeform shape works out for itself (a:gdLst), with the names every shape knows. */
function guides(geometry: Node, w: number, h: number): (name: string) => number {
  const small = Math.min(w, h);
  const known: Record<string, number> = { l: 0, t: 0, r: w, b: h, w, h, hc: w / 2, vc: h / 2, ss: small, ls: Math.max(w, h), cd2: 10_800_000, cd4: 5_400_000, cd8: 2_700_000, '3cd4': 16_200_000 };
  for (const n of [2, 3, 4, 5, 6, 8, 10, 12, 16, 32]) Object.assign(known, { [`wd${n}`]: w / n, [`hd${n}`]: h / n, [`ssd${n}`]: small / n });
  const value = (name: string): number => {
    const own = known[name];
    if (own !== undefined) return own;
    const number = Number(name);
    return Number.isFinite(number) ? number : 0;
  };
  const angle = (v: number) => (v / 60_000) * RAD;
  for (const guide of [...kids(kid(geometry, 'avLst'), 'gd'), ...kids(kid(geometry, 'gdLst'), 'gd')]) {
    const [op = '', ...names] = (attr(guide, 'fmla') ?? '').trim().split(/\s+/);
    const [a = 0, b = 0, c = 0] = names.map(value);
    const results: Record<string, () => number> = {
      val: () => a,
      '*/': () => (c ? (a * b) / c : 0),
      '+-': () => a + b - c,
      '+/': () => (c ? (a + b) / c : 0),
      '?:': () => (a > 0 ? b : c),
      abs: () => Math.abs(a),
      at2: () => (Math.atan2(b, a) / RAD) * 60_000,
      cat2: () => a * Math.cos(Math.atan2(c, b)),
      sat2: () => a * Math.sin(Math.atan2(c, b)),
      cos: () => a * Math.cos(angle(b)),
      sin: () => a * Math.sin(angle(b)),
      tan: () => a * Math.tan(angle(b)),
      max: () => Math.max(a, b),
      min: () => Math.min(a, b),
      mod: () => Math.hypot(a, b, c),
      pin: () => Math.max(a, Math.min(c, b)),
      sqrt: () => Math.sqrt(Math.max(0, a)),
    };
    known[attr(guide, 'name') ?? ''] = results[op]?.() ?? 0;
  }
  return value;
}

/** A freeform shape (a:custGeom) in a box of w x h px; `emu` = px per EMU. */
export function customOutline(geometry: Node, w: number, h: number, emu: number): Outline | null {
  // Without a size of its own a path is written in the units of the file.
  const value = guides(geometry, w / emu, h / emu);
  let d = '';
  let open = true;
  for (const path of kids(kid(geometry, 'pathLst'), 'path')) {
    const [pw, ph] = [num(path, 'w') || w / emu, num(path, 'h') || h / emu];
    const [sx, sy] = [w / pw, h / ph];
    if (attr(path, 'fill') !== 'none') open = false;
    const at = { x: 0, y: 0 };
    let start = { x: 0, y: 0 };
    for (const step of kids(path)) {
      const points = kids(step, 'pt').map((pt) => ({ x: value(attr(pt, 'x') ?? '0') * sx, y: value(attr(pt, 'y') ?? '0') * sy }));
      const last = points.at(-1);
      const list = points.map((p) => `${f(p.x)} ${f(p.y)}`).join(' ');
      switch (nameOf(step)) {
        case 'moveTo':
          d += `M${list}`;
          if (last) start = { ...last };
          break;
        case 'lnTo':
          d += `L${list}`;
          break;
        case 'cubicBezTo':
          if (points.length === 3) d += `C${list}`;
          break;
        case 'quadBezTo':
          if (points.length === 2) d += `Q${list}`;
          break;
        case 'arcTo': {
          const read = (name: string) => value(attr(step, name) ?? '0');
          d += arc(at, read('wR') * sx, read('hR') * sy, read('stAng') / 60_000, read('swAng') / 60_000);
          break;
        }
        case 'close':
          d += 'Z';
          Object.assign(at, start);
          break;
      }
      if (last) Object.assign(at, last);
    }
  }
  return d ? { d, open } : null;
}
