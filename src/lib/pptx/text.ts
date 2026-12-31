/**
 * The text of a PowerPoint shape as canvas texts. PowerPoint breaks lines by itself, and lets the
 * style change in the middle of one; a canvas text has one style and only the line breaks written
 * in it. So the lines are laid out here, and lines that look the same become one text again.
 */
import { elementInputSchema, type ElementInput } from '../canvas.ts';
import { createTextMeasure } from '../render-png.ts';
import { colorIn, fillIn, type Color, type Palette } from './color.ts';
import { attr, flag, kid, kids, nameOf, num, type Node } from './package.ts';

export type Family = 'sans' | 'serif' | 'mono';

/** Longest text one element can hold (elementInputSchema). */
const MAX_TEXT = 500;
/** Distance between lines at single spacing, as a share of the font size. */
const LINE = 1.2;

// ---------- Fonts ----------

const MONO = /mono|consol|courier|code|typewriter|menlo/i;
const SERIF = /times|georgia|garamond|cambria|palatino|book antiqua|bookman|baskerville|didot|bodoni|playfair|merriweather|lora|serif(?! ?sans)|roman|century(?! gothic)|constantia|slab|minion|caslon|cormorant|crimson/i;

export const familyOf = (face: string): Family => (MONO.test(face) ? 'mono' : /sans/i.test(face) || !SERIF.test(face) ? 'sans' : 'serif');

/**
 * How wide the letters of a typeface are next to the one the canvas draws in its place. Text is set
 * smaller by this, so that it fills its lines the way it did.
 */
const WIDTHS: [RegExp, number][] = [
  [/narrow|condensed|impact|oswald|bebas|league gothic|anton/i, 0.8],
  [/calibri|carlito|garamond|gill sans|corbel|candara/i, 0.88],
  [/lato|dosis|tw cen/i, 0.92],
  [/verdana|montserrat|poppins|georgia|merriweather|bookman|century gothic|raleway|lexend/i, 1.05],
  [/open sans|noto sans|times|cambria|liberation/i, 1],
];
const widthOf = (face: string): number => WIDTHS.find(([name]) => name.test(face))?.[1] ?? (familyOf(face) === 'sans' ? 0.95 : 1);

/** Width of a text in px. Every letter is measured once and the widths are added up. */
export type Measure = (text: string, style: Pick<Style, 'size' | 'bold' | 'family' | 'caps' | 'spacing'>) => number;

const advances = new Map<string, number>();
export async function letterMeasure(): Promise<Measure> {
  const measure = await createTextMeasure();
  return (text, { size, bold, family, caps, spacing }) => {
    let width = 0;
    for (const letter of caps ? text.toUpperCase() : text) {
      const key = `${family}${bold ? 'b' : 'r'}${letter}`;
      let advance = advances.get(key);
      if (advance === undefined) {
        // Between two bars, so that the empty sides of the letter (or a space) count too.
        advance = Math.max(0, measure(`|${letter}|`, 100, bold, family) - measure('||', 100, bold, family)) / 100;
        if (advances.size < 20_000) advances.set(key, advance);
      }
      width += (advance + spacing) * size;
    }
    return width;
  };
}

// ---------- Style ----------

export interface Style {
  /** Letter size in px as drawn on the canvas, and as it was in the file (which sets the line height). */
  size: number;
  full: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  caps: boolean;
  family: Family;
  color: Color;
  /** Extra space between letters, as a share of the size. */
  spacing: number;
}

const sameStyle = (a: Style, b: Style) =>
  a.size === b.size && a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.strike === b.strike && a.caps === b.caps && a.family === b.family && a.color.hex === b.color.hex && a.color.alpha === b.color.alpha && a.spacing === b.spacing;

export interface TextSetup {
  palette: Palette;
  measure: Measure;
  /** Canvas px per EMU. */
  scale: number;
  /** The number of the slide, for a page number. */
  slide: number;
  /**
   * Where paragraph and letter styles come from after the text itself, nearest first: list styles
   * (a:lstStyle and the like) of the shape, its layout, its master, the presentation.
   */
  lists: (Node | undefined)[];
  /** Text settings (a:bodyPr), nearest first. */
  bodies: (Node | undefined)[];
  /** Color and weight that hold unless the text says otherwise (a table's header, a shape's style). */
  color?: Color;
  bold?: boolean;
  /** Extra letters size factor. */
  zoom?: number;
}

interface Piece {
  text: string;
  style: Style;
}
interface Line {
  pieces: { text: string; style: Style; x: number; width: number }[];
  /** Left edge and width of the space the line stands in. */
  left: number;
  room: number;
  width: number;
  height: number;
  before: number;
  align: 'left' | 'center' | 'right';
  bullet?: { text: string; style: Style; x: number };
}

const BULLETS = new Set(['•', '–', '—', '-', '*', '·', '○', '»', '›', '→', '+', '>']);
/** Symbol fonts use ordinary letters for their signs: only signs every font has are kept. */
const bulletSign = (char: string) => (BULLETS.has(char) ? char : char === 'ü' || char === '\uf0fc' ? '✓' : '•');

const ROMAN: [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
function roman(n: number): string {
  let out = '';
  for (const [value, sign] of ROMAN) for (; n >= value; n -= value) out += sign;
  return out;
}
function numbered(type: string, n: number): string {
  let sign = String(n);
  if (type.startsWith('alpha')) sign = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1);
  if (type.startsWith('roman')) sign = roman(n);
  if (type.includes('Uc')) sign = sign.toUpperCase();
  return type.endsWith('ParenBoth') ? `(${sign})` : type.endsWith('ParenR') ? `${sign})` : type.endsWith('Plain') ? sign : `${sign}.`;
}

/** Everything between the tags of a:t; line breaks inside it count as spaces. */
const wordsOf = (run: Node) => (kid(run, 't')?.textContent ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\u000b/g, ' ');

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Canvas texts for the a:txBody `body`, standing in `box`. `height` is what the text takes up. */
export function layoutText(body: Node | undefined, box: Box, setup: TextSetup): { texts: ElementInput[]; height: number } {
  const paragraphs = kids(body, 'p');
  if (!paragraphs.some((p) => kids(p).some((run) => ['r', 'fld'].includes(nameOf(run)) && wordsOf(run).trim()))) return { texts: [], height: 0 };

  const { scale } = setup;
  const bodies = [kid(body, 'bodyPr'), ...setup.bodies].filter((n): n is Node => !!n);
  const setting = (name: string) => bodies.map((b) => attr(b, name)).find((v) => v !== undefined);
  const inset = (name: string, usual: number) => (Number(setting(name) ?? usual) || 0) * scale;
  const [left, right, top, bottom] = [inset('lIns', 91_440), inset('rIns', 91_440), inset('tIns', 45_720), inset('bIns', 45_720)];
  const room = Math.max(1, box.width - left - right);
  const tall = box.height - top - bottom;
  const wrap = setting('wrap') !== 'none';
  const anchor = setting('anchor') ?? 't';
  const columns = Math.min(4, Math.max(1, Number(setting('numCol') ?? 1) || 1));
  const fit = bodies.map((b) => kid(b, 'normAutofit')).find(Boolean);
  const shrunk = (num(fit, 'fontScale') ?? 100_000) / 100_000;
  const tighter = (num(fit, 'lnSpcReduction') ?? 0) / 100_000;

  const gap = columns > 1 ? inset('spcCol', 0) || room * 0.04 : 0;
  const column = (room - gap * (columns - 1)) / columns;
  const lay = (zoom: number) => layLines(paragraphs, { ...setup, zoom: (setup.zoom ?? 1) * shrunk * zoom }, column, wrap, tighter);
  const heightOf = (lines: Line[]) => lines.reduce((sum, line) => sum + line.before + line.height, 0) - (lines[0]?.before ?? 0);

  // Letters of another typeface can need a line more than they had: then a little smaller, down to a point.
  let lines = lay(1);
  if (wrap && tall > 0 && !kid(bodies[0], 'spAutoFit')) {
    for (let zoom = 0.96; zoom > 0.75 && heightOf(lines) > tall * columns * 1.03; zoom -= 0.04) lines = lay(zoom);
  }
  const height = heightOf(lines);

  const texts: ElementInput[] = [];
  const perColumn = columns > 1 ? Math.max(height / columns, tall) : Infinity;
  let x = box.x + left;
  let y = box.y + top;
  if (columns === 1) y = anchor === 'ctr' ? box.y + top + (tall - height) / 2 : anchor === 'b' ? box.y + box.height - bottom - height : y;
  const startY = y;
  let open: { lines: Line[]; y: number; x: number } | null = null;
  const flush = () => {
    if (open) texts.push(...asTexts(open.lines, open.x, open.y, setup.measure));
    open = null;
  };
  lines.forEach((line, i) => {
    if (i > 0) y += line.before;
    if (y - startY + line.height > perColumn * 1.02 && y > startY) {
      flush();
      x += column + gap;
      y = startY;
    }
    if (line.bullet) texts.push(textElement([line.bullet.text], line.bullet.style, { x: x + line.bullet.x, y, width: setup.measure(line.bullet.text, line.bullet.style) * 1.05 + 1, height: line.height }, 'left'));
    const before = open?.lines.at(-1);
    if (!before || !sameLook(before, line) || line.before > 0.5 || line.bullet || open!.lines.reduce((sum, l) => sum + (l.pieces[0]?.text.length ?? 0) + 1, 0) + (line.pieces[0]?.text.length ?? 0) > MAX_TEXT) {
      flush();
      open = { lines: [line], y, x };
    } else open!.lines.push(line);
    y += line.height;
  });
  flush();
  return { texts, height: height + top + bottom };
}

/** Two lines that can be lines of one canvas text. */
const sameLook = (a: Line, b: Line) =>
  a.pieces.length === 1 && b.pieces.length === 1 && a.align === b.align && Math.abs(a.left - b.left) < 0.5 && Math.abs(a.room - b.room) < 0.5 && Math.abs(a.height - b.height) < 0.5 && sameStyle(a.pieces[0]!.style, b.pieces[0]!.style);

function asTexts(lines: Line[], x: number, y: number, measure: Measure): ElementInput[] {
  const [first] = lines;
  if (!first || first.pieces.length === 0) return [];
  const height = lines.reduce((sum, line) => sum + line.height, 0);
  if (first.pieces.length === 1) {
    const width = Math.max(first.room, ...lines.map((line) => line.width + 1));
    const at = first.align === 'center' ? x + first.left + (first.room - width) / 2 : first.align === 'right' ? x + first.left + first.room - width : x + first.left;
    return [textElement(lines.map((line) => line.pieces[0]!.text), first.pieces[0]!.style, { x: at, y, width, height }, first.align)];
  }
  // Pieces of several styles on one line stand on the same baseline.
  const largest = Math.max(...first.pieces.map((piece) => piece.style.size));
  return first.pieces.filter((piece) => piece.text.trim()).map((piece) => {
    // Spaces at the start of a text are not drawn: it starts after them instead.
    const blank = measure(/^\s*/.exec(piece.text)![0], piece.style);
    return textElement([piece.text.trim()], piece.style, { x: x + piece.x + blank, y: y + (largest - piece.style.size) * 0.35, width: piece.width - blank + 1, height: first.height }, 'left');
  });
}

function textElement(rows: string[], style: Style, box: Box, align: Line['align']): ElementInput {
  const pitch = box.height / rows.length;
  // One line has the height of its letters; several also say how far they are apart.
  const lineSpacing = Math.min(3, Math.max(0.7, (pitch * 0.8) / style.size));
  const height = rows.length > 1 ? (style.size * rows.length * lineSpacing) / 0.8 : style.size / 0.8;
  return elementInputSchema.parse({
    type: 'text',
    x: box.x,
    y: box.y + (box.height - height) / 2,
    width: Math.max(1, box.width),
    height,
    text: rows.join('\n').slice(0, MAX_TEXT),
    fill: style.color.hex,
    opacity: style.color.alpha,
    fontFamily: style.family,
    bold: style.bold,
    italic: style.italic,
    underline: style.underline,
    strike: style.strike,
    uppercase: style.caps,
    align,
    ...(rows.length > 1 && Math.abs(lineSpacing - 1) > 0.01 ? { lineSpacing } : {}),
    ...(Math.abs(style.spacing) > 0.002 ? { letterSpacing: Math.min(1, Math.max(-0.1, style.spacing)) } : {}),
  });
}

/** Break the paragraphs into lines that fit in `room` px. */
function layLines(paragraphs: Node[], setup: TextSetup, room: number, wrap: boolean, tighter: number): Line[] {
  const { palette, scale, measure } = setup;
  const point = 12_700 * scale;
  const out: Line[] = [];
  const counts: number[] = [];
  /** Space the paragraph before asks for under it. */
  let after = 0;
  for (const paragraph of paragraphs) {
    const own = kid(paragraph, 'pPr');
    const level = Math.min(8, Math.max(0, num(own, 'lvl') ?? 0));
    const levels = setup.lists.flatMap((list) => [kid(list, `lvl${level + 1}pPr`), kid(list, 'defPPr')]).filter((n): n is Node => !!n);
    const sources = own ? [own, ...levels] : levels;
    const setting = (name: string) => sources.map((s) => num(s, name)).find((v) => v !== undefined);
    const part = (name: string) => sources.map((s) => kid(s, name)).find(Boolean);
    const defaults = levels.map((s) => kid(s, 'defRPr'));

    const styleFor = (run: Node | undefined): Style => {
      const at = [run, ...defaults].filter((n): n is Node => !!n);
      const read = <T>(get: (n: Node) => T | undefined) => at.map(get).find((v) => v !== undefined);
      let face = read((n) => attr(kid(n, 'latin'), 'typeface')) ?? '+mn-lt';
      if (face.startsWith('+')) face = face.startsWith('+mj') ? palette.theme.fonts.major : palette.theme.fonts.minor;
      const colorOf = (n: Node) => {
        const fill = fillIn(n, palette);
        return fill?.kind === 'solid' ? fill.color : fill?.kind === 'gradient' ? fill.stops[0]!.color : undefined;
      };
      const baseline = read((n) => num(n, 'baseline')) ?? 0;
      const full = ((read((n) => num(n, 'sz')) ?? 1800) / 100) * point * (setup.zoom ?? 1);
      const size = full * widthOf(face) * (baseline ? 0.66 : 1);
      const spacing = ((read((n) => num(n, 'spc')) ?? 0) / 100) * point;
      return {
        size,
        full,
        bold: (run && flag(run, 'b')) ?? setup.bold ?? read((n) => flag(n, 'b')) ?? false,
        italic: read((n) => flag(n, 'i')) ?? false,
        underline: (read((n) => attr(n, 'u')) ?? 'none') !== 'none',
        strike: (read((n) => attr(n, 'strike')) ?? 'noStrike') !== 'noStrike',
        caps: read((n) => attr(n, 'cap')) === 'all',
        family: familyOf(face),
        color: (run && colorOf(run)) ?? (run && kid(run, 'hlinkClick') ? named('hlink', palette) : undefined) ?? setup.color ?? read(colorOf) ?? named('tx1', palette),
        spacing: spacing / Math.max(1, size),
      };
    };

    // The paragraph as pieces of one style, in rows that end where the user broke the line.
    const rows: Piece[][] = [[]];
    for (const run of kids(paragraph)) {
      const kind = nameOf(run);
      if (kind === 'br') rows.push([]);
      if (kind !== 'r' && kind !== 'fld') continue;
      const text = kind === 'fld' && attr(run, 'type') === 'slidenum' ? String(setup.slide) : wordsOf(run);
      const style = styleFor(kid(run, 'rPr'));
      const row = rows.at(-1)!;
      const before = row.at(-1);
      if (before && sameStyle(before.style, style)) before.text += text;
      else if (text) row.push({ text, style });
    }
    const written = rows.some((row) => row.some((piece) => piece.text.trim()));
    const empty = styleFor(kid(paragraph, 'endParaRPr') ?? kid(kids(paragraph, 'r')[0], 'rPr'));
    const first = rows.flat()[0]?.style ?? empty;

    const [marginLeft, indent] = [(setting('marL') ?? 0) * scale, (setting('indent') ?? 0) * scale];
    const algn = sources.map((s) => attr(s, 'algn')).find(Boolean);
    const align = algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : 'left';
    /** Spacing in points, or as a share of the line. */
    const space = (name: string, line: number) => {
      const node = part(name);
      const [points, share] = [num(kid(node, 'spcPts'), 'val'), num(kid(node, 'spcPct'), 'val')];
      return points !== undefined ? (points / 100) * point * (setup.zoom ?? 1) : share !== undefined ? (share / 100_000) * line : 0;
    };
    const pitch = (full: number) => {
      const node = part('lnSpc');
      const points = num(kid(node, 'spcPts'), 'val');
      if (points !== undefined) return (points / 100) * point;
      return full * LINE * Math.max(0.6, (num(kid(node, 'spcPct'), 'val') ?? 100_000) / 100_000 - tighter);
    };

    // The bullet or number in front of it: the first source that says anything about it decides.
    let bullet: Line['bullet'];
    const marks = sources.map((s) => kids(s).find((n) => ['buNone', 'buChar', 'buAutoNum', 'buBlip'].includes(nameOf(n)))).find(Boolean);
    counts.length = Math.min(counts.length, level + 1);
    if (marks && nameOf(marks) !== 'buNone' && written) {
      const type = attr(marks, 'type') ?? '';
      if (nameOf(marks) === 'buAutoNum') counts[level] = (counts[level] ?? (num(marks, 'startAt') ?? 1) - 1) + 1;
      const sign = nameOf(marks) === 'buAutoNum' ? numbered(type, counts[level]!) : bulletSign(attr(marks, 'char') ?? '•');
      const share = (num(part('buSzPct'), 'val') ?? 100_000) / 100_000;
      const color = colorIn(part('buClr'), palette) ?? first.color;
      const style: Style = { ...first, color, size: first.size * Math.min(1.5, share), underline: false, strike: false, caps: false, bold: nameOf(marks) === 'buAutoNum' && first.bold };
      bullet = { text: sign, style, x: marginLeft + indent };
    } else if (written) counts.length = Math.min(counts.length, level);

    const lines: Line[] = [];
    for (const [r, row] of rows.entries()) {
      const hang = bullet ? Math.max(marginLeft, bullet.x + measure(`${bullet.text} `, bullet.style)) : marginLeft;
      const start = () => (lines.length === 0 && !bullet ? Math.max(0, marginLeft + indent) : hang);
      let line: Piece[] = [];
      let used = 0;
      const end = () => {
        const leftEdge = start();
        const space = Math.max(1, room - leftEdge);
        // A space at the end of a line takes no room.
        const last = line.at(-1);
        if (last) last.text = last.text.trimEnd();
        line = line.filter((piece, i) => piece.text && (i > 0 || piece.text.trim() || line.length === 1));
        const widths = line.map((piece) => measure(piece.text, piece.style));
        const width = widths.reduce((a, b) => a + b, 0);
        let x = align === 'center' ? leftEdge + (space - width) / 2 : align === 'right' ? leftEdge + space - width : leftEdge;
        const full = Math.max(...line.map((piece) => piece.style.full), line.length ? 0 : empty.full);
        const pieces = line.map((piece, i) => {
          const placed = { ...piece, x, width: widths[i]! };
          x += widths[i]!;
          return placed;
        });
        lines.push({ pieces, left: leftEdge, room: space, width, height: pitch(full), before: 0, align });
        line = [];
        used = 0;
      };
      for (const piece of row) {
        for (const word of piece.text.match(/\s+|[^\s]+/g) ?? []) {
          const width = measure(word, piece.style);
          const blank = !word.trim();
          if (wrap && !blank && used > 0 && used + width > room - start() + 0.5) end();
          if (blank && line.length === 0 && lines.length > 0 && r === 0) continue;
          const last = line.at(-1);
          if (last && last.style === piece.style) last.text += word;
          else line.push({ text: word, style: piece.style });
          used += width;
        }
      }
      if (line.length > 0 || row.length === 0 || lines.length === 0) end();
    }
    const [head] = lines;
    if (head) {
      head.before = out.length ? space('spcBef', head.height) + after : 0;
      if (bullet) head.bullet = bullet;
    }
    after = space('spcAft', lines.at(-1)?.height ?? 0);
    out.push(...lines);
  }
  return out;
}

/** A color of the theme by its name. */
const named = (name: string, palette: Palette): Color => ({ hex: palette.theme.colors[palette.map[name] ?? name] ?? '#000000', alpha: 1 });
