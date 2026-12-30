/**
 * Finishing effects ("harness"): the soft layers that turn a flat slide into a lit one.
 *
 * A slide made of text and solid shapes looks like a draft however good its layout is. What
 * makes it look produced is always the same few things, and each has a name: a backdrop (the
 * background is a wash of light, not one flat color), a glow (light behind what matters), a
 * soft shadow (a card sits above the page), a vignette (darker edges pull the eye in) and
 * grain (a film texture that also hides banding in the gradients).
 *
 * The agent asks for one by name (`add_effect` in the MCP server). This file draws it from the
 * design system, sized for the slide, and lib/canvas.ts puts it where its kind belongs in the
 * stack. So the look does not depend on the agent writing SVG filters by hand, and the layers
 * end up where the video export can draw them once (lib/export-video.ts) instead of on every
 * frame: base layers at the bottom of the stack, overlays pinned on top.
 *
 * Two more belong to an element and move: `corners`, a frame of four corner marks around it, and
 * `ripple`, a ring that runs through the dots of the `dots` background from it. Those are elements
 * the shared renderer draws (scripts/render.ts). A cursor that clicks (addCursor) is an ordinary
 * shape with its keyframes worked out here.
 */
import { CanvasError, MAX_KEYFRAMES, addElement, elementInputSchema, placeEffect, readCanvas, updateElement, type CanvasElement, type CanvasState, type Effect } from './canvas.ts';
import { DEFAULT_COLORS } from './design-system.ts';
import { drawSvg } from './images.ts';
import { resolveColor } from './render-png.ts';

export const EFFECT_ROLES = ['primary', 'secondary', 'accent', 'text', 'background'] as const;
export type EffectRole = (typeof EFFECT_ROLES)[number];
export const BACKDROP_FROM = ['top-left', 'top-right', 'top', 'bottom', 'center'] as const;
export type BackdropFrom = (typeof BACKDROP_FROM)[number];

export interface EffectRequest {
  effect: Effect;
  slide?: number;
  /** glow, shadow: the element it belongs to. */
  target?: string;
  /** backdrop, glow: which design-system color the light has. */
  color?: EffectRole;
  /** 0..1, how visible it is (0.5 = the default look). */
  strength?: number;
  /** backdrop: where the light comes from. */
  from?: BackdropFrom;
  /** ripple: the second of the slide it starts. */
  at?: number;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const SVG = 'xmlns="http://www.w3.org/2000/svg"';
const n = (value: number) => String(Math.round(value * 100) / 100);

/** Relative luminance (0 = black, 1 = white) of any CSS color, as the renderer draws it. */
function luminance(color: string): number {
  const { hex } = resolveColor(color);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const s = parseInt(hex.slice(i, i + 2), 16) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const hexOf = (color: string) => '#' + resolveColor(color).hex.toLowerCase();

/** The part of `box` that lies on the canvas, in whole px; null if none of it does. */
function onCanvas(box: Box, canvas: Pick<CanvasState, 'width' | 'height'>): Box | null {
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const right = Math.min(canvas.width, Math.ceil(box.x + box.width));
  const bottom = Math.min(canvas.height, Math.ceil(box.y + box.height));
  return right - x >= 2 && bottom - y >= 2 ? { x, y, width: right - x, height: bottom - y } : null;
}

/** The slide's own background color: its full-canvas rect, else the design system's, else white. */
function backgroundOf(canvas: CanvasState, slide: CanvasState['slides'][number]): string {
  const rect = slide.elements.find((el) => el.type === 'rect' && el.x <= 0 && el.y <= 0 && el.x + el.width >= canvas.width && el.y + el.height >= canvas.height);
  return rect?.fill ?? canvas.designSystem?.colors.background ?? '#ffffff';
}

/** Distance between the dots of the `dots` background; a ripple lights up the same ones. */
const dotGap = (canvas: Pick<CanvasState, 'width' | 'height'>) => Math.round(Math.min(canvas.width, canvas.height) * 0.028);

/** Soft pictures need few pixels: they are drawn small and enlarged, which keeps the files light. */
const SOFT_WIDTH = 480;

/**
 * Draw one effect and put it on the slide. Asking again for an effect the slide already has
 * replaces it (a glow or shadow: the one of the same target), so strength and color can be tuned.
 */
export async function addEffect(request: EffectRequest): Promise<{
  id: string;
  effect: Effect;
  slide: number;
  replaced: number;
  box: Box;
  pinned: boolean;
  note: string;
}> {
  const canvas = await readCanvas();
  const number = request.slide ?? canvas.activeSlide;
  const slide = canvas.slides[number - 1];
  if (!slide) throw new CanvasError(`Slide ${number} does not exist. The canvas has ${canvas.slides.length} slide(s).`);

  const strength = Math.min(1, Math.max(0, request.strength ?? 0.5));
  const palette = canvas.designSystem?.colors ?? DEFAULT_COLORS;
  const background = backgroundOf(canvas, slide);
  const dark = luminance(background) < 0.25;
  const short = Math.min(canvas.width, canvas.height);
  const full: Box = { x: 0, y: 0, width: canvas.width, height: canvas.height };
  const { effect } = request;

  const needsTarget = ['glow', 'shadow', 'corners', 'ripple'].includes(effect);
  const target = needsTarget ? slide.elements.find((el) => el.id === request.target) : undefined;
  if (needsTarget && !target) {
    throw new CanvasError(
      request.target
        ? `Slide ${number} has no element with id "${request.target}".`
        : `A ${effect} belongs to an element: pass \`target\` with the id of the element it should sit ${{ glow: 'behind', shadow: 'under', corners: 'around' }[effect as string] ?? 'run out from'}.`,
    );
  }
  if (target?.effect) throw new CanvasError('The target is itself a finishing layer. Pass the id of the element the effect is for.');
  if (target?.type === 'connector') throw new CanvasError('A connector has no box of its own, so it cannot carry an effect.');

  if (effect === 'corners' || effect === 'ripple') {
    const el = target!;
    const fill = hexOf(palette[request.color ?? 'accent']);
    let input;
    if (effect === 'corners') {
      const stroke = Math.max(2, Math.round(short * (0.002 + 0.004 * strength)));
      const gap = short * 0.018;
      const around = onCanvas({ x: el.x - gap, y: el.y - gap, width: el.width + gap * 2, height: el.height + gap * 2 }, canvas);
      if (!around) throw new CanvasError('The target lies outside the canvas.');
      input = elementInputSchema.parse({ type: 'rect', ...around, fill, strokeWidth: stroke, effect, from: el.id, pinned: el.pinned });
    } else {
      const at = request.at ?? 0;
      if (at >= slide.duration) throw new CanvasError(`The slide lasts ${slide.duration} s: start the ripple before that (\`at\`).`);
      const seconds = 1.1;
      input = elementInputSchema.parse({
        type: 'rect', x: el.x, y: el.y, width: el.width, height: el.height, fill, effect, from: el.id, pinned: el.pinned,
        radius: Math.round(short * (0.3 + 0.5 * strength)), strokeWidth: dotGap(canvas),
        animIn: 'appear', animStart: at, animDuration: seconds, animEnd: Math.round((at + seconds) * 1000) / 1000,
      });
    }
    // Corners: one frame per element. Ripples: as many as there are moments for one.
    const placed = await placeEffect(input, number, (o) => o.effect === effect && o.from === el.id && (effect === 'corners' || Math.abs(o.animStart - input.animStart) < 0.3), effect === 'corners' ? el.id : undefined);
    return {
      id: placed.element.id, effect, slide: placed.slide, replaced: placed.replaced, box: { x: input.x, y: input.y, width: input.width, height: input.height }, pinned: input.pinned,
      note: effect === 'corners'
        ? 'Four corner marks around the element; they come, move and go with it. After a resize of the element call add_effect again.'
        : `A ring of lit dots running out from the element at ${input.animStart} s, under all content. It is only seen in the video (check_slide with \`at\`).`,
    };
  }

  let box: Box = full;
  let svg: string;
  let width = SOFT_WIDTH;
  let note: string;

  if (effect === 'backdrop') {
    const color = hexOf(palette[request.color ?? 'primary']);
    // On a dark slide the wash can be strong; on a light one a little color already reads as a tint.
    const opacity = dark ? 0.14 + 0.24 * strength : 0.05 + 0.16 * strength;
    const from = request.from ?? 'top-left';
    const stops = `<stop offset="0" stop-color="${color}" stop-opacity="${n(opacity)}"/><stop offset="1" stop-color="${color}" stop-opacity="0"/>`;
    const line: Record<Exclude<BackdropFrom, 'center'>, string> = {
      'top-left': 'x1="0" y1="0" x2="0.55" y2="0.7"',
      'top-right': 'x1="1" y1="0" x2="0.45" y2="0.7"',
      top: 'x1="0" y1="0" x2="0" y2="0.65"',
      bottom: 'x1="0" y1="1" x2="0" y2="0.35"',
    };
    const gradient =
      from === 'center'
        ? `<radialGradient id="g" cx="0.5" cy="0.45" r="0.6">${stops}</radialGradient>`
        : `<linearGradient id="g" ${line[from]}>${stops}</linearGradient>`;
    svg = `<svg ${SVG} viewBox="0 0 ${full.width} ${full.height}"><defs>${gradient}</defs><rect width="${full.width}" height="${full.height}" fill="url(#g)"/></svg>`;
    note = `A wash of ${request.color ?? 'primary'} from the ${from}, under all content.`;
  } else if (effect === 'dots') {
    const gap = dotGap(canvas);
    // Drawn at full size: small dots do not survive being enlarged.
    width = canvas.width;
    const color = hexOf(palette[request.color ?? 'text']);
    svg =
      `<svg ${SVG} viewBox="0 0 ${full.width} ${full.height}"><defs><pattern id="d" width="${gap}" height="${gap}" patternUnits="userSpaceOnUse">` +
      `<circle cx="${n(gap / 2)}" cy="${n(gap / 2)}" r="${n(Math.max(1, gap * 0.075))}" fill="${color}" fill-opacity="${n(0.1 + 0.24 * strength)}"/></pattern></defs>` +
      `<rect width="${full.width}" height="${full.height}" fill="url(#d)"/></svg>`;
    note = 'A grid of small dots under all content. A "ripple" runs through these dots.';
  } else if (effect === 'vignette') {
    const opacity = dark ? 0.26 + 0.34 * strength : 0.06 + 0.14 * strength;
    svg =
      `<svg ${SVG} viewBox="0 0 ${full.width} ${full.height}"><defs><radialGradient id="v" cx="0.5" cy="0.5" r="0.75">` +
      `<stop offset="0.5" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="${n(opacity)}"/>` +
      `</radialGradient></defs><rect width="${full.width}" height="${full.height}" fill="url(#v)"/></svg>`;
    note = 'Darker edges over everything; pinned, so a camera does not move it.';
  } else if (effect === 'grain') {
    // Noise has to stay fine: half the canvas resolution, the smallest that still reads as film grain.
    width = Math.min(720, Math.round(canvas.width / 2));
    const height = Math.round((width * canvas.height) / canvas.width);
    const alpha = 0.035 + 0.06 * strength;
    svg =
      `<svg ${SVG} viewBox="0 0 ${width} ${height}"><defs><filter id="n" x="0" y="0" width="100%" height="100%">` +
      `<feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7"/>` +
      `<feColorMatrix type="matrix" values="0.33 0.33 0.33 0 0  0.33 0.33 0.33 0 0  0.33 0.33 0.33 0 0  0 0 0 0 ${n(alpha)}"/>` +
      `</filter></defs><rect width="${width}" height="${height}" filter="url(#n)"/></svg>`;
    note = 'A fine film texture over everything; pinned. Add it last.';
  } else if (effect === 'glow') {
    const el = target!;
    const color = hexOf(palette[request.color ?? 'accent']);
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    // Wider than what it lights, but never a fog over the whole slide.
    const radius = Math.min(Math.max(el.width, el.height) * 0.8, short * 0.62);
    const visible = onCanvas({ x: cx - radius, y: cy - radius, width: radius * 2, height: radius * 2 }, canvas);
    if (!visible) throw new CanvasError('The target lies outside the canvas.');
    box = visible;
    const opacity = dark ? 0.2 + 0.3 * strength : 0.1 + 0.22 * strength;
    svg =
      `<svg ${SVG} viewBox="${box.x} ${box.y} ${box.width} ${box.height}"><defs><radialGradient id="g">` +
      `<stop offset="0" stop-color="${color}" stop-opacity="${n(opacity)}"/><stop offset="0.55" stop-color="${color}" stop-opacity="${n(opacity * 0.35)}"/>` +
      `<stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient></defs>` +
      `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(radius)}" fill="url(#g)"/></svg>`;
    note = `A soft light in ${request.color ?? 'accent'} behind the element, under all content.`;
  } else {
    const el = target!;
    // One light for the whole design: it comes from above, so every shadow falls straight down.
    const blur = short * (0.012 + 0.022 * strength);
    const drop = blur * 0.7;
    const reach = blur * 3;
    const visible = onCanvas({ x: el.x - reach, y: el.y - reach + drop, width: el.width + reach * 2, height: el.height + reach * 2 }, canvas);
    if (!visible) throw new CanvasError('The target lies outside the canvas.');
    box = visible;
    const opacity = dark ? 0.42 + 0.2 * strength : 0.14 + 0.14 * strength;
    const shape =
      el.type === 'circle'
        ? `<ellipse cx="${n(el.x + el.width / 2)}" cy="${n(el.y + el.height / 2 + drop)}" rx="${n(el.width / 2)}" ry="${n(el.height / 2)}"`
        : `<rect x="${n(el.x)}" y="${n(el.y + drop)}" width="${n(el.width)}" height="${n(el.height)}" rx="${n(el.type === 'rect' ? el.radius : 0)}"`;
    svg =
      `<svg ${SVG} viewBox="${box.x} ${box.y} ${box.width} ${box.height}"><defs>` +
      `<filter id="b" filterUnits="userSpaceOnUse" x="${n(el.x - reach)}" y="${n(el.y - reach + drop)}" width="${n(el.width + reach * 2)}" height="${n(el.height + reach * 2)}">` +
      `<feGaussianBlur stdDeviation="${n(blur)}"/></filter></defs>${shape} fill="#000" fill-opacity="${n(opacity)}" filter="url(#b)"/></svg>`;
    note = 'A soft shadow falling straight down from the element. Move or resize the element later? Call add_effect again for it.';
  }

  const image = await drawSvg(svg, Math.min(width, Math.max(16, box.width)));
  const input = elementInputSchema.parse({
    type: 'image',
    ...box,
    src: image.src,
    effect,
    // Which element a glow or shadow belongs to (canvas.ts moves and deletes it along with that element).
    from: target?.id ?? '',
    pinned: effect === 'vignette' || effect === 'grain',
  });
  // The same effect again replaces the old one; a glow or shadow only the one of the same element
  // (by its id, or by its place when the slide was copied and the ids changed).
  const near = (el: CanvasElement) => Math.abs(el.x + el.width / 2 - (box.x + box.width / 2)) < short * 0.04 && Math.abs(el.y + el.height / 2 - (box.y + box.height / 2)) < short * 0.04;
  const placed = await placeEffect(input, number, (el) => el.effect === effect && (!needsTarget || el.from === target!.id || near(el)), target?.id);
  return { id: placed.element.id, effect, slide: placed.slide, replaced: placed.replaced, box, pinned: input.pinned, note };
}

export interface CursorRequest {
  slide?: number;
  /** What it goes to and presses, in order, with the second of the slide of each press. */
  clicks: { target: string; at: number }[];
  /** Run a ripple out from each press. */
  ripple?: boolean;
}

/** Seconds the cursor takes to get to something, if there is time, and rests on it before pressing. */
const TRAVEL_SECONDS = 0.7;
const REST_SECONDS = 0.12;
const PRESS_SECONDS = 0.14;
export const MAX_CLICKS = 6;

const seconds = (value: number) => Math.round(value * 1000) / 1000;

/** The keyframes of a cursor drawn at `home` that goes to `el` and presses it at `at`, being free from second `free`. */
function clickKeyframes(el: Box, at: number, free: number, home: { x: number; y: number }): CanvasElement['keyframes'] {
  const arrives = at - REST_SECONDS;
  // The tip lands a little below and right of the middle, so the label stays readable.
  const dx = Math.round(el.x + el.width * 0.62 - home.x);
  const dy = Math.round(el.y + el.height * 0.6 - home.y);
  return [
    { t: seconds(Math.max(free, arrives - TRAVEL_SECONDS)) },
    { t: seconds(arrives), dx, dy },
    { t: seconds(at), scale: 0.8, ease: 'out' },
    { t: seconds(at + PRESS_SECONDS), scale: 1, ease: 'out' },
  ];
}

/** Put a mouse cursor on a slide that travels to elements and clicks them. */
export async function addCursor(request: CursorRequest): Promise<{ id: string; slide: number; clicks: { target: string; at: number }[]; ripples: string[] }> {
  const canvas = await readCanvas();
  const number = request.slide ?? canvas.activeSlide;
  const slide = canvas.slides[number - 1];
  if (!slide) throw new CanvasError(`Slide ${number} does not exist. The canvas has ${canvas.slides.length} slide(s).`);
  const clicks = [...request.clicks].sort((a, b) => a.at - b.at);
  const short = Math.min(canvas.width, canvas.height);
  const width = Math.round(short * 0.05);
  const height = Math.round(width * 1.2);
  // It comes from the lower right, where a hand would leave it.
  const x = Math.round(canvas.width * 0.84);
  const y = Math.round(canvas.height * 0.86);

  const keyframes: CanvasElement['keyframes'] = [];
  let free = 0;
  for (const { target, at } of clicks) {
    const el = slide.elements.find((o) => o.id === target);
    if (!el || el.effect) throw new CanvasError(`Slide ${number} has no element with id "${target}" to click.`);
    if (at - REST_SECONDS - free < 0.2) throw new CanvasError(`No time to get to "${target}" by ${at} s: leave at least ${seconds(free + REST_SECONDS + 0.2)} s before that click.`);
    if (at + PRESS_SECONDS > slide.duration) throw new CanvasError(`The click at ${at} s falls outside the slide, which lasts ${slide.duration} s.`);
    keyframes.push(...clickKeyframes(el, at, free, { x, y }));
    free = at + PRESS_SECONDS;
  }

  const palette = canvas.designSystem?.colors ?? DEFAULT_COLORS;
  const fill = luminance(palette.text) <= luminance(palette.background) ? palette.text : palette.background;
  const starts = Math.max(0, keyframes[0]!.t - 0.2);
  const { element } = await addElement(
    elementInputSchema.parse({ type: 'polygon', shape: 'cursor', x, y, width, height, fill, keyframes, ...(starts > 0 ? { animIn: 'fade', animStart: seconds(starts), animDuration: 0.2 } : {}) }),
    number,
  );
  const ripples: string[] = [];
  if (request.ripple ?? true) for (const { target, at } of clicks) ripples.push((await addEffect({ effect: 'ripple', slide: number, target, at })).id);
  return { id: element.id, slide: number, clicks, ripples };
}

/**
 * One more click, for the button in the editor: the cursor already on the slide goes on to
 * `target`, and a slide without one gets a cursor. `at` is where the playhead is; a moment the
 * cursor cannot make becomes the first one it can.
 */
export async function addClick({ slide: wanted, target, at }: { slide?: number; target: string; at: number }): Promise<{ id: string; at: number }> {
  const canvas = await readCanvas();
  const number = wanted ?? canvas.activeSlide;
  const slide = canvas.slides[number - 1];
  if (!slide) throw new CanvasError(`Slide ${number} does not exist. The canvas has ${canvas.slides.length} slide(s).`);
  const el = slide.elements.find((o) => o.id === target);
  if (!el || el.effect || el.type === 'connector' || (el.type === 'polygon' && el.shape === 'cursor')) throw new CanvasError('Select the element the cursor should click first.');

  const cursor = slide.elements.findLast((o) => o.type === 'polygon' && o.shape === 'cursor' && !o.locked && o.animEnd === 0 && o.keyframes.length > 0);
  const free = cursor ? cursor.keyframes.at(-1)!.t : 0;
  const click = seconds(Math.max(at, free + TRAVEL_SECONDS + REST_SECONDS));
  if (click + PRESS_SECONDS > slide.duration) {
    throw new CanvasError(`This scene lasts ${slide.duration} s, too short for a click at ${click} s. Make the scene longer, or move the playhead back.`);
  }
  if (!cursor) return { id: (await addCursor({ slide: number, clicks: [{ target, at: click }] })).id, at: click };

  const keyframes = [...cursor.keyframes, ...clickKeyframes(el, click, free, cursor)];
  if (keyframes.length > MAX_KEYFRAMES) throw new CanvasError(`One cursor can make ${MAX_CLICKS} clicks in a scene. Put the next one in a new scene.`);
  await updateElement(cursor.id, { keyframes });
  await addEffect({ effect: 'ripple', slide: number, target, at: click });
  return { id: cursor.id, at: click };
}
