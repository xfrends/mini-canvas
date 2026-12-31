/** Colors and fills of a PowerPoint file: theme colors by name, made lighter or darker, gradients. */
import { resolveColor } from '../render-png.ts';
import { attr, kid, kids, nameOf, num, type Node } from './package.ts';

export interface Color {
  /** "#RRGGBB" */
  hex: string;
  alpha: number;
}

export interface Theme {
  /** dk1, lt1, dk2, lt2, accent1..6, hlink, folHlink -> "#RRGGBB" */
  colors: Record<string, string>;
  fonts: { major: string; minor: string };
  /** The theme's own fills, lines and backgrounds, which shapes pick by number. */
  fills: Node[];
  lines: Node[];
  backgrounds: Node[];
}

/** What a color name means here: the theme, and which of its colors is text and which background. */
export interface Palette {
  theme: Theme;
  /** tx1 -> dk1, bg1 -> lt1, ... */
  map: Record<string, string>;
  /** The color a theme fill is drawn in ("phClr"). */
  own?: Color;
}

const DEFAULT_MAP = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };
const OFFICE = { dk1: '#000000', lt1: '#FFFFFF', dk2: '#44546A', lt2: '#E7E6E6', accent1: '#4472C4', accent2: '#ED7D31', accent3: '#A5A5A5', accent4: '#FFC000', accent5: '#5B9BD5', accent6: '#70AD47', hlink: '#0563C1', folHlink: '#954F72' };

export function readTheme(root: Node | null): Theme {
  const elements = kid(root, 'themeElements');
  const colors: Record<string, string> = { ...OFFICE };
  for (const entry of kids(kid(elements, 'clrScheme'))) {
    const value = kids(entry)[0];
    const hex = value && (attr(value, 'lastClr') ?? attr(value, 'val'));
    if (hex && /^[0-9a-f]{6}$/i.test(hex)) colors[nameOf(entry)] = `#${hex.toUpperCase()}`;
  }
  const font = (kind: string) => attr(kid(elements, 'fontScheme', kind, 'latin'), 'typeface') ?? '';
  const format = kid(elements, 'fmtScheme');
  return {
    colors,
    fonts: { major: font('majorFont'), minor: font('minorFont') },
    fills: kids(kid(format, 'fillStyleLst')),
    lines: kids(kid(format, 'lnStyleLst')),
    backgrounds: kids(kid(format, 'bgFillStyleLst')),
  };
}

/** The color names of a master (its clrMap), changed by a layout or slide that has its own. */
export function readMap(clrMap: Node | undefined, before: Record<string, string> = DEFAULT_MAP): Record<string, string> {
  if (!clrMap) return before;
  return { ...before, ...Object.fromEntries([...clrMap.attributes].map(({ name, value }) => [name, value])) };
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(clamp(v) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const encoded = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

function toHsl([r, g, b]: [number, number, number]): [number, number, number] {
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
  const [l, d] = [(max + min) / 2, max - min];
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function fromHsl([h, s, l]: [number, number, number]): number[] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const at = (n: number) => {
    const k = (n + h / 60) % 6;
    return l - c / 2 + c * clamp(Math.min(Math.abs(k - 3) - 1, 1));
  };
  return [at(0), at(4), at(2)];
}

/** Lighter, darker, more transparent...: the changes written inside a color, one after another. */
function changed(color: Color, changes: Node[]): Color {
  let { hex, alpha } = color;
  for (const change of changes) {
    const value = (num(change, 'val') ?? 100_000) / 100_000;
    const rgb = channels(hex);
    const hsl = toHsl(rgb);
    const adjust = (i: 1 | 2, next: number) => {
      hsl[i] = clamp(next);
      hex = toHex(fromHsl(hsl));
    };
    switch (nameOf(change)) {
      case 'alpha':
        alpha = clamp(value);
        break;
      case 'alphaMod':
        alpha = clamp(alpha * value);
        break;
      case 'lumMod':
        adjust(2, hsl[2] * value);
        break;
      case 'lumOff':
        adjust(2, hsl[2] + value);
        break;
      case 'satMod':
        adjust(1, hsl[1] * value);
        break;
      case 'satOff':
        adjust(1, hsl[1] + value);
        break;
      case 'shade':
        hex = toHex(rgb.map((v) => encoded(linear(v) * value)));
        break;
      case 'tint':
        hex = toHex(rgb.map((v) => encoded(linear(v) * value + (1 - value))));
        break;
      case 'gray':
        hex = toHex(Array(3).fill(rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11) as number[]);
        break;
      case 'inv':
        hex = toHex(rgb.map((v) => 1 - v));
        break;
    }
  }
  return { hex, alpha };
}

/** The color written in a node (its a:srgbClr, a:schemeClr, ... child); undefined if it has none. */
export function colorIn(node: Node | null | undefined, palette: Palette): Color | undefined {
  for (const entry of kids(node)) {
    const value = attr(entry, 'val') ?? '';
    let base: Color | undefined;
    switch (nameOf(entry)) {
      case 'srgbClr':
        if (/^[0-9a-f]{6}$/i.test(value)) base = { hex: `#${value.toUpperCase()}`, alpha: 1 };
        break;
      case 'schemeClr':
        if (value === 'phClr') base = palette.own ?? { hex: palette.theme.colors.accent1!, alpha: 1 };
        else base = { hex: palette.theme.colors[palette.map[value] ?? value] ?? '#000000', alpha: 1 };
        break;
      case 'sysClr':
        base = { hex: `#${(attr(entry, 'lastClr') ?? (value === 'window' ? 'FFFFFF' : '000000')).toUpperCase()}`, alpha: 1 };
        break;
      case 'prstClr': {
        // The CSS names, some of them shortened: dkBlue, ltGray, medPurple.
        const name = value.replace(/^dk/, 'dark').replace(/^lt/, 'light').replace(/^med(?=[A-Z])/, 'medium');
        base = { hex: `#${resolveColor(name).hex}`, alpha: 1 };
        break;
      }
      case 'scrgbClr':
        base = { hex: toHex(['r', 'g', 'b'].map((c) => encoded((num(entry, c) ?? 0) / 100_000))), alpha: 1 };
        break;
      case 'hslClr':
        base = { hex: toHex(fromHsl([(num(entry, 'hue') ?? 0) / 60_000, (num(entry, 'sat') ?? 0) / 100_000, (num(entry, 'lum') ?? 0) / 100_000])), alpha: 1 };
        break;
    }
    if (base) return changed(base, kids(entry));
  }
  return undefined;
}

export type Fill =
  | { kind: 'none' }
  | { kind: 'solid'; color: Color }
  /** `angle`: where it runs to, degrees clockwise (0 = to the right); `radial` = from the middle outward. */
  | { kind: 'gradient'; stops: { at: number; color: Color }[]; angle: number; radial: boolean }
  | { kind: 'image'; blip: Node };

/** The fill a node says it has (spPr, tcPr, bgPr, ln, rPr); undefined if it says nothing about it. */
export function fillIn(node: Node | null | undefined, palette: Palette): Fill | undefined {
  for (const entry of kids(node)) {
    const fill = fillFrom(entry, palette);
    if (fill) return fill;
  }
  return undefined;
}

export function fillFrom(entry: Node | undefined, palette: Palette): Fill | undefined {
  if (!entry) return undefined;
  switch (nameOf(entry)) {
    case 'noFill':
      return { kind: 'none' };
    case 'solidFill': {
      const color = colorIn(entry, palette);
      return color ? { kind: 'solid', color } : undefined;
    }
    case 'gradFill': {
      const stops = kids(kid(entry, 'gsLst'), 'gs')
        .flatMap((stop) => {
          const color = colorIn(stop, palette);
          return color ? [{ at: (num(stop, 'pos') ?? 0) / 100_000, color }] : [];
        })
        .sort((a, b) => a.at - b.at);
      if (stops.length === 0) return undefined;
      if (stops.length === 1) return { kind: 'solid', color: stops[0]!.color };
      return { kind: 'gradient', stops, angle: (num(kid(entry, 'lin'), 'ang') ?? 5_400_000) / 60_000, radial: !!kid(entry, 'path') };
    }
    case 'pattFill': {
      // A pattern of two colors, seen from a distance: mostly the back one.
      const [front, back] = [colorIn(kid(entry, 'fgClr'), palette), colorIn(kid(entry, 'bgClr'), palette)];
      const color = back ?? front;
      if (!color || !front || !back) return color ? { kind: 'solid', color } : undefined;
      const [a, b] = [channels(front.hex), channels(back.hex)];
      return { kind: 'solid', color: { hex: toHex(a.map((v, i) => v * 0.35 + b[i]! * 0.65)), alpha: back.alpha } };
    }
    case 'blipFill':
      return { kind: 'image', blip: entry };
    default:
      return undefined;
  }
}

export interface Line {
  color: Color;
  /** In EMU. */
  width: number;
  dash: boolean;
  /** Arrowheads at its start and end. */
  head: boolean;
  tail: boolean;
}

/** An outline from the nodes that may describe it, the nearest first; null = there is none. */
export function lineOf(nodes: (Node | undefined)[], palette: Palette): Line | null {
  const given = nodes.filter((n): n is Node => !!n);
  let color: Color | undefined;
  for (const node of given) {
    const fill = fillIn(node, palette);
    if (!fill) continue;
    if (fill.kind === 'none') return null;
    if (fill.kind === 'image') continue;
    color = fill.kind === 'solid' ? fill.color : fill.stops[0]!.color;
    break;
  }
  if (!color) return null;
  const first = (read: (node: Node) => string | undefined) => given.map(read).find((v) => v !== undefined);
  const width = given.map((node) => num(node, 'w')).find((v) => v !== undefined) ?? 9525;
  if (width === 0) return null;
  const arrow = (end: string) => (first((node) => attr(kid(node, end), 'type')) ?? 'none') !== 'none';
  return { color, width, dash: (first((node) => attr(kid(node, 'prstDash'), 'val')) ?? 'solid') !== 'solid', head: arrow('headEnd'), tail: arrow('tailEnd') };
}
