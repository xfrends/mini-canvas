/**
 * Charts. One series of a few numbers becomes a canvas chart, whose numbers can still be changed;
 * a chart with more in it is drawn with rectangles, lines and texts.
 */
import { elementInputSchema, type ElementInput } from '../canvas.ts';
import { fillIn, type Color, type Palette } from './color.ts';
import type { Painter } from './paint.ts';
import { attr, kid, kids, nameOf, num, type Node } from './package.ts';
import type { Box, Family, Measure } from './text.ts';

interface Series {
  name: string;
  labels: string[];
  values: number[];
  color: Color;
}

function points(node: Node | undefined): string[] {
  const cache = kids(node).flatMap((ref) => (['strCache', 'numCache', 'strLit', 'numLit'].includes(nameOf(ref)) ? [ref] : kids(ref).filter((n) => /Cache$/.test(nameOf(n)))))[0];
  // Several levels of categories: the innermost one names the bars.
  const list = kid(cache, 'lvl') ?? cache;
  const out: string[] = Array<string>(Math.min(500, num(kid(cache, 'ptCount'), 'val') ?? 0)).fill('');
  for (const pt of kids(list, 'pt')) if ((num(pt, 'idx') ?? 0) < 500) out[num(pt, 'idx') ?? 0] = kid(pt, 'v')?.textContent ?? '';
  return out.map((v) => v ?? '');
}

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const readable = (value: number) => (Math.abs(value) >= 1000 ? Math.round(value).toLocaleString('en-US') : String(Math.round(value * 100) / 100));

/** Elements for the chart `root` in `box`; null for a kind of chart that cannot be drawn. */
export async function layoutChart(root: Node | null, box: Box, setup: { palette: Palette; painter: Painter; measure: Measure; family: Family; text: Color }): Promise<ElementInput[] | null> {
  const chart = kid(root, 'chart');
  const plots = kids(kid(chart, 'plotArea')).filter((n) => /Chart$/.test(nameOf(n)));
  const plot = plots[0];
  if (!plot) return null;
  const kind = nameOf(plot).replace(/3D/, '');
  if (!['barChart', 'lineChart', 'areaChart', 'pieChart', 'doughnutChart'].includes(kind) || plots.length > 1) return null;
  const { palette, painter, measure, family, text } = setup;
  const accent = (i: number): Color => ({ hex: palette.theme.colors[`accent${(i % 6) + 1}`]!, alpha: 1 });
  const series: Series[] = kids(plot, 'ser').map((ser, i) => {
    const looks = kid(ser, 'spPr');
    const fill = fillIn(kind === 'lineChart' ? kid(looks, 'ln') : looks, palette);
    return {
      name: points(kid(ser, 'tx'))[0] ?? '',
      labels: points(kid(ser, 'cat')),
      values: points(kid(ser, 'val')).map((v) => Number(v) || 0),
      color: fill?.kind === 'solid' ? fill.color : fill?.kind === 'gradient' ? fill.stops[0]!.color : accent(i),
    };
  });
  const [one] = series;
  const count = Math.max(0, ...series.map((s) => s.values.length));
  if (!one || count === 0) return null;

  const out: ElementInput[] = [];
  const add = (element: Partial<ElementInput> & Pick<ElementInput, 'type'>) => out.push(elementInputSchema.parse({ x: 0, y: 0, width: 1, height: 1, ...element }));
  const size = Math.max(9, Math.min(20, Math.min(box.width, box.height) * 0.045));
  const style = (bold: boolean) => ({ size, bold, family, caps: false, spacing: 0 });
  const write = (content: string, x: number, y: number, width: number, align: 'left' | 'center' | 'right' = 'center', bold = false) =>
    content && add({ type: 'text', text: short(content, 80), x, y, width: Math.max(1, width), height: size / 0.8, fill: text.hex, fontFamily: family, bold, align });

  let { x, y, width, height } = box;
  const title = kids(kid(chart, 'title', 'tx', 'rich'), 'p').map((p) => kids(p, 'r').map((r) => kid(r, 't')?.textContent ?? '').join('')).join(' ').trim() || (series.length === 1 && kid(chart, 'title') ? one.name : '');
  if (title) {
    const large = size * 1.35;
    add({ type: 'text', text: short(title, 120), x, y, width, height: large / 0.8, fill: text.hex, fontFamily: family, align: 'center' });
    y += (large / 0.8) * 1.3;
    height -= (large / 0.8) * 1.3;
  }

  const round = kind === 'pieChart' || kind === 'doughnutChart';
  const across = attr(kid(plot, 'barDir'), 'val') === 'bar';
  if (round && (count > 12 || one.values.some((v) => v < 0))) return null;
  if ((round || (series.length === 1 && !across && kind !== 'areaChart')) && count <= 12 && one.values.every((v) => v >= 0)) {
    const data = one.values.map((value, i) => ({ label: short(one.labels[i] ?? '', 30), value }));
    add({ type: 'chart', chartType: kind === 'pieChart' ? 'pie' : kind === 'doughnutChart' ? 'donut' : kind === 'lineChart' ? 'line' : 'bar', data, x, y, width, height: Math.max(1, height), fill: one.color.hex, fontFamily: family });
    return out;
  }

  // ---------- Several series, bars to the right, negative numbers, or many of them ----------
  if (series.length * count > 240) return null;
  if (series.length > 1) {
    const items = series.map((s) => ({ ...s, wide: measure(short(s.name, 24), style(false)) + size * 2 }));
    let at = x + Math.max(0, (width - items.reduce((sum, s) => sum + s.wide, 0)) / 2);
    for (const s of items) {
      add({ type: 'rect', x: at, y: y + height - size * 1.1, width: size * 0.7, height: size * 0.7, fill: s.color.hex });
      write(short(s.name, 24), at + size, y + height - size * 1.4, s.wide - size * 1.2, 'left');
      at += s.wide;
    }
    height -= size * 2;
  }
  const grouping = attr(kid(plot, 'grouping'), 'val') ?? 'standard';
  const [stacked, whole] = [/stacked/i.test(grouping), grouping === 'percentStacked'];
  const totals = Array.from({ length: count }, (_, i) => series.reduce((sum, s) => sum + Math.abs(s.values[i] ?? 0), 0));
  const valueOf = (s: Series, i: number) => (whole ? ((s.values[i] ?? 0) / (totals[i] || 1)) * 100 : (s.values[i] ?? 0));
  const all = stacked ? totals.map((_, i) => series.reduce((sum, s) => sum + Math.max(0, valueOf(s, i)), 0)).concat(totals.map((_, i) => series.reduce((sum, s) => sum + Math.min(0, valueOf(s, i)), 0))) : series.flatMap((s) => s.values);
  // Round steps on the axis: 1, 2 or 5 times a power of ten.
  const [high, low] = [Math.max(0, ...all), Math.min(0, ...all)];
  const rough = (high - low || 1) / 5;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= rough)!;
  const [from, to] = [Math.floor(low / step) * step, whole ? 100 : Math.ceil(high / step) * step || step];
  const ticks = Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
  const labels = one.labels.map((label) => short(label, 40));
  const tickText = (v: number) => readable(v) + (whole ? '%' : '');
  const side = across ? Math.min(width * 0.35, Math.max(...labels.map((l) => measure(l, style(false))), 0) + size) : Math.max(...ticks.map((v) => measure(tickText(v), style(false)))) + size;
  const plotBox = { x: x + side, y: y + size * 0.7, width: Math.max(1, width - side - size), height: Math.max(1, height - size * 2.6) };
  const along = (v: number) => (v - from) / (to - from);
  const grid = (at: number, strong: boolean) =>
    add({ type: 'line', strokeWidth: 1, fill: text.hex, opacity: strong ? 0.6 : 0.15, ...(across ? { x: plotBox.x + at * plotBox.width - 5, y: plotBox.y, width: 10, height: plotBox.height, direction: 'down' } : { x: plotBox.x, y: plotBox.y + (1 - at) * plotBox.height - 5, width: plotBox.width, height: 10, direction: 'right' }) });
  for (const v of ticks) {
    grid(along(v), Math.abs(v) < step / 1e6);
    if (across) write(tickText(v), plotBox.x + along(v) * plotBox.width - 60, plotBox.y + plotBox.height + size * 0.4, 120);
    else write(tickText(v), x, plotBox.y + (1 - along(v)) * plotBox.height - size * 0.625, side - size * 0.5, 'right');
  }
  const slot = (across ? plotBox.height : plotBox.width) / count;
  // As many labels as fit beside each other.
  const every = across ? 1 : Math.max(1, Math.ceil((Math.max(0, ...labels.map((l) => measure(l, style(false)))) + size * 0.5) / slot / 1.6));
  labels.forEach((label, i) => {
    if (i % every) return;
    if (across) write(label, x, plotBox.y + plotBox.height - (i + 0.5) * slot - size * 0.625, side - size * 0.5, 'right');
    else write(label, plotBox.x + (i + 0.5) * slot - (slot * every) / 2, plotBox.y + plotBox.height + size * 0.4, slot * every);
  });

  if (kind === 'barChart') {
    const gapShare = (num(kid(plot, 'gapWidth'), 'val') ?? 150) / 100;
    const lanes = stacked ? 1 : series.length;
    const thick = slot / (lanes + gapShare);
    for (let i = 0; i < count; i++) {
      let [up, down] = [0, 0];
      series.forEach((s, k) => {
        const v = valueOf(s, i);
        const base = !stacked ? 0 : v >= 0 ? up : down;
        if (v >= 0) up += v;
        else down += v;
        const [a, b] = [along(Math.min(base, base + v)), along(Math.max(base, base + v))];
        if (b - a < 1e-6) return;
        const lane = i * slot + (slot - thick * lanes) / 2 + (stacked ? 0 : k * thick);
        if (across) add({ type: 'rect', fill: s.color.hex, x: plotBox.x + a * plotBox.width, width: (b - a) * plotBox.width, y: plotBox.y + plotBox.height - lane - thick, height: thick });
        else add({ type: 'rect', fill: s.color.hex, x: plotBox.x + lane, width: thick, y: plotBox.y + (1 - b) * plotBox.height, height: (b - a) * plotBox.height });
      });
    }
    return out;
  }
  const running = Array<number>(count).fill(0);
  for (const s of series) {
    const before = [...running];
    const at = (i: number, v: number) => `${((i + 0.5) * slot).toFixed(1)} ${((1 - along(v)) * plotBox.height).toFixed(1)}`;
    const values = s.values.map((_, i) => (stacked ? (running[i] = running[i]! + valueOf(s, i)) : valueOf(s, i)));
    const top = values.map((v, i) => at(i, v)).join('L');
    const area = kind === 'areaChart';
    const d = area ? `M${top}L${[...before.keys()].reverse().map((i) => at(i, stacked ? before[i]! : 0)).join('L')}Z` : `M${top}`;
    const src = await painter.shape({ d, open: !area }, plotBox.width, plotBox.height, area ? { fill: { kind: 'solid', color: { ...s.color, alpha: 0.75 } }, flipH: false, flipV: false } : { line: { color: s.color, width: Math.max(2, size * 0.2), dash: false }, flipH: false, flipV: false }, 6);
    if (src) add({ type: 'image', src, x: plotBox.x - 6, y: plotBox.y - 6, width: plotBox.width + 12, height: plotBox.height + 12 });
  }
  return out;
}
