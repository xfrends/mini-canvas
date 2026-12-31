/**
 * Import a PowerPoint file (.pptx; Google Slides and Keynote can save one too) as a design that can be
 * edited: texts, shapes, lines and pictures become canvas elements at the same place, tables their
 * cells, simple charts canvas charts. What a slide takes from its layout and master (background,
 * logo, text styles) is put on the slide itself, as the canvas has no masters.
 *
 * What the canvas has no element for is drawn as a picture (paint.ts). What cannot be shown at all
 * is left out, and `notes` says so in words for the user.
 */
import { MAX_SCENE_SECONDS, DEFAULT_SCENE_SECONDS, MAX_SLIDES, MIN_SCENE_SECONDS, canvasSchema, elementInputSchema, type CanvasElement, type CanvasState, type ElementInput, type Slide, type Transition } from '../canvas.ts';
import { DEFAULT_COLORS, designSystemSchema } from '../design-system.ts';
import { layoutChart } from './chart.ts';
import { colorIn, fillFrom, fillIn, lineOf, readMap, readTheme, type Color, type Fill, type Line, type Palette, type Theme } from './color.ts';
import { customOutline, presetOutline, type Outline } from './geometry.ts';
import { PptxError, Package, attr, flag, kid, kids, nameOf, num, type Node } from './package.ts';
import { Painter } from './paint.ts';
import { layoutTable } from './table.ts';
import { familyOf, layoutText, letterMeasure, type Box, type Measure, type TextSetup } from './text.ts';

export { PptxError } from './package.ts';

export interface Imported {
  canvas: CanvasState;
  /** Pictures that were saved for it, to put in the design's library. */
  sources: string[];
  /** What was left out or looks different, one sentence each. */
  notes: string[];
}

/** Most elements on one slide: more than this makes the editor slow. */
const MAX_ELEMENTS = 600;

/** A master or layout with what slides take from it. */
interface Base {
  part: string;
  root: Node | null;
  theme: Theme;
  map: Record<string, string>;
}
/** Where a shape is: its box before it is turned, on the canvas, in px. */
interface Place extends Box {
  turn: number;
  flipH: boolean;
  flipV: boolean;
}
type Map2 = (place: Place) => Place;

interface Setup {
  pkg: Package;
  painter: Painter;
  measure: Measure;
  scale: number;
  width: number;
  height: number;
  slide: number;
  defaults: Node | undefined;
  tables: Node | null;
  note: (what: string) => void;
}
/** The part a shape is read from, and the parts below it that its placeholders follow. */
interface Source {
  part: string;
  palette: Palette;
  /** The same placeholder on the layout and on the master, nearest first. */
  below: (shape: Node) => Node[];
  master: Node | null;
}

const properties = (shape: Node | undefined) => kids(shape).find((n) => /^nv.*Pr$/.test(nameOf(n)));
const placeholder = (shape: Node | undefined) => kid(properties(shape), 'nvPr', 'ph');

export async function importPptx(bytes: Uint8Array, name: string): Promise<Imported> {
  const pkg = await Package.open(bytes);
  const main = 'ppt/presentation.xml';
  const [presentation, rels, measure] = [await pkg.xml(main), await pkg.rels(main), await letterMeasure()];
  const size = kid(presentation, 'sldSz');
  const [cx, cy] = [num(size, 'cx') || 12_192_000, num(size, 'cy') || 6_858_000];
  // The canvas size for slides, with the height (or for upright pages the width) the file has.
  const upright = cy > cx;
  const width = upright ? 1080 : 1200;
  const height = Math.min(8000, Math.max(100, Math.round((width * cy) / cx)));
  const scale = width / cx;

  const notes = new Map<string, Set<number>>();
  const parts = kids(kid(presentation, 'sldIdLst'), 'sldId').flatMap((id) => rels.get(attr(id, 'r:id') ?? '')?.target ?? []);
  if (parts.length === 0) throw new PptxError('This presentation has no slides.');
  const shown: { part: string; root: Node }[] = [];
  let hidden = 0;
  for (const part of parts) {
    const root = await pkg.xml(part);
    if (!root) continue;
    if (flag(root, 'show') === false) hidden++;
    else shown.push({ part, root });
  }
  if (shown.length === 0) throw new PptxError('This presentation has no slides that can be shown.');

  const painter = new Painter(pkg);
  const tablesPart = await pkg.related(main, 'tableStyles');
  const slides: Slide[] = [];
  let first: { palette: Palette; background: string } | undefined;
  for (const [i, { part, root }] of shown.slice(0, MAX_SLIDES).entries()) {
    const setup: Setup = {
      pkg, painter, measure, scale, width, height, slide: i + 1,
      defaults: kid(presentation, 'defaultTextStyle'),
      tables: tablesPart ? await pkg.xml(tablesPart) : null,
      note: (what) => notes.set(what, (notes.get(what) ?? new Set()).add(i + 1)),
    };
    const made = await importSlide(part, root, setup);
    first ??= made;
    slides.push({ id: `sl_${i + 1}${Math.random().toString(36).slice(2, 7)}`, elements: made.elements, camera: [], ...playing(root) });
  }

  const { palette, background } = first!;
  const theme = palette.theme;
  const designSystem = designSystemSchema.parse({
    name: name.slice(0, 80) || 'Imported presentation',
    source: `${name.slice(0, 280) || 'presentation'}.pptx`,
    colors: { ...DEFAULT_COLORS, background, text: named(palette, 'tx1'), primary: theme.colors.accent1, secondary: theme.colors.accent2, accent: theme.colors.accent4 },
    fontFamily: familyOf(theme.fonts.minor),
  });
  const canvas = canvasSchema.parse({ preset: upright ? 'ig-feed' : 'thumbnail', width, height, activeSlide: 1, slides, designSystem });

  const list = (set: Set<number>) => {
    const all = [...set];
    return `${all.length === 1 ? 'slide' : 'slides'} ${all.slice(0, 8).join(', ')}${all.length > 8 ? ` and ${all.length - 8} more` : ''}`;
  };
  return {
    canvas,
    sources: [...painter.sources],
    notes: [
      ...(shown.length > MAX_SLIDES ? [`Only the first ${MAX_SLIDES} of ${shown.length} slides were imported: that is the most a design can have.`] : []),
      ...(hidden ? [`${hidden} hidden ${hidden === 1 ? 'slide was' : 'slides were'} left out.`] : []),
      ...[...notes].map(([what, where]) => `${what} (${list(where)}).`),
    ],
  };
}

/** How the slide comes in and how long it stays, where the canvas has something like it. */
function playing(root: Node): { transition: Transition; duration: number } {
  const node = kid(root, 'transition');
  const kind = kids(node).map(nameOf).find((n) => n !== 'sndAc' && n !== 'extLst');
  const seconds = (num(node, 'advTm') ?? 0) / 1000;
  return {
    transition: !kind ? 'none' : ['push', 'wipe', 'cover', 'pull', 'pan', 'gallery', 'conveyor', 'reveal', 'comb', 'strips'].includes(kind) ? 'slide' : kind === 'cut' ? 'none' : 'fade',
    duration: seconds >= MIN_SCENE_SECONDS ? Math.min(MAX_SCENE_SECONDS, seconds) : DEFAULT_SCENE_SECONDS,
  };
}

const named = (palette: Palette, name: string): string => palette.theme.colors[palette.map[name] ?? name] ?? '#000000';

async function baseOf(pkg: Package, part: string | undefined, below?: Base): Promise<Base> {
  const root = part ? await pkg.xml(part) : null;
  if (below) return { part: part ?? '', root, theme: below.theme, map: readMap(kid(root, 'clrMapOvr', 'overrideClrMapping'), below.map) };
  const theme = part && (await pkg.related(part, 'theme'));
  return { part: part ?? '', root, theme: readTheme(theme ? await pkg.xml(theme) : null), map: readMap(kid(root, 'clrMap')) };
}

async function importSlide(part: string, root: Node, setup: Setup): Promise<{ elements: CanvasElement[]; palette: Palette; background: string }> {
  const { pkg } = setup;
  const layoutPart = await pkg.related(part, 'slideLayout');
  const master = await baseOf(pkg, layoutPart && (await pkg.related(layoutPart, 'slideMaster')));
  const layout = await baseOf(pkg, layoutPart, master);
  const palette: Palette = { theme: master.theme, map: readMap(kid(root, 'clrMapOvr', 'overrideClrMapping'), layout.map) };
  if (kid(root, 'timing', 'tnLst', 'par', 'cTn', 'childTnLst')) setup.note('Animations inside slides are not played');

  // ---------- Background: of the slide, else of its layout, else of its master ----------
  const out: ElementInput[] = [];
  const full = { x: 0, y: 0, width: setup.width, height: setup.height };
  let background = named(palette, 'bg1');
  const under: ElementInput[] = [];
  for (const from of [{ part, root, map: palette.map }, layout, master]) {
    const bg = kid(from.root, 'cSld', 'bg');
    if (!bg) continue;
    const own: Palette = { theme: master.theme, map: palette.map };
    const reference = kid(bg, 'bgRef');
    const index = num(reference, 'idx') ?? 0;
    const color = colorIn(reference, own);
    const fill = fillIn(kid(bg, 'bgPr'), own) ?? (index > 1000 ? fillFrom(master.theme.backgrounds[index - 1001], { ...own, own: color }) : undefined) ?? (color && ({ kind: 'solid', color } as Fill));
    if (fill?.kind === 'solid') background = fill.color.hex;
    if (fill?.kind === 'gradient') {
      background = fill.stops[0]!.color.hex;
      const src = await setup.painter.shape({ d: `M0 0H${setup.width}V${setup.height}H0Z` }, setup.width, setup.height, { fill, flipH: false, flipV: false }, 0);
      if (src) under.push(elementInputSchema.parse({ type: 'image', ...full, src, locked: true }));
    }
    if (fill?.kind === 'image') {
      const picture = await setup.painter.picture(from.part, fill.blip, setup.width, setup.height);
      if (picture) under.push(elementInputSchema.parse({ type: 'image', ...full, ...picture, locked: true }));
      else setup.note('A background picture in a format that cannot be read was left out');
    }
    break;
  }
  out.push(elementInputSchema.parse({ type: 'rect', ...full, fill: background }), ...under);

  // ---------- Shapes: of the master and the layout first, then the slide's own ----------
  const same = (shape: Node, tree: Node | null) => {
    const ph = placeholder(shape);
    if (!ph) return undefined;
    const all = kids(kid(tree, 'cSld', 'spTree')).filter((s) => placeholder(s));
    const [type, idx] = [attr(ph, 'type') ?? 'obj', attr(ph, 'idx')];
    const kind = (t: string) => (t === 'ctrTitle' ? 'title' : ['subTitle', 'obj', 'body', 'tbl', 'chart', 'pic', 'media', 'dgm', 'clipArt'].includes(t) ? 'body' : t);
    const typeOf = (s: Node) => attr(placeholder(s), 'type') ?? 'obj';
    return (idx !== undefined ? all.find((s) => attr(placeholder(s), 'idx') === idx && kind(typeOf(s)) === kind(type)) : undefined) ?? all.find((s) => typeOf(s) === type) ?? all.find((s) => kind(typeOf(s)) === kind(type));
  };
  const slideSource: Source = {
    part, palette, master: master.root,
    below: (shape) => {
      const onLayout = same(shape, layout.root);
      const onMaster = same(onLayout ?? shape, master.root);
      return [onLayout, onMaster].filter((n): n is Node => !!n);
    },
  };
  const identity: Map2 = (place) => place;
  const showLayout = flag(root, 'showMasterSp') !== false;
  const showMaster = showLayout && flag(layout.root, 'showMasterSp') !== false;
  for (const [base, show] of [[master, showMaster], [layout, showLayout]] as const) {
    if (!show || !base.root) continue;
    const source: Source = { part: base.part, palette: { theme: master.theme, map: palette.map }, master: master.root, below: () => [] };
    for (const shape of kids(kid(base.root, 'cSld', 'spTree'))) if (!placeholder(shape)) out.push(...(await importShape(shape, source, setup, identity)));
  }
  let groups = 0;
  for (const shape of kids(kid(root, 'cSld', 'spTree'))) {
    const made = await importShape(shape, slideSource, setup, identity);
    // What was one shape, or one group, stays together.
    if (made.length > 1) {
      const group = `${short(attr(kid(properties(shape), 'cNvPr'), 'name') ?? 'Group')} ${++groups}`;
      for (const element of made) element.group = group;
    }
    out.push(...made);
  }

  const kept = out.flatMap((element) => inside(element, setup));
  if (kept.length > MAX_ELEMENTS) setup.note(`Only the first ${MAX_ELEMENTS} parts of a very full slide were kept`);
  const elements = kept.slice(0, MAX_ELEMENTS).map((element, i) => ({ id: `el_${i.toString(36)}${Math.random().toString(36).slice(2, 8)}`, ...element }));
  return { elements, palette, background };
}

const short = (name: string) => name.trim().slice(0, 40) || 'Group';

/** Leave out what is off the slide, and cut a plain rectangle back to its edge. */
function inside(element: ElementInput, { width, height }: Setup): ElementInput[] {
  if (element.rotation) {
    const reach = Math.hypot(element.width, element.height) / 2;
    const [x, y] = [element.x + element.width / 2, element.y + element.height / 2];
    return x + reach <= 0 || y + reach <= 0 || x - reach >= width || y - reach >= height ? [] : [element];
  }
  const [right, bottom] = [element.x + element.width, element.y + element.height];
  if (right <= 0 || bottom <= 0 || element.x >= width || element.y >= height) return [];
  if (element.type !== 'rect' || element.radius || element.borderWidth || element.fillTo) return [element];
  const [x, y] = [Math.max(0, element.x), Math.max(0, element.y)];
  return [{ ...element, x, y, width: Math.min(width, right) - x, height: Math.min(height, bottom) - y }];
}

// ---------- Shapes ----------

function frameOf(node: Node | undefined, scale: number): (Place & { group: Node }) | null {
  const [off, ext] = [kid(node, 'off'), kid(node, 'ext')];
  if (!node || !off || !ext) return null;
  return {
    group: node,
    x: (num(off, 'x') ?? 0) * scale,
    y: (num(off, 'y') ?? 0) * scale,
    width: (num(ext, 'cx') ?? 0) * scale,
    height: (num(ext, 'cy') ?? 0) * scale,
    turn: (num(node, 'rot') ?? 0) / 60_000,
    flipH: flag(node, 'flipH') ?? false,
    flipV: flag(node, 'flipV') ?? false,
  };
}

const spin = (x: number, y: number, cx: number, cy: number, degrees: number): [number, number] => {
  const [sin, cos] = [Math.sin((degrees * Math.PI) / 180), Math.cos((degrees * Math.PI) / 180)];
  return [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos];
};

/** Where the shapes of a group end up: it has a measure of its own, and may be turned or mirrored. */
function groupMap(shape: Node, setup: Setup, outer: Map2): Map2 {
  const frame = frameOf(kid(shape, 'grpSpPr', 'xfrm'), setup.scale);
  const [off, ext] = [kid(frame?.group, 'chOff'), kid(frame?.group, 'chExt')];
  if (!frame || !off || !ext) return outer;
  const [fromX, fromY] = [(num(off, 'x') ?? 0) * setup.scale, (num(off, 'y') ?? 0) * setup.scale];
  const [sx, sy] = [frame.width / ((num(ext, 'cx') || 1) * setup.scale), frame.height / ((num(ext, 'cy') || 1) * setup.scale)].map((v) => (Number.isFinite(v) && v > 0 ? v : 1)) as [number, number];
  const [middleX, middleY] = [frame.x + frame.width / 2, frame.y + frame.height / 2];
  return (place) => {
    // A box lying on its side grows along the group's other axis.
    const side = Math.abs(((place.turn % 180) + 180) % 180 - 90) < 45;
    const [width, height] = [place.width * (side ? sy : sx), place.height * (side ? sx : sy)];
    let x = frame.x + (place.x + place.width / 2 - fromX) * sx;
    let y = frame.y + (place.y + place.height / 2 - fromY) * sy;
    let { turn, flipH, flipV } = place;
    if (frame.flipH) [x, turn, flipH] = [2 * middleX - x, -turn, !flipH];
    if (frame.flipV) [y, turn, flipV] = [2 * middleY - y, -turn, !flipV];
    [x, y] = spin(x, y, middleX, middleY, frame.turn);
    return outer({ x: x - width / 2, y: y - height / 2, width, height, turn: turn + frame.turn, flipH, flipV });
  };
}

async function importShape(shape: Node, source: Source, setup: Setup, map: Map2): Promise<ElementInput[]> {
  if (flag(kid(properties(shape), 'cNvPr'), 'hidden')) return [];
  switch (nameOf(shape)) {
    case 'grpSp': {
      const inner = groupMap(shape, setup, map);
      const out: ElementInput[] = [];
      for (const child of kids(shape)) out.push(...(await importShape(child, source, setup, inner)));
      return out;
    }
    case 'sp':
    case 'cxnSp':
      return importForm(shape, source, setup, map);
    case 'pic':
      return importPicture(shape, source, setup, map);
    case 'graphicFrame':
      return importFrame(shape, source, setup, map);
    default:
      return [];
  }
}

/** The shapes the canvas has itself, with the settings under which they look the same. */
const OWN: Record<string, Partial<ElementInput> & Pick<ElementInput, 'type'>> = {
  rect: { type: 'rect' },
  flowChartProcess: { type: 'rect' },
  roundRect: { type: 'rect' },
  flowChartAlternateProcess: { type: 'rect' },
  flowChartTerminator: { type: 'rect' },
  ellipse: { type: 'circle' },
  flowChartConnector: { type: 'circle' },
  triangle: { type: 'triangle' },
  diamond: { type: 'polygon', shape: 'diamond' },
  flowChartDecision: { type: 'polygon', shape: 'diamond' },
};

const settle = (degrees: number): number => {
  const turn = ((degrees % 360) + 540) % 360 - 180;
  return Math.abs(turn) < 0.05 ? 0 : Math.round(turn * 100) / 100;
};

/** Settings of a shape (its a:avLst) as shares. */
function settings(geometry: Node | undefined): (key: string, usual: number) => number {
  const own = new Map(kids(kid(geometry, 'avLst'), 'gd').map((gd) => [attr(gd, 'name'), Number((attr(gd, 'fmla') ?? '').replace('val ', ''))]));
  return (key, usual) => {
    const value = own.get(key);
    return value === undefined || !Number.isFinite(value) ? usual : value / 100_000;
  };
}

async function importForm(shape: Node, source: Source, setup: Setup, map: Map2): Promise<ElementInput[]> {
  const { scale, painter } = setup;
  const { palette } = source;
  const chain = [shape, ...source.below(shape)];
  const looks = chain.map((s) => kid(s, 'spPr'));
  const frame = looks.map((s) => frameOf(kid(s, 'xfrm'), scale)).find(Boolean);
  if (!frame) return [];
  const place = map(frame);
  const style = kid(shape, 'style');

  // Fill and line: said by the shape or the placeholder it follows, else picked from the theme.
  const reference = kid(style, 'fillRef');
  const index = num(reference, 'idx') ?? 0;
  const themed = index > 0 ? fillFrom(palette.theme.fills[Math.min(index, 1000) - 1], { ...palette, own: colorIn(reference, palette) }) : undefined;
  const fill = looks.map((s) => fillIn(s, palette)).find(Boolean) ?? themed;
  const lineReference = kid(style, 'lnRef');
  const lineIndex = num(lineReference, 'idx') ?? 0;
  const own = colorIn(lineReference, palette);
  const line = lineOf([...looks.map((s) => kid(s, 'ln')), lineIndex > 0 ? palette.theme.lines[lineIndex - 1] : undefined], { ...palette, own });

  const geometry = looks.flatMap((s) => kids(s).filter((n) => ['prstGeom', 'custGeom'].includes(nameOf(n))))[0];
  const kind = geometry && nameOf(geometry) === 'custGeom' ? 'custom' : (attr(geometry, 'prst') ?? 'rect');
  const out: ElementInput[] = [];
  const stroke = line && { ...line, width: Math.max(0.5, line.width * scale) };

  if (['line', 'straightConnector1'].includes(kind)) return stroke ? [straight(place, stroke)] : [];
  if (place.width < 0.5 && place.height < 0.5) return [];
  const box = { ...place, width: Math.max(1, place.width), height: Math.max(1, place.height) };
  const visible = (fill && fill.kind !== 'none') || stroke;
  if (visible) out.push(...(await drawForm(kind, geometry, box, fill, stroke, source, setup)));

  // ---------- Its text ----------
  const type = attr(placeholder(shape), 'type');
  const styles = kid(source.master, 'txStyles');
  const list = !placeholder(shape) ? undefined : type === 'title' || type === 'ctrTitle' ? 'titleStyle' : ['dt', 'ftr', 'sldNum'].includes(type ?? '') ? 'otherStyle' : 'bodyStyle';
  const body = kid(shape, 'txBody');
  const text: TextSetup = {
    ...setup, palette,
    lists: [kid(body, 'lstStyle'), ...chain.slice(1).map((s) => kid(s, 'txBody', 'lstStyle')), list ? kid(styles, list) : undefined, setup.defaults],
    bodies: chain.slice(1).map((s) => kid(s, 'txBody', 'bodyPr')),
    color: colorIn(kid(style, 'fontRef'), palette),
  };
  // Round and pointed shapes keep their text away from the corners.
  const share = ['ellipse', 'flowChartConnector', 'donut'].includes(kind) ? 0.146 : ['diamond', 'flowChartDecision', 'triangle'].includes(kind) ? 0.25 : 0;
  const upright = [kid(body, 'bodyPr'), ...text.bodies].map((b) => attr(b, 'vert')).find(Boolean) ?? 'horz';
  const lying = upright === 'vert270' ? -90 : upright === 'horz' ? 0 : 90;
  const [middleX, middleY] = [box.x + box.width / 2, box.y + box.height / 2];
  const [w, h] = [box.width * (1 - share * 2), (kind === 'triangle' ? box.height * 0.5 : box.height * (1 - share * 2))];
  const [tw, th] = lying ? [h, w] : [w, h];
  const area = { x: middleX - tw / 2, y: (kind === 'triangle' ? box.y + box.height * 0.75 : middleY) - th / 2, width: tw, height: th };
  const { texts } = layoutText(body, area, text);
  const turn = place.turn + lying;
  for (const element of texts) {
    if (settle(turn)) {
      const [x, y] = spin(element.x + element.width / 2, element.y + element.height / 2, middleX, middleY, turn);
      Object.assign(element, { x: x - element.width / 2, y: y - element.height / 2, rotation: settle(turn) });
    }
  }
  return [...out, ...texts];
}

/** A straight line between two corners of its box, with its arrowheads. */
function straight(place: Place, line: Line): ElementInput {
  const [cx, cy] = [place.x + place.width / 2, place.y + place.height / 2];
  const end = (right: boolean, down: boolean) => spin(right !== place.flipH ? place.x + place.width : place.x, down !== place.flipV ? place.y + place.height : place.y, cx, cy, place.turn);
  let [from, to] = [end(false, false), end(true, true)];
  // The canvas has its arrowhead at the end.
  if (line.head && !line.tail) [from, to] = [to, from];
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const [flat, steep] = [Math.abs(dy) < 1, Math.abs(dx) < 1];
  const thick = Math.max(10, line.width * 2);
  const box = { x: Math.min(from[0], to[0]), y: Math.min(from[1], to[1]), width: Math.max(1, Math.abs(dx)), height: Math.max(1, Math.abs(dy)) };
  if (flat) Object.assign(box, { y: from[1] - thick / 2, height: thick });
  else if (steep) Object.assign(box, { x: from[0] - thick / 2, width: thick });
  return elementInputSchema.parse({
    type: line.head || line.tail ? 'arrow' : 'line',
    ...box,
    fill: line.color.hex,
    opacity: line.color.alpha,
    strokeWidth: Math.min(200, line.width),
    dashed: line.dash,
    bothEnds: line.head && line.tail,
    direction: flat ? (dx < 0 ? 'left' : 'right') : steep ? (dy < 0 ? 'up' : 'down') : `${dy < 0 ? 'up' : 'down'}-${dx < 0 ? 'left' : 'right'}`,
  });
}

async function drawForm(kind: string, geometry: Node | undefined, box: Place, fill: Fill | undefined, line: Line | null, source: Source, setup: Setup): Promise<ElementInput[]> {
  const { painter, scale } = setup;
  const adj = settings(geometry);
  const { x, y, width, height } = box;
  const rotation = settle(box.turn);
  const turned = rotation ? { rotation } : {};
  const outlineOf = (): Outline | null => (kind === 'custom' && geometry ? customOutline(geometry, width, height, scale) : presetOutline(kind, width, height, adj));

  if (fill?.kind === 'image') {
    const plain = kind === 'rect';
    const picture = await painter.picture(source.part, fill.blip, width, height, { outline: plain ? null : outlineOf(), flipH: box.flipH, flipV: box.flipV });
    if (!picture) {
      setup.note('A picture in a format that cannot be read was left out');
      return [];
    }
    return [elementInputSchema.parse({ type: 'image', x, y, width, height, ...picture, ...turned, ...(line && plain ? { borderWidth: Math.min(200, line.width), borderColor: line.color.hex } : {}) })];
  }

  const own = OWN[kind];
  const simple = !fill || fill.kind !== 'gradient' || (!fill.radial && fill.stops.length === 2 && fill.stops.every((s) => s.color.alpha === 1));
  const flipped = box.flipV && kind === 'triangle';
  if (own && simple && !line?.dash && !flipped && !(kind === 'triangle' && Math.abs(adj('adj', 0.5) - 0.5) > 0.01) && !(line && fill?.kind === 'solid' && fill.color.alpha < 1)) {
    const small = Math.min(width, height);
    const radius = kind === 'flowChartTerminator' ? small / 2 : kind.endsWith('Rect') || kind === 'flowChartAlternateProcess' ? Math.min(0.5, adj('adj', 0.16667)) * small : 0;
    const empty = !fill || fill.kind === 'none';
    const color: Color = empty ? { hex: 'transparent', alpha: line?.color.alpha ?? 1 } : fill.kind === 'solid' ? fill.color : fill.stops[0]!.color;
    return [
      elementInputSchema.parse({
        x, y, width, height, ...own, ...turned,
        fill: color.hex,
        opacity: color.alpha,
        ...(own.type === 'rect' && radius > 0 && kind !== 'rect' ? { radius } : {}),
        ...(fill?.kind === 'gradient' ? { fillTo: fill.stops[1]!.color.hex, fillAngle: fill.angle } : {}),
        ...(line ? { borderWidth: Math.min(200, line.width), borderColor: line.color.hex } : {}),
      }),
    ];
  }

  let outline = outlineOf();
  if (!outline) {
    setup.note('A shape the canvas does not know was drawn as a rectangle');
    outline = { d: `M0 0H${width}V${height}H0Z` };
  }
  if (outline.open && !line) return [];
  const pad = (line ? line.width * (line.head || line.tail ? 3 : 1) : 0) + (outline.reach ?? 0);
  const src = await painter.shape(outline, width, height, { fill, line, flipH: box.flipH, flipV: box.flipV }, pad);
  return src ? [elementInputSchema.parse({ type: 'image', src, x: x - pad, y: y - pad, width: width + pad * 2, height: height + pad * 2, ...turned })] : [];
}

async function importPicture(shape: Node, source: Source, setup: Setup, map: Map2): Promise<ElementInput[]> {
  const looks = [shape, ...source.below(shape)].map((s) => kid(s, 'spPr'));
  const frame = looks.map((s) => frameOf(kid(s, 'xfrm'), setup.scale)).find(Boolean);
  const blip = kid(shape, 'blipFill');
  if (!frame || !blip) return [];
  const place = map(frame);
  if (place.width < 1 || place.height < 1) return [];
  const media = kids(kid(properties(shape), 'nvPr')).map(nameOf);
  if (media.some((n) => /video|quickTime/i.test(n))) setup.note('A video is shown as a still picture; upload the clip itself to play it');
  if (media.some((n) => /audio|wavAudio/i.test(n))) setup.note('A sound was left out');
  const geometry = kid(looks[0], 'prstGeom') ?? kid(looks[0], 'custGeom');
  const line = lineOf([kid(looks[0], 'ln')], source.palette);
  const kind = geometry && nameOf(geometry) === 'custGeom' ? 'custom' : (attr(geometry, 'prst') ?? 'rect');
  return drawForm(kind, geometry, place, { kind: 'image', blip }, line && { ...line, width: Math.max(0.5, line.width * setup.scale) }, source, setup);
}

/** What stands in a frame: a table, a chart, a SmartArt drawing or an object of another program. */
async function importFrame(shape: Node, source: Source, setup: Setup, map: Map2): Promise<ElementInput[]> {
  const frame = [frameOf(kid(shape, 'xfrm'), setup.scale), ...source.below(shape).map((s) => frameOf(kid(s, 'spPr', 'xfrm'), setup.scale))].find(Boolean);
  const data = kid(shape, 'graphic', 'graphicData');
  if (!frame || !data) return [];
  const place = map(frame);
  const { palette } = source;
  const table = kid(data, 'tbl');
  if (table) {
    return layoutTable(table, place, { ...setup, palette, lists: [setup.defaults], bodies: [] }, setup.tables);
  }
  const rels = await setup.pkg.rels(source.part);
  const chart = kid(data, 'chart');
  if (chart) {
    const part = rels.get(attr(chart, 'r:id') ?? '')?.target;
    const made = part ? await layoutChart(await setup.pkg.xml(part), place, { palette, painter: setup.painter, measure: setup.measure, family: familyOf(palette.theme.fonts.minor), text: { hex: named(palette, 'tx1'), alpha: 1 } }) : null;
    if (!made) setup.note('A chart of a kind that cannot be drawn was left out');
    return made ?? [];
  }
  if (kid(data, 'relIds')) {
    // SmartArt: PowerPoint keeps a drawing of it next to its data, made of ordinary shapes.
    const number = /(\d+)\.xml$/.exec(rels.get(attr(kid(data, 'relIds'), 'r:dm') ?? '')?.target ?? '')?.[1];
    const drawings = [...rels.values()].filter((rel) => rel.type === 'diagramDrawing');
    const part = (drawings.find((rel) => rel.target.endsWith(`drawing${number}.xml`)) ?? (drawings.length === 1 ? drawings[0] : undefined))?.target;
    const tree = part ? kid(await setup.pkg.xml(part), 'spTree') : undefined;
    if (!part || !tree) {
      setup.note('A SmartArt drawing was left out');
      return [];
    }
    const out: ElementInput[] = [];
    for (const child of kids(tree)) out.push(...(await importShape(child, { ...source, part, below: () => [] }, setup, (inner) => map({ ...inner, x: inner.x + frame.x, y: inner.y + frame.y }))));
    return out;
  }
  // An object of another program (a sheet, a formula) comes with a picture of itself.
  const picture = kid(data, 'oleObj', 'pic');
  if (picture) return importPicture(picture, source, setup, map);
  setup.note('An embedded object was left out');
  return [];
}
