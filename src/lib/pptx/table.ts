/** Tables, cell by cell: every cell keeps its own color, borders and text, which a canvas table has not. */
import { elementInputSchema, type ElementInput } from '../canvas.ts';
import { colorIn, fillFrom, fillIn, lineOf, type Color, type Fill, type Line, type Palette } from './color.ts';
import { attr, flag, kid, kids, num, type Node } from './package.ts';
import { layoutText, type Box, type TextSetup } from './text.ts';

/** What part of a table style says about a cell. */
interface Look {
  fill?: Fill;
  color?: Color;
  bold?: boolean;
  borders?: Node;
}

/** "Medium Style 2 - Accent 1", what PowerPoint gives a new table; files leave out its description. */
const USUAL = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}';

function styleOf(root: Node | null, id: string, palette: Palette): (part: string) => Look | undefined {
  const style = kids(root, 'tblStyle').find((s) => attr(s, 'styleId') === id);
  if (!style) {
    if (id !== USUAL) return () => undefined;
    const theme = (name: string, tint = 0): Color => {
      const hex = palette.theme.colors[palette.map[name] ?? name] ?? '#000000';
      const rgb = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
      return { hex: `#${rgb.map((v) => Math.round(v + (255 - v) * tint).toString(16).padStart(2, '0')).join('').toUpperCase()}`, alpha: 1 };
    };
    const looks: Record<string, Look> = {
      wholeTbl: { fill: { kind: 'solid', color: theme('accent1', 0.88) }, color: theme('dk1') },
      band1H: { fill: { kind: 'solid', color: theme('accent1', 0.72) } },
      firstRow: { fill: { kind: 'solid', color: theme('accent1') }, color: theme('lt1'), bold: true },
      lastRow: { fill: { kind: 'solid', color: theme('accent1') }, color: theme('lt1'), bold: true },
      firstCol: { fill: { kind: 'solid', color: theme('accent1') }, color: theme('lt1'), bold: true },
      lastCol: { fill: { kind: 'solid', color: theme('accent1') }, color: theme('lt1'), bold: true },
    };
    return (part) => looks[part];
  }
  return (part) => {
    const node = kid(style, part);
    if (!node) return undefined;
    const cell = kid(node, 'tcStyle');
    const [text, reference] = [kid(node, 'tcTxStyle'), kid(cell, 'fillRef')];
    const own = colorIn(reference, palette);
    return {
      fill: fillIn(kid(cell, 'fill'), palette) ?? (reference ? fillFrom(palette.theme.fills[(num(reference, 'idx') ?? 1) - 1], { ...palette, own }) : undefined),
      color: colorIn(text, palette) ?? colorIn(kid(text, 'fontRef'), palette),
      bold: attr(text, 'b') === 'on' ? true : attr(text, 'b') === 'off' ? false : undefined,
      borders: kid(cell, 'tcBdr'),
    };
  };
}

export function layoutTable(table: Node, box: Box, setup: TextSetup, styles: Node | null): ElementInput[] {
  const { palette, scale } = setup;
  const options = kid(table, 'tblPr');
  const look = styleOf(styles, kid(options, 'tableStyleId')?.textContent?.trim() ?? '', palette);
  const widths = kids(kid(table, 'tblGrid'), 'gridCol').map((col) => (num(col, 'w') ?? 0) * scale);
  const rows = kids(table, 'tr');
  const heights = rows.map((row) => (num(row, 'h') ?? 0) * scale);
  if (widths.length === 0 || rows.length === 0) return [];
  const edges = (sizes: number[], from: number) => sizes.reduce((out, size) => [...out, out.at(-1)! + size], [from]);
  const xs = edges(widths, box.x);

  const cells = rows.flatMap((row, r) =>
    kids(row, 'tc').flatMap((cell, c) => {
      if (flag(cell, 'hMerge') || flag(cell, 'vMerge') || c >= widths.length) return [];
      const [across, down] = [Math.min(widths.length - c, num(cell, 'gridSpan') ?? 1), Math.min(rows.length - r, num(cell, 'rowSpan') ?? 1)];
      const [header, footer] = [flag(options, 'firstRow') && r === 0, flag(options, 'lastRow') && r === rows.length - 1];
      const [first, last] = [flag(options, 'firstCol') && c === 0, flag(options, 'lastCol') && c + across === widths.length];
      const bands = flag(options, 'bandRow') && !header && !footer;
      // The strongest part first: the header over the first column over the stripes.
      const looks = [header && 'firstRow', footer && 'lastRow', first && 'firstCol', last && 'lastCol', bands && ((r - (flag(options, 'firstRow') ? 1 : 0)) % 2 === 0 ? 'band1H' : 'band2H'), 'wholeTbl'].flatMap((part) => (part && look(part)) || []);
      const own = kid(cell, 'tcPr');
      const text = (y: number, height: number) => {
        // A cell keeps its margins and its anchor on the cell, not in the text.
        const margin = (name: string, usual: number) => (num(own, name) ?? usual) * scale;
        const inner = { x: xs[c]! + margin('marL', 91_440), y: y + margin('marT', 45_720), width: xs[c + across]! - xs[c]! - margin('marL', 91_440) - margin('marR', 91_440), height: 0 };
        const laid = layoutText(kid(cell, 'txBody'), { ...inner, height: 1e6 }, { ...setup, bodies: [NO_INSETS], color: looks.find((l) => l.color)?.color, bold: looks.find((l) => l.bold !== undefined)?.bold });
        const free = height - laid.height - margin('marT', 45_720) - margin('marB', 45_720);
        const anchor = attr(own, 'anchor');
        const shift = anchor === 'ctr' ? free / 2 : anchor === 'b' ? free : 0;
        return { needed: height - free, texts: laid.texts.map((t) => ({ ...t, y: t.y + Math.max(0, shift) })) };
      };
      return [{ r, c, across, down, own, looks, text }];
    }),
  );
  // A row grows until its text fits, as in PowerPoint.
  for (const cell of cells) if (cell.down === 1) heights[cell.r] = Math.max(heights[cell.r]!, cell.text(0, 0).needed);
  const ys = edges(heights, box.y);

  const out: ElementInput[] = [];
  const add = (element: Partial<ElementInput> & Pick<ElementInput, 'type'>) => out.push(elementInputSchema.parse({ x: 0, y: 0, width: 1, height: 1, ...element }));
  const lines: { flat: boolean; at: number; from: number; to: number; line: Line }[] = [];
  const texts: ElementInput[] = [];
  for (const { r, c, across, down, own, looks, text } of cells) {
    const [x, y, right, bottom] = [xs[c]!, ys[r]!, xs[c + across]!, ys[r + down]!];
    const fill = fillIn(own, palette) ?? looks.find((l) => l.fill)?.fill;
    if (fill?.kind === 'solid') add({ type: 'rect', x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y), fill: fill.color.hex, opacity: fill.color.alpha });
    if (fill?.kind === 'gradient') add({ type: 'rect', x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y), fill: fill.stops[0]!.color.hex, fillTo: fill.stops.at(-1)!.color.hex, fillAngle: fill.angle });
    const border = (name: string, side: string, inside: string, outer: boolean) => {
      const named = looks.map((l) => kid(l.borders, outer ? side : inside)).find(Boolean);
      return lineOf([kid(own, name), kid(named, 'ln')], palette);
    };
    const put = (flat: boolean, at: number, from: number, to: number, line: Line | null) => line && line.color.alpha > 0 && lines.push({ flat, at, from, to, line });
    put(true, y, x, right, border('lnT', 'top', 'insideH', r === 0));
    put(true, bottom, x, right, border('lnB', 'bottom', 'insideH', r + down === rows.length));
    put(false, x, y, bottom, border('lnL', 'left', 'insideV', c === 0));
    put(false, right, y, bottom, border('lnR', 'right', 'insideV', c + across === widths.length));
    texts.push(...text(y, bottom - y).texts);
  }

  // Borders of neighbors are one line, and the one two cells share is drawn once.
  const same = (a: Line, b: Line) => a.color.hex === b.color.hex && a.width === b.width && a.dash === b.dash;
  const merged: typeof lines = [];
  for (const line of lines.sort((a, b) => Number(a.flat) - Number(b.flat) || a.at - b.at || a.from - b.from)) {
    const before = merged.find((m) => m.flat === line.flat && Math.abs(m.at - line.at) < 0.5 && line.from <= m.to + 0.5 && line.from >= m.from - 0.5 && (same(m.line, line.line) || line.to <= m.to + 0.5));
    if (before) before.to = Math.max(before.to, line.to);
    else merged.push({ ...line });
  }
  for (const { flat, at, from, to, line } of merged) {
    const strokeWidth = Math.max(0.5, line.width * scale);
    add({ type: 'line', fill: line.color.hex, opacity: line.color.alpha, strokeWidth, dashed: line.dash, direction: flat ? 'right' : 'down', ...(flat ? { x: from, y: at - 5, width: Math.max(1, to - from), height: 10 } : { x: at - 5, y: from, width: 10, height: Math.max(1, to - from) }) });
  }
  return [...out, ...texts];
}

/** Text settings without margins: a cell has those itself. */
const NO_INSETS = { nodeName: 'a:bodyPr', children: [], getAttribute: (name: string) => (/^[lrtb]Ins$/.test(name) ? '0' : null) } as unknown as Node;
