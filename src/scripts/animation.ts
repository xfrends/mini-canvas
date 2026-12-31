/**
 * Element animation in the video: where an element is, and how visible, at a moment of its scene.
 *
 * One function decides it for both the browser preview and the exported file, so they move the
 * same way. No DOM here: `animationAt` returns numbers, and render.ts applies them to the SVG.
 *
 * In:  the element is absent before `animStart`, then appears over `animDuration` seconds
 *      (`appear`: at once).
 * Out: with `animEnd` > 0 the element is gone from that second; `animOut` plays just before it.
 * In between, `keyframes` move, scale, turn and fade it. A scene's camera is a keyframe track of
 * the same kind (`cameraTrack`), applied to everything in the scene that is not pinned.
 * An element that carries on from the scene before (the `morph` transition, morph.ts) starts in
 * the box it had there.
 */

export type AnimIn = 'none' | 'appear' | 'fade' | 'rise' | 'drop' | 'slide-left' | 'slide-right' | 'pop' | 'words' | 'letters' | 'pixels';
export type AnimOut = 'none' | 'fade' | 'rise' | 'drop' | 'pop' | 'letters' | 'pixels';

/** How a value travels to a keyframe: at an even pace, starting slowly, landing softly, or both. */
export type Ease = 'linear' | 'in' | 'out' | 'in-out';

/**
 * One moment of an element's own motion during its scene: `t` seconds in, the element is moved
 * by (`dx`, `dy`) canvas px from its box, scaled and turned around its center, at this opacity.
 * A field that is left out keeps the value it had at the keyframe before (or its rest value:
 * no offset, scale 1, no turn, opacity 1). Values glide from one keyframe to the next.
 */
export interface Keyframe {
  t: number;
  dx?: number;
  dy?: number;
  scale?: number;
  rotate?: number;
  opacity?: number;
  /** How the values arrive at this keyframe (default in-out). */
  ease?: Ease;
}

/**
 * One moment of a scene's camera: `zoom` (1 = the whole canvas) with the canvas point (`x`, `y`),
 * as shares of its width and height, in the middle of the picture.
 */
export interface CameraKey {
  t: number;
  zoom?: number;
  x?: number;
  y?: number;
  ease?: Ease;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How an element carries on from the scene before (made by morph.ts, never stored). */
export interface Morph {
  from: Box;
  to: Box;
  seconds: number;
  /** `whole` = one thing that changes shape; `in` / `out` = the new and the old look, crossfaded on the same path. */
  role: 'whole' | 'in' | 'out';
  /** `whole`, for a rect: its corner radius and color there. */
  radius?: number;
  fill?: string;
  fillTo?: string;
  /** `whole`: how far it was turned there (degrees). */
  turn?: number;
}

export interface Animated {
  animIn: AnimIn;
  animStart: number;
  animDuration: number;
  animOut: AnimOut;
  animEnd: number;
  keyframes?: Keyframe[];
  morph?: Morph;
  type?: string;
  effect?: string;
}

export interface AnimationState {
  /** false = not drawn at all. */
  visible: boolean;
  /** Multiplies the element's own opacity. */
  opacity: number;
  /** Offset in canvas px. */
  dx: number;
  dy: number;
  /** Scale around the element's center. */
  scale: number;
  /** Turn around the element's center, in degrees (clockwise). */
  rotate: number;
  /** For `words`: how many words are shown, fractional (2.5 = two words and the third half faded in). Infinity = all. */
  words: number;
  /** For `letters`: how far the wave through the text is, 0..1, coming in and leaving. */
  letters: number;
  lettersOut: number;
  /** For `pixels`: how far apart the element is, 0 (whole) .. 1 (gone). */
  pixels: number;
  /** For a ripple (lib/effects.ts): how far it has run, 0..1. */
  ripple: number;
  /** Carrying on from the scene before: how far (0..1), and the box it is in now. null = in its own place. */
  morph: { e: number; box: Box } | null;
}

/** Seconds an exit animation takes. */
export const OUT_SECONDS = 0.3;
export const outSeconds = (out: AnimOut | undefined): number => (out === 'pixels' ? 0.7 : out === 'letters' ? 0.5 : OUT_SECONDS);

const REST: AnimationState = { visible: true, opacity: 1, dx: 0, dy: 0, scale: 1, rotate: 0, words: Infinity, letters: 1, lettersOut: 0, pixels: 0, ripple: 0, morph: null };
const HIDDEN: AnimationState = { ...REST, visible: false, opacity: 0 };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
/** Fast start, soft landing. */
const easeOut = (p: number) => 1 - (1 - p) ** 3;
/** Soft start, fast finish (for leaving). */
const easeIn = (p: number) => p ** 3;
/** Like easeOut, but goes a little past the end and settles back: the "pop". */
const overshoot = (p: number) => 1 + 2.2 * (p - 1) ** 3 + 1.2 * (p - 1) ** 2;

// ---------- Keyframe tracks (elements and the camera share them) ----------

const EASES: Record<Ease, (p: number) => number> = {
  linear: (p) => p,
  in: (p) => p ** 3,
  out: (p) => 1 - (1 - p) ** 3,
  'in-out': (p) => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2),
};

/** How far along a movement is (0..1) at share `p` of its time. */
export const easeAt = (ease: Ease, p: number): number => EASES[ease](clamp01(p));

/** A keyframe with every value filled in. */
export type Resolved<F extends string> = { t: number; ease: Ease } & Record<F, number>;

/**
 * Keyframes in time order with every field filled in: a missing value is carried over from the
 * keyframe before. The track always starts at second 0, at rest, unless a keyframe says otherwise.
 */
export function resolveTrack<F extends string>(
  keys: readonly ({ t: number; ease?: Ease } & Partial<Record<F, number>>)[],
  rest: Record<F, number>,
): Resolved<F>[] {
  const sorted = [...keys].sort((a, b) => a.t - b.t);
  const fields = Object.keys(rest) as F[];
  const out: Resolved<F>[] = [];
  let current: Record<F, number> = { ...rest };
  if (sorted.length === 0 || sorted[0]!.t > 0) out.push({ t: 0, ease: 'linear' as Ease, ...current });
  for (const key of sorted) {
    const next = { ...current };
    for (const field of fields) {
      const value = key[field];
      if (typeof value === 'number' && Number.isFinite(value)) next[field] = value;
    }
    current = next;
    out.push({ t: Math.max(0, key.t), ease: key.ease ?? 'in-out', ...next });
  }
  return out;
}

/** The values of a resolved track at second `t`. */
export function trackAt<F extends string>(track: Resolved<F>[], t: number): Record<F, number> {
  const first = track[0]!;
  if (t <= first.t) return first;
  for (let i = 1; i < track.length; i++) {
    const to = track[i]!;
    if (t >= to.t) continue;
    const from = track[i - 1]!;
    const e = EASES[to.ease]((t - from.t) / Math.max(1e-6, to.t - from.t));
    const out = {} as Record<F, number>;
    for (const field of Object.keys(from) as (F | 't' | 'ease')[]) {
      if (field === 't' || field === 'ease') continue;
      out[field] = from[field] + (to[field] - from[field]) * e;
    }
    return out;
  }
  return track.at(-1)!;
}

type MotionField = 'dx' | 'dy' | 'scale' | 'rotate' | 'opacity';
const MOTION_REST: Record<MotionField, number> = { dx: 0, dy: 0, scale: 1, rotate: 0, opacity: 1 };

/** Resolved tracks are kept per keyframe list: the same list is asked about on every frame. */
const motionTracks = new WeakMap<object, Resolved<MotionField>[]>();
function motionTrack(keys: Keyframe[]): Resolved<MotionField>[] {
  let track = motionTracks.get(keys);
  if (!track) motionTracks.set(keys, (track = resolveTrack<MotionField>(keys, MOTION_REST)));
  return track;
}

export interface CameraState {
  zoom: number;
  /** The canvas point in the middle of the picture, as shares of the canvas width and height. */
  x: number;
  y: number;
}

export const CAMERA_REST: CameraState = { zoom: 1, x: 0.5, y: 0.5 };

/**
 * Cut a list of keyframes in two at second `at`, for a scene or element that is split there:
 * `before` ends on the values reached at the cut, `after` starts from them at its second 0 (its
 * times count from the cut). Together they move as the whole list did.
 */
function splitTrack<F extends string, K extends { t: number; ease?: Ease } & Partial<Record<F, number>>>(keys: readonly K[], rest: Record<F, number>, at: number): { before: K[]; after: K[] } {
  if (keys.length === 0) return { before: [], after: [] };
  const sorted = [...keys].sort((a, b) => a.t - b.t);
  const round = (n: number) => Math.round(n * 1000) / 1000;
  const reached = trackAt(resolveTrack<F>(sorted, rest), at);
  const here = Object.fromEntries((Object.keys(rest) as F[]).map((field) => [field, round(reached[field])])) as Record<F, number>;
  const later = sorted.filter((key) => key.t > at + 1e-6);
  const earlier = sorted.filter((key) => key.t < at - 1e-6);
  const before = [...earlier];
  // Still on its way to a later keyframe: stop on the values it has at the cut.
  if (later.length > 0) before.push({ t: round(at), ...here, ease: later[0]!.ease } as unknown as K);
  const after = later.map((key) => ({ ...key, t: round(key.t - at) }));
  after.unshift({ t: 0, ...here } as unknown as K);
  return { before, after };
}

export const splitMotion = (keys: readonly Keyframe[], at: number) => splitTrack<MotionField, Keyframe>(keys, MOTION_REST, at);
export const splitCamera = (keys: readonly CameraKey[], at: number) => splitTrack<'zoom' | 'x' | 'y', CameraKey>(keys, CAMERA_REST, at);
export const MAX_ZOOM = 8;

/**
 * A scene's camera keyframes, resolved. Every keyframe is kept inside the canvas (zoom >= 1, and
 * the middle point no closer to an edge than half the picture), so nothing outside the slide is
 * ever shown; gliding between two such keyframes stays inside too.
 */
export function cameraTrack(keys: readonly CameraKey[]): Resolved<'zoom' | 'x' | 'y'>[] {
  return resolveTrack<'zoom' | 'x' | 'y'>(keys, CAMERA_REST).map((key) => {
    const zoom = Math.min(MAX_ZOOM, Math.max(1, key.zoom));
    const edge = 1 / (2 * zoom);
    const inside = (n: number) => Math.min(1 - edge, Math.max(edge, n));
    return { ...key, zoom, x: inside(key.x), y: inside(key.y) };
  });
}

/** True if the scene's camera ever leaves its rest position. */
export function hasCamera(keys: readonly CameraKey[] | undefined): keys is CameraKey[] {
  return Boolean(keys?.length) && cameraTrack(keys!).some((k) => k.zoom !== 1 || k.x !== 0.5 || k.y !== 0.5);
}

/** The camera at second `t` of its scene. */
export const cameraAt = (track: Resolved<'zoom' | 'x' | 'y'>[], t: number): CameraState => trackAt(track, t);

/**
 * Where a canvas point lands in the picture under a camera: the picture shows the canvas scaled
 * by `scale` and then moved by (`dx`, `dy`), in canvas px.
 */
export function cameraMatrix(camera: CameraState, width: number, height: number): { scale: number; dx: number; dy: number } {
  return { scale: camera.zoom, dx: width / 2 - camera.x * width * camera.zoom, dy: height / 2 - camera.y * height * camera.zoom };
}

/** True if the element changes during its scene (so it must be drawn frame by frame). */
export function isAnimated(el: Partial<Animated>): boolean {
  return Boolean(el.morph) || (el.animIn ?? 'none') !== 'none' || (el.animEnd ?? 0) > 0 || (el.keyframes?.length ?? 0) > 0;
}

/**
 * True if the animation is only a time window: the element is simply there between two moments
 * and never moves or fades. Such an element can be drawn once and switched on and off.
 */
export function isTimedStill(el: Partial<Animated>): boolean {
  const animIn = el.animIn ?? 'none';
  if ((el.keyframes?.length ?? 0) > 0 || el.morph || el.effect === 'ripple') return false;
  return isAnimated(el) && (animIn === 'none' || animIn === 'appear') && ((el.animEnd ?? 0) <= 0 || (el.animOut ?? 'none') === 'none');
}

/** The seconds of its scene during which an element is on screen at all: [from, until). */
export function timeWindow(el: Partial<Animated>): { from: number; until: number } {
  return {
    from: (el.animIn ?? 'none') !== 'none' ? (el.animStart ?? 0) : 0,
    until: (el.animEnd ?? 0) > 0 ? el.animEnd! : Infinity,
  };
}

/** Number of words in a text, as the word-by-word reveal counts them. */
export const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/**
 * The element's state `t` seconds into its scene. `travel` is how far, in canvas px, a
 * rise/drop/slide moves (a share of the canvas size, so it looks the same at every size);
 * `words` is the element's word count, for the word-by-word reveal.
 */
export function animationAt(el: Partial<Animated>, t: number, travel: number, words = 0): AnimationState {
  const animIn = el.animIn ?? 'none';
  const start = el.animStart ?? 0;
  const end = el.animEnd ?? 0;
  if (animIn !== 'none' && t < start) return HIDDEN;
  if (end > 0 && t >= end) return HIDDEN;

  const state: AnimationState = { ...REST };
  if (el.effect === 'ripple') state.ripple = clamp01((t - start) / Math.max(0.05, el.animDuration ?? 1));

  if (animIn !== 'none') {
    const p = clamp01((t - start) / Math.max(0.05, el.animDuration ?? 0.5));
    if (p < 1) {
      const e = easeOut(p);
      switch (animIn) {
        case 'appear':
          break; // there at once
        case 'fade':
          state.opacity = p;
          break;
        case 'rise':
          state.dy = travel * (1 - e);
          state.opacity = clamp01(p * 2.5);
          break;
        case 'drop':
          state.dy = -travel * (1 - e);
          state.opacity = clamp01(p * 2.5);
          break;
        case 'slide-left':
          state.dx = travel * 2 * (1 - e);
          state.opacity = clamp01(p * 2.5);
          break;
        case 'slide-right':
          state.dx = -travel * 2 * (1 - e);
          state.opacity = clamp01(p * 2.5);
          break;
        case 'pop':
          state.scale = 0.6 + 0.4 * overshoot(p);
          state.opacity = clamp01(p * 3);
          break;
        case 'words':
          // Each word takes one share of the time to fade in, one after another.
          state.words = p * Math.max(1, words);
          break;
        case 'letters':
          state.letters = p;
          break;
        case 'pixels':
          state.pixels = 1 - p;
          break;
      }
    }
  }

  const animOut = el.animOut ?? 'none';
  if (end > 0 && animOut !== 'none' && t > end - outSeconds(animOut)) {
    const p = clamp01((t - (end - outSeconds(animOut))) / outSeconds(animOut));
    const e = easeIn(p);
    if (animOut === 'letters') state.lettersOut = p;
    else if (animOut === 'pixels') state.pixels = Math.max(state.pixels, p);
    else state.opacity *= 1 - p;
    if (animOut === 'rise') state.dy -= travel * e;
    if (animOut === 'drop') state.dy += travel * e;
    if (animOut === 'pop') state.scale *= 1 - 0.4 * e;
  }

  // The element's own motion, on top of how it comes in and leaves.
  if (el.keyframes?.length) {
    const k = trackAt(motionTrack(el.keyframes), t);
    state.dx += k.dx;
    state.dy += k.dy;
    state.scale *= k.scale;
    state.rotate = k.rotate;
    state.opacity *= clamp01(k.opacity);
  }

  if (el.morph && t < el.morph.seconds) {
    const { from, to, seconds, role } = el.morph;
    const e = easeAt('in-out', t / seconds);
    const mix = (a: number, b: number) => a + (b - a) * e;
    state.morph = { e, box: { x: mix(from.x, to.x), y: mix(from.y, to.y), width: mix(from.width, to.width), height: mix(from.height, to.height) } };
    // Two texts on top of each other cannot be read, so one makes way for the other. Anything else
    // is covered by its new look before the old one goes.
    if (role === 'in') state.opacity *= el.type === 'text' ? clamp01((e - 0.4) / 0.45) : clamp01(e * 2);
    if (role === 'out') state.opacity *= el.type === 'text' ? clamp01(1 - e / 0.45) : clamp01(2 - e * 2);
  } else if (el.morph?.role === 'out') return HIDDEN;
  return state;
}

/** A short text that is the same for two moments exactly when the element looks the same in both. */
export function stateKey(state: AnimationState): string {
  if (!state.visible) return '-';
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return `${r(state.opacity)},${r(state.dx)},${r(state.dy)},${r(state.scale)},${r(state.rotate)},${state.words === Infinity ? 'a' : r(state.words)},${r(state.letters)},${r(state.lettersOut)},${r(state.pixels)},${r(state.ripple)},${state.morph ? state.morph.e.toFixed(5) : ''}`;
}

/** How far a rise/drop/slide travels on a canvas of this size. */
export const travelFor = (canvas: { width: number; height: number }) => Math.min(canvas.width, canvas.height) * 0.05;
