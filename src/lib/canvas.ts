/**
 * Canvas model + storage. Shared by the Astro server (API) and the
 * MCP server, so the validation rules live in one place only.
 *
 * The canvas holds one or more same-sized SLIDES:
 * - 1 slide        -> single image
 * - several slides -> carousel
 * Slide numbers are always 1-based (the first slide = 1).
 */
import { z } from 'zod';
import { designSystemSchema, type DesignSystem } from './design-system.ts';
import { dataPath, readJson, writeJsonAtomic } from './store.ts';

/** Available canvas size presets. */
export const PRESETS = {
  thumbnail: { label: 'Slide', width: 1200, height: 675 },
  'ig-feed': { label: 'IG Feed', width: 1080, height: 1440 },
  'ig-reels': { label: 'IG Reels', width: 1080, height: 1920 },
} as const;

export type PresetId = keyof typeof PRESETS;
export const DEFAULT_PRESET: PresetId = 'thumbnail';

/** Limit on the number of slides in one carousel (Instagram allows up to 20). */
export const MAX_SLIDES = 20;

export const presetSchema = z.enum(['thumbnail', 'ig-feed', 'ig-reels']);
export const elementTypeSchema = z.enum([
  'rect',
  'text',
  'circle',
  'triangle',
  'line',
  'arrow',
  'image',
  'table',
  'chart',
  'diagram',
  'node',
  'connector',
  'polygon',
]);

/** Direction of a line/arrow inside its box (from start point to end; arrows have their head at the end). */
export const directionSchema = z.enum([
  'right',
  'left',
  'down',
  'up',
  'down-right',
  'down-left',
  'up-right',
  'up-left',
]);
export const chartTypeSchema = z.enum(['bar', 'line', 'pie', 'donut']);
/** Filled shapes for type "polygon". */
export const polygonShapeSchema = z.enum(['diamond', 'pentagon', 'hexagon', 'star', 'callout', 'heart']);

export const diagramTypeSchema = z.enum(['flowchart', 'network']);
/** Kinds of `node` item: flowchart shapes, network device icons, or general icons. */
export const nodeKindSchema = z.enum([
  'terminator',
  'process',
  'decision',
  'data',
  'internet',
  'router',
  'switch',
  'firewall',
  'server',
  'database',
  'pc',
  // more flowchart shapes
  'document',
  'subprocess',
  'junction',
  // more devices
  'wifi',
  'laptop',
  'printer',
  'smartphone',
  // general icons
  'check',
  'cross',
  'info',
  'warning',
  'pin',
  'phone',
  'mail',
  'calendar',
  'user',
]);
const nodeId = z.string().regex(/^[A-Za-z0-9_-]{1,12}$/);
const diagramNodesSchema = z
  .array(z.object({ id: nodeId, label: z.string().max(40).default(''), kind: nodeKindSchema.default('process') }))
  .max(24);
const diagramEdgesSchema = z
  .array(z.object({ from: nodeId, to: nodeId, label: z.string().max(24).default('') }))
  .max(48);

/** Images may only point to files uploaded via /api/upload (or be empty). */
export const UPLOAD_SRC_RE = /^\/api\/uploads\/[a-z0-9]+\.(png|jpg|gif|webp)$/;
const srcSchema = z.string().refine((v) => v === '' || UPLOAD_SRC_RE.test(v), {
  message: 'src must be the path of an uploaded image (/api/uploads/...)',
});
const cellsSchema = z.array(z.array(z.string().max(80)).min(1).max(8)).max(12);
const chartDataSchema = z
  .array(z.object({ label: z.string().max(30), value: z.number().finite().min(0) }))
  .max(12);

/**
 * Element fields the agent/client may set (without id).
 * x,y = top-left corner of the bounding box for ALL types:
 * - rect     : rectangle the size of the box
 * - circle   : ellipse that fits inside the box (a circle when width == height)
 * - triangle : isosceles triangle, apex at the top center of the box
 * - polygon  : other filled shapes per `shape` (diamond, star, speech bubble, ...)
 * - text     : text inside the box; font size = height / number of lines x 0.8
 * - line     : line inside the box per `direction`, `strokeWidth` thick
 * - arrow    : like line, with an arrowhead at its end
 * - image    : uploaded image (`src`) that fills the box (center-cropped if the ratio differs)
 * - table    : table from `cells`; the first row is the header
 * - chart    : `chartType` chart from `data`
 * - node     : one flowchart item / network device (`kind`) with the label in `text`
 * - connector: connecting line from element `from` to element `to`; its position follows
 *              those two elements (its own x/y/width/height box is not used for drawing)
 * - diagram  : (legacy) single-element flowchart / network diagram from `nodes` + `edges`
 */
export const fontFamilySchema = z.enum(['sans', 'serif', 'mono']);
export const textAlignSchema = z.enum(['left', 'center', 'right']);

export const elementInputSchema = z.object({
  type: elementTypeSchema,
  x: z.number().finite().describe('Left position of the bounding box (px)'),
  y: z.number().finite().describe('Top position of the bounding box (px)'),
  width: z.number().finite().positive().describe('Width of the bounding box (px)'),
  height: z.number().finite().positive().describe('Height of the bounding box (px)'),
  fill: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .default('#333333')
    .describe('CSS color, e.g. "#ff5a36" or "white"'),
  text: z
    .string()
    .max(500)
    .default('')
    .describe('Text content (only used by type "text"; "\\n" for a new line)'),
  // --- Type-specific data ---
  src: srcSchema.default('').describe('type "image": path of an image uploaded by the user'),
  strokeWidth: z.number().positive().max(200).default(6).describe('type "line"/"arrow": line thickness (px)'),
  direction: directionSchema
    .default('right')
    .describe('type "line"/"arrow": direction inside the box, e.g. "right" = left-center to right-center'),
  cells: cellsSchema
    .default([])
    .describe('type "table": cell contents per row, e.g. [["Name","Value"],["A","10"]]; first row = header'),
  chartType: chartTypeSchema.default('bar').describe('type "chart": bar, line, pie, or donut'),
  data: chartDataSchema
    .default([])
    .describe('type "chart": data series, e.g. [{"label":"Jan","value":40}] (values >= 0)'),
  shape: polygonShapeSchema.default('diamond').describe('type "polygon": diamond, pentagon, hexagon, star, callout, heart'),
  dashed: z.boolean().default(false).describe('type "line"/"arrow"/"connector": dashed line'),
  bothEnds: z.boolean().default(false).describe('type "arrow": arrowheads at both ends'),
  kind: nodeKindSchema.default('process').describe('type "node": flowchart shape or network device icon'),
  from: z.string().max(64).default('').describe('type "connector": id of the source element (on the same slide)'),
  to: z.string().max(64).default('').describe('type "connector": id of the target element (on the same slide)'),
  arrow: z.boolean().default(true).describe('type "connector": true = arrowhead at the target'),
  diagramType: diagramTypeSchema.default('flowchart').describe('type "diagram": flowchart or network'),
  nodes: diagramNodesSchema
    .default([])
    .describe('type "diagram": nodes, e.g. [{"id":"n1","label":"Start","kind":"terminator"}]'),
  edges: diagramEdgesSchema
    .default([])
    .describe('type "diagram": lines between nodes, e.g. [{"from":"n1","to":"n2","label":"Yes"}]'),
  // --- Style (all optional; defaults preserve the look of older elements) ---
  opacity: z.number().min(0).max(1).default(1).describe('Opacity 0..1 (1 = solid)'),
  radius: z.number().min(0).default(0).describe('Corner radius in px (rect only)'),
  fontFamily: fontFamilySchema.default('sans').describe('Text typeface: sans, serif, or mono'),
  bold: z.boolean().default(true).describe('Bold text'),
  italic: z.boolean().default(false).describe('Italic text'),
  underline: z.boolean().default(false).describe('Underlined text'),
  strike: z.boolean().default(false).describe('Strikethrough text'),
  uppercase: z.boolean().default(false).describe('Show text in uppercase'),
  align: textAlignSchema.default('left').describe('Text alignment inside its box'),
});

/**
 * A partial change to an element. Deliberately rewritten (not .partial()) so the
 * fill/text defaults are not filled in and overwrite the old values.
 */
export const elementPatchSchema = z.object({
  type: elementTypeSchema.optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  width: z.number().finite().positive().optional(),
  height: z.number().finite().positive().optional(),
  fill: z.string().trim().min(1).max(64).optional(),
  text: z.string().max(500).optional(),
  src: srcSchema.optional(),
  strokeWidth: z.number().positive().max(200).optional(),
  direction: directionSchema.optional(),
  cells: cellsSchema.optional(),
  chartType: chartTypeSchema.optional(),
  data: chartDataSchema.optional(),
  shape: polygonShapeSchema.optional(),
  dashed: z.boolean().optional(),
  bothEnds: z.boolean().optional(),
  kind: nodeKindSchema.optional(),
  from: z.string().max(64).optional(),
  to: z.string().max(64).optional(),
  arrow: z.boolean().optional(),
  diagramType: diagramTypeSchema.optional(),
  nodes: diagramNodesSchema.optional(),
  edges: diagramEdgesSchema.optional(),
  opacity: z.number().min(0).max(1).optional(),
  radius: z.number().min(0).optional(),
  fontFamily: fontFamilySchema.optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strike: z.boolean().optional(),
  uppercase: z.boolean().optional(),
  align: textAlignSchema.optional(),
});

export const elementSchema = elementInputSchema.extend({ id: z.string().min(1).max(64) });

export const slideSchema = z.object({
  id: z.string().min(1).max(64),
  elements: z.array(elementSchema),
});

export const canvasSchema = z.object({
  preset: presetSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** The slide currently shown in the UI (1-based); also the default target of agent tools. */
  activeSlide: z.number().int().min(1),
  slides: z.array(slideSchema).min(1).max(MAX_SLIDES),
  /** This design's design system; null for older designs that don't have one yet. */
  designSystem: designSystemSchema.nullable().default(null),
});

/** Legacy format (before carousels): elements directly at the root. */
const legacyCanvasSchema = z.object({
  preset: presetSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  elements: z.array(elementSchema),
});

/** 1-based slide number, used as a tool/API parameter. */
export const slideNumberSchema = z.number().int().min(1).max(MAX_SLIDES);

export type ElementInput = z.infer<typeof elementInputSchema>;
export type CanvasElement = z.infer<typeof elementSchema>;
export type Slide = z.infer<typeof slideSchema>;
export type CanvasState = z.infer<typeof canvasSchema>;

/** "Domain" validation error (its message is safe to show to the agent/user). */
export class CanvasError extends Error {}

const canvasFile = () => dataPath('canvas.json');

const randomId = (prefix: string) => prefix + Math.random().toString(36).slice(2, 8);

/**
 * A new slide. If the design has a design system, the slide gets a background in
 * the `background` color right away so all slides start from the same base.
 */
function newSlide(size: { width: number; height: number }, designSystem: DesignSystem | null): Slide {
  const elements: CanvasElement[] = [];
  if (designSystem) {
    elements.push({
      id: randomId('el_'),
      ...elementInputSchema.parse({
        type: 'rect',
        x: 0,
        y: 0,
        width: size.width,
        height: size.height,
        fill: designSystem.colors.background,
      }),
    });
  }
  return { id: randomId('sl_'), elements };
}

export function emptyCanvas(preset: PresetId = DEFAULT_PRESET, designSystem: DesignSystem | null = null): CanvasState {
  const { width, height } = PRESETS[preset];
  return { preset, width, height, activeSlide: 1, slides: [newSlide({ width, height }, designSystem)], designSystem };
}

/**
 * Read the canvas state. Legacy-format files are migrated into one slide;
 * if the file is missing / corrupt, fall back to the default empty canvas.
 */
export async function readCanvas(): Promise<CanvasState> {
  const raw = await readJson(canvasFile());

  const parsed = canvasSchema.safeParse(raw);
  if (parsed.success) {
    const state = parsed.data;
    state.activeSlide = Math.min(state.activeSlide, state.slides.length);
    return state;
  }

  const legacy = legacyCanvasSchema.safeParse(raw);
  if (legacy.success) {
    const { elements, ...rest } = legacy.data;
    return { ...rest, activeSlide: 1, slides: [{ id: randomId('sl_'), elements }], designSystem: null };
  }

  return emptyCanvas();
}

export async function writeCanvas(state: CanvasState): Promise<void> {
  await writeJsonAtomic(canvasFile(), state);
}

/** Why an element is outside the canvas, or null if it's fine. */
export function outOfBoundsReason(
  el: Pick<CanvasElement, 'x' | 'y' | 'width' | 'height'>,
  canvas: Pick<CanvasState, 'width' | 'height'>,
): string | null {
  const right = el.x + el.width;
  const bottom = el.y + el.height;
  if (el.x < 0 || el.y < 0 || right > canvas.width || bottom > canvas.height) {
    return (
      `Element is outside the ${canvas.width}x${canvas.height} canvas bounds: ` +
      `box x=${el.x}..${right}, y=${el.y}..${bottom}. ` +
      `Required: x>=0, y>=0, x+width<=${canvas.width}, y+height<=${canvas.height}.`
    );
  }
  return null;
}

function assertInBounds(el: CanvasElement, canvas: CanvasState): void {
  const reason = outOfBoundsReason(el, canvas);
  if (reason) throw new CanvasError(reason);
}

/** Element ids are unique across ALL slides, so update/delete only need the id. */
function newElementId(canvas: CanvasState): string {
  let id: string;
  do {
    id = randomId('el_');
  } while (canvas.slides.some((s) => s.elements.some((e) => e.id === id)));
  return id;
}

/** Get a slide by number (default: the active slide); error if it doesn't exist. */
function resolveSlide(canvas: CanvasState, slide?: number): { slide: Slide; number: number } {
  const number = slide ?? canvas.activeSlide;
  const found = canvas.slides[number - 1];
  if (!found) {
    throw new CanvasError(
      `Slide ${number} does not exist. The canvas has ${canvas.slides.length} slide(s) (1..${canvas.slides.length}).`,
    );
  }
  return { slide: found, number };
}

/** Find an element across all slides. */
function findElement(canvas: CanvasState, id: string): { slide: Slide; number: number; index: number } {
  for (const [i, slide] of canvas.slides.entries()) {
    const index = slide.elements.findIndex((e) => e.id === id);
    if (index !== -1) return { slide, number: i + 1, index };
  }
  throw new CanvasError(`Element with id "${id}" not found.`);
}

/** A connector must link two different (non-connector) elements on the same slide. */
function assertConnectorEnds(el: CanvasElement, slide: Slide): void {
  if (el.type !== 'connector') return;
  const find = (id: string) => slide.elements.find((e) => e.id === id && e.type !== 'connector');
  if (!find(el.from) || !find(el.to)) {
    throw new CanvasError(
      'A connector needs "from" and "to" set to ids of elements (not connectors) on the same slide.',
    );
  }
  if (el.from === el.to) throw new CanvasError('A connector cannot link an element to itself.');
}

// ---- Operations (each: read file -> modify -> write file) ----

/**
 * In-process serial queue. The agent can call several tools in
 * parallel; without this, two read-modify-write operations could overwrite each other.
 */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

/** Add an element to a slide (default: the active slide). */
export function addElement(
  input: ElementInput,
  slide?: number,
): Promise<{ element: CanvasElement; slide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const target = resolveSlide(canvas, slide);
    const element: CanvasElement = { id: newElementId(canvas), ...input };
    assertInBounds(element, canvas);
    assertConnectorEnds(element, target.slide);
    target.slide.elements.push(element);
    await writeCanvas(canvas);
    return { element, slide: target.number };
  });
}

export function updateElement(
  id: string,
  patch: Partial<ElementInput>,
): Promise<{ element: CanvasElement; slide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const found = findElement(canvas, id);

    // Drop undefined keys so they don't overwrite old values.
    const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const updated: CanvasElement = { ...found.slide.elements[found.index]!, ...clean };
    assertInBounds(updated, canvas);
    assertConnectorEnds(updated, found.slide);
    found.slide.elements[found.index] = updated;
    await writeCanvas(canvas);
    return { element: updated, slide: found.number };
  });
}

export function deleteElement(id: string): Promise<{ slide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const found = findElement(canvas, id);
    // Connector lines attached to this element are deleted too so they don't dangle.
    found.slide.elements = found.slide.elements.filter(
      (e) => e.id !== id && !(e.type === 'connector' && (e.from === id || e.to === id)),
    );
    await writeCanvas(canvas);
    return { slide: found.number };
  });
}

/**
 * Shift an element's stacking order one step within its slide:
 * "forward" = closer to the front (on top), "backward" = further back.
 */
export function reorderElement(id: string, direction: 'forward' | 'backward'): Promise<{ slide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const found = findElement(canvas, id);
    const list = found.slide.elements;
    const target = found.index + (direction === 'forward' ? 1 : -1);
    if (target >= 0 && target < list.length) {
      [list[found.index], list[target]] = [list[target]!, list[found.index]!];
      await writeCanvas(canvas);
    }
    return { slide: found.number };
  });
}

/**
 * Move an element to a given stacking position within its slide
 * (index 0 = backmost, last = frontmost). Used by the Layers panel.
 */
export function moveElement(id: string, index: number): Promise<{ slide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const found = findElement(canvas, id);
    const list = found.slide.elements;
    const target = Math.min(Math.max(index, 0), list.length - 1);
    if (target !== found.index) {
      const [el] = list.splice(found.index, 1);
      list.splice(target, 0, el!);
      await writeCanvas(canvas);
    }
    return { slide: found.number };
  });
}

/**
 * Clear the canvas; the size/preset stays.
 * - with `slide`   : only that slide's elements are deleted (the slide itself stays)
 * - without `slide`: start over -> ONE empty slide remains
 */
export function clearCanvas(slide?: number): Promise<{ removedElements: number; slideCount: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    let removedElements: number;
    if (slide === undefined) {
      removedElements = canvas.slides.reduce((n, s) => n + s.elements.length, 0);
      canvas.slides = [newSlide(canvas, canvas.designSystem)];
      canvas.activeSlide = 1;
    } else {
      const target = resolveSlide(canvas, slide);
      removedElements = target.slide.elements.length;
      target.slide.elements = [];
    }
    await writeCanvas(canvas);
    return { removedElements, slideCount: canvas.slides.length };
  });
}

/**
 * Add a new slide at the end and make it the active slide.
 * `copyFrom` copies another slide's elements (with new ids) — useful for keeping
 * the background/style of each carousel slide consistent. With `keep`, only those elements
 * of the source slide are copied (the shared frame), so the new slide can get its own layout.
 */
export function addSlide(
  copyFrom?: number,
  keep?: string[],
): Promise<{ slide: number; slideCount: number; elements: CanvasElement[] }> {
  return serial(async () => {
    const canvas = await readCanvas();
    if (canvas.slides.length >= MAX_SLIDES) {
      throw new CanvasError(`The number of slides is already at the maximum (${MAX_SLIDES}).`);
    }
    // An empty slide starts from the design system background; a copy uses its source slide's content.
    const created: Slide = copyFrom === undefined ? newSlide(canvas, canvas.designSystem) : { id: randomId('sl_'), elements: [] };
    // The source elements that are copied, in their original order.
    let copied: CanvasElement[] = [];
    if (copyFrom !== undefined) {
      const source = resolveSlide(canvas, copyFrom).slide;
      const missing = (keep ?? []).filter((id) => !source.elements.some((el) => el.id === id));
      if (missing.length > 0) {
        throw new CanvasError(`Slide ${copyFrom} has no element with id ${missing.map((id) => `"${id}"`).join(', ')}.`);
      }
      copied = keep ? source.elements.filter((el) => keep.includes(el.id)) : source.elements;
      for (const el of copied) {
        // ids are made one by one after the slide is added, so the uniqueness check covers earlier copies.
        created.elements.push({ ...el, id: '' });
      }
    }
    canvas.slides.push(created);
    if (copyFrom !== undefined) {
      // Copied elements get new ids; connector ends are mapped to those new ids.
      const renamed = new Map<string, string>();
      created.elements.forEach((el, i) => {
        el.id = newElementId(canvas);
        renamed.set(copied[i]!.id, el.id);
      });
      for (const el of created.elements) {
        if (el.type !== 'connector') continue;
        el.from = renamed.get(el.from) ?? el.from;
        el.to = renamed.get(el.to) ?? el.to;
      }
    }
    canvas.activeSlide = canvas.slides.length;
    await writeCanvas(canvas);
    return { slide: canvas.activeSlide, slideCount: canvas.slides.length, elements: created.elements };
  });
}

/** Delete one slide along with its elements. The last slide cannot be deleted. */
export function deleteSlide(slide: number): Promise<{ slideCount: number; activeSlide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const target = resolveSlide(canvas, slide);
    if (canvas.slides.length === 1) {
      throw new CanvasError('The canvas must have at least 1 slide. Use clear_canvas to empty it.');
    }
    canvas.slides.splice(target.number - 1, 1);
    // Keep the active slide pointing at the same slide when possible.
    if (canvas.activeSlide > target.number) canvas.activeSlide -= 1;
    canvas.activeSlide = Math.min(canvas.activeSlide, canvas.slides.length);
    await writeCanvas(canvas);
    return { slideCount: canvas.slides.length, activeSlide: canvas.activeSlide };
  });
}

/** Select the slide shown in the UI (which also becomes the default tool target). */
export function setActiveSlide(slide: number): Promise<{ activeSlide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    canvas.activeSlide = resolveSlide(canvas, slide).number;
    await writeCanvas(canvas);
    return { activeSlide: canvas.activeSlide };
  });
}

/** A rect that covers the whole canvas is treated as the background. */
function isBackground(el: CanvasElement, canvas: Pick<CanvasState, 'width' | 'height'>): boolean {
  return el.type === 'rect' && el.x <= 0 && el.y <= 0 && el.x + el.width >= canvas.width && el.y + el.height >= canvas.height;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Adapt one element from the old canvas size to the new one:
 * - the background is stretched to fill the new canvas
 * - other elements are scaled uniformly (no squashing) and the whole design is centered
 */
function fitElement(
  el: CanvasElement,
  from: Pick<CanvasState, 'width' | 'height'>,
  to: Pick<CanvasState, 'width' | 'height'>,
): CanvasElement {
  if (isBackground(el, from)) return { ...el, x: 0, y: 0, width: to.width, height: to.height };
  const scale = Math.min(to.width / from.width, to.height / from.height);
  const offsetX = (to.width - from.width * scale) / 2;
  const offsetY = (to.height - from.height * scale) / 2;
  return {
    ...el,
    x: round2(offsetX + el.x * scale),
    y: round2(offsetY + el.y * scale),
    width: round2(el.width * scale),
    height: round2(el.height * scale),
    radius: round2(el.radius * scale),
    strokeWidth: round2(Math.max(1, el.strokeWidth * scale)),
  };
}

/**
 * Change the canvas size (all slides) to a preset. Elements are never deleted.
 * - fit = false: element positions/sizes are left as they are
 * - fit = true : elements are converted too (see fitElement) so the design stays intact
 * Elements that end up out of bounds are reported via `outOfBounds`.
 */
export function setCanvasSize(
  preset: PresetId,
  options: { fit?: boolean } = {},
): Promise<{ canvas: CanvasState; outOfBounds: { id: string; slide: number }[] }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const { width, height } = PRESETS[preset];
    const target = { width, height };
    const resized = canvas.width !== width || canvas.height !== height;
    const slides =
      options.fit && resized
        ? canvas.slides.map((s) => ({ ...s, elements: s.elements.map((e) => fitElement(e, canvas, target)) }))
        : canvas.slides;
    const next: CanvasState = { ...canvas, preset, width, height, slides };
    await writeCanvas(next);
    const outOfBounds = next.slides.flatMap((s, i) =>
      s.elements.filter((e) => outOfBoundsReason(e, next)).map((e) => ({ id: e.id, slide: i + 1 })),
    );
    return { canvas: next, outOfBounds };
  });
}

/** Set / replace this design's design system. Existing elements are not changed. */
export function setDesignSystem(designSystem: DesignSystem): Promise<void> {
  return serial(async () => {
    const canvas = await readCanvas();
    canvas.designSystem = designSystem;
    await writeCanvas(canvas);
  });
}
