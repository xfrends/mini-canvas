/**
 * The `morph` transition: two scenes joined as if they were one picture that rearranges itself.
 *
 * An element with the same `match` name in both scenes travels from the box, corners and color it
 * ended with to those it has in the new scene. What exactly repeats just stays. The rest of the old
 * scene fades away and the rest of the new one fades in (or makes its own entrance).
 *
 * It is not drawn over two scenes like the other transitions: the new scene simply begins with the
 * old one's elements still in it. So this file turns a slide into the slide to draw, and the
 * browser preview, the MP4 export and the still pictures all draw that. No DOM here.
 */
import { turnOf } from './turn.ts';
import { animationAt, cameraAt, cameraMatrix, cameraTrack, hasCamera, isAnimated, travelFor, type Box } from './animation.ts';
import type { CanvasElement, Slide } from './render.ts';

export const MORPH_SECONDS = 0.6;
/** How long what does not carry on takes to go. */
const LEAVE_SECONDS = 0.3;

interface Picture {
  width: number;
  height: number;
}

/** Where an element ended up in its scene: its box with its own motion and the camera applied, and how visible it was. */
function endOf(el: CanvasElement, slide: Slide, canvas: Picture): { box: Box; dx: number; dy: number; scale: number; rotate: number; opacity: number } | null {
  const t = Math.max(0, slide.duration - 0.001);
  const state = animationAt(el, t, travelFor(canvas), 1);
  if (!state.visible || state.opacity < 0.02 || state.pixels > 0.5 || state.lettersOut > 0.5) return null;
  const camera = hasCamera(slide.camera) && !el.pinned ? cameraMatrix(cameraAt(cameraTrack(slide.camera), t), canvas.width, canvas.height) : { scale: 1, dx: 0, dy: 0 };
  const scale = state.scale * camera.scale;
  const cx = (el.x + el.width / 2 + state.dx) * camera.scale + camera.dx;
  const cy = (el.y + el.height / 2 + state.dy) * camera.scale + camera.dy;
  return {
    box: { x: cx - (el.width * scale) / 2, y: cy - (el.height * scale) / 2, width: el.width * scale, height: el.height * scale },
    dx: cx - (el.x + el.width / 2),
    dy: cy - (el.y + el.height / 2),
    scale,
    rotate: state.rotate,
    opacity: state.opacity,
  };
}

const playsClip = (el: CanvasElement) => el.type === 'video' && Boolean(el.video);
const covers = (el: CanvasElement, canvas: Picture) => el.type === 'rect' && el.x <= 0 && el.y <= 0 && el.x + el.width >= canvas.width && el.y + el.height >= canvas.height;
const LOOK = ['type', 'fill', 'text', 'src', 'shape', 'kind', 'strokeWidth', 'direction', 'dashed', 'bothEnds', 'chartType', 'fontFamily', 'bold', 'italic', 'underline', 'strike', 'uppercase', 'align', 'blur', 'opacity', 'effect', 'fillTo', 'fillAngle', 'borderWidth', 'borderColor', 'letterSpacing', 'lineSpacing'] as const;
const sameLook = (a: CanvasElement, b: CanvasElement) => LOOK.every((key) => (a[key] ?? '') === (b[key] ?? '')) && JSON.stringify([a.cells, a.data, a.effects]) === JSON.stringify([b.cells, b.data, b.effects]);

/** The name an element goes by across scenes; its shadow, glow and corners go by its name too. */
function nameOf(el: CanvasElement, slide: Slide): string {
  if (!el.effect) return el.match ?? '';
  const owner = slide.elements.find((o) => o.id === el.from)?.match;
  return owner ? `${owner}\n${el.effect}` : '';
}

/**
 * Slide `index` as it is drawn in the video: itself, or for a `morph` transition the slide with
 * what is left of the one before. `slides` are the design's own slides.
 */
export function shownSlide<S extends Slide>(slides: readonly S[], index: number, canvas: Picture): S {
  const slide = slides[index]!;
  const before = slides[index - 1];
  if (!before || slide.transition !== 'morph') return slide;

  const seconds = Math.min(MORPH_SECONDS, slide.duration);
  const old = before.elements.filter((el) => !playsClip(el) && el.type !== 'connector' && el.effect !== 'ripple').flatMap((el) => {
    const end = endOf(el, before, canvas);
    return end ? [{ el, end, name: nameOf(el, before) }] : [];
  });
  /** The old scene's elements that carry on, each with the id of what it becomes. */
  const gone = new Map<CanvasElement, string>();
  const movingOut = new Map<string, CanvasElement>();

  const stayed = new Set<string>();
  const elements = slide.elements.map((el): CanvasElement => {
    if (playsClip(el) || el.type === 'connector' || el.effect === 'ripple') return el;
    const name = nameOf(el, slide);
    const twin = name ? old.find((o) => o.name === name && !gone.has(o.el)) : undefined;
    const to: Box = { x: el.x, y: el.y, width: el.width, height: el.height };
    if (twin) {
      gone.set(twin.el, el.id);
      const whole = el.type === twin.el.type && (el.type === 'rect' || sameLook(el, twin.el));
      const morph = { from: twin.end.box, to, seconds };
      if (!whole) movingOut.set(el.id, { ...twin.el, id: `${twin.el.id}-was`, animIn: 'none', animEnd: 0, animOut: 'none', keyframes: [], pinned: el.pinned, morph: { ...morph, role: 'out' } });
      return { ...el, animIn: 'none', animStart: 0, morph: { ...morph, role: whole ? 'whole' : 'in', radius: (twin.el.radius ?? 0) * twin.end.scale, fill: twin.el.fill, ...(twin.el.fillTo ? { fillTo: twin.el.fillTo } : {}), ...(whole ? { turn: turnOf(twin.el) } : {}) } };
    }
    // The same thing in the same place: it was there and it stays.
    const still = old.find((o) => !gone.has(o.el) && !o.name && sameLook(o.el, el) && turnOf(o.el) === turnOf(el) && Math.abs(o.end.box.x - el.x) < 0.5 && Math.abs(o.end.box.y - el.y) < 0.5 && Math.abs(o.end.box.width - el.width) < 0.5 && Math.abs(o.end.box.height - el.height) < 0.5 && (o.el.radius ?? 0) === (el.radius ?? 0) && o.end.rotate === 0 && o.end.opacity > 0.98);
    if (still && !el.keyframes?.length) {
      gone.set(still.el, el.id);
      stayed.add(el.id);
      return { ...el, animIn: 'none', animStart: 0 };
    }
    if (el.animIn !== 'none' || covers(el, canvas) || isAnimated(el)) return el;
    return { ...el, animIn: 'fade', animStart: 0.15, animDuration: 0.35 };
  });

  // A line between two things waits until both are in their place.
  elements.forEach((el, i) => {
    if (el.type !== 'connector' || el.animIn !== 'none' || (stayed.has(el.from) && stayed.has(el.to))) return;
    elements[i] = { ...el, animIn: 'fade', animStart: seconds * 0.8, animDuration: 0.25 };
  });

  // What does not carry on: held where it ended, and faded out over the new background.
  const leave = ({ el, end }: (typeof old)[number]): CanvasElement => ({
    ...el,
    id: `${el.id}-was`,
    animIn: 'none',
    animStart: 0,
    animOut: 'fade',
    animEnd: LEAVE_SECONDS,
    keyframes: [{ t: 0, dx: end.dx, dy: end.dy, scale: end.scale, rotate: end.rotate, opacity: end.opacity }],
  });
  let floor = 0;
  while (floor < elements.length && (covers(elements[floor]!, canvas) || elements[floor]!.effect === 'backdrop' || elements[floor]!.effect === 'dots')) floor++;
  // Each stays right above what it lay on, so a label does not vanish under the card it was on.
  const above = new Map<string, CanvasElement[]>();
  const bottom: CanvasElement[] = [];
  let under = bottom;
  for (const o of old) {
    const now = gone.get(o.el);
    if (now === undefined) under.push(leave(o));
    else if (elements.findIndex((el) => el.id === now) >= floor) above.set(now, (under = above.get(now) ?? []));
  }
  const drawn = elements.slice(floor).flatMap((el) => [...(movingOut.has(el.id) ? [movingOut.get(el.id)!] : []), el, ...(above.get(el.id) ?? [])]);
  return { ...slide, elements: [...elements.slice(0, floor), ...bottom, ...drawn] };
}

/** How many things carry on by name into slide `index`. */
export function carriedOver(slides: readonly Slide[], index: number): number {
  const names = new Set((slides[index - 1]?.elements ?? []).map((el) => el.match).filter(Boolean));
  return (slides[index]?.elements ?? []).filter((el) => el.match && names.has(el.match)).length;
}
