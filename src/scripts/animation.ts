/**
 * Element animation in the video: where an element is, and how visible, at a moment of its scene.
 *
 * One function decides it for both the browser preview and the exported file, so they move the
 * same way. No DOM here: `animationAt` returns numbers, and render.ts applies them to the SVG.
 *
 * In:  the element is absent before `animStart`, then appears over `animDuration` seconds
 *      (`appear`: at once).
 * Out: with `animEnd` > 0 the element is gone from that second; `animOut` plays just before it.
 */

export type AnimIn = 'none' | 'appear' | 'fade' | 'rise' | 'drop' | 'slide-left' | 'slide-right' | 'pop' | 'words';
export type AnimOut = 'none' | 'fade' | 'rise' | 'drop' | 'pop';

export interface Animated {
  animIn: AnimIn;
  animStart: number;
  animDuration: number;
  animOut: AnimOut;
  animEnd: number;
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
  /** For `words`: how many words are shown, fractional (2.5 = two words and the third half faded in). Infinity = all. */
  words: number;
}

/** Seconds an exit animation takes. */
export const OUT_SECONDS = 0.3;

const REST: AnimationState = { visible: true, opacity: 1, dx: 0, dy: 0, scale: 1, words: Infinity };
const HIDDEN: AnimationState = { ...REST, visible: false, opacity: 0 };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
/** Fast start, soft landing. */
const easeOut = (p: number) => 1 - (1 - p) ** 3;
/** Soft start, fast finish (for leaving). */
const easeIn = (p: number) => p ** 3;
/** Like easeOut, but goes a little past the end and settles back: the "pop". */
const overshoot = (p: number) => 1 + 2.2 * (p - 1) ** 3 + 1.2 * (p - 1) ** 2;

/** True if the element changes during its scene (so it must be drawn frame by frame). */
export function isAnimated(el: Partial<Animated>): boolean {
  return (el.animIn ?? 'none') !== 'none' || (el.animEnd ?? 0) > 0;
}

/**
 * True if the animation is only a time window: the element is simply there between two moments
 * and never moves or fades. Such an element can be drawn once and switched on and off.
 */
export function isTimedStill(el: Partial<Animated>): boolean {
  const animIn = el.animIn ?? 'none';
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
      }
    }
  }

  const animOut = el.animOut ?? 'none';
  if (end > 0 && animOut !== 'none' && t > end - OUT_SECONDS) {
    const p = clamp01((t - (end - OUT_SECONDS)) / OUT_SECONDS);
    const e = easeIn(p);
    state.opacity *= 1 - p;
    if (animOut === 'rise') state.dy -= travel * e;
    if (animOut === 'drop') state.dy += travel * e;
    if (animOut === 'pop') state.scale *= 1 - 0.4 * e;
  }
  return state;
}

/** A short text that is the same for two moments exactly when the element looks the same in both. */
export function stateKey(state: AnimationState): string {
  if (!state.visible) return '-';
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return `${r(state.opacity)},${r(state.dx)},${r(state.dy)},${r(state.scale)},${state.words === Infinity ? 'a' : r(state.words)}`;
}

/** How far a rise/drop/slide travels on a canvas of this size. */
export const travelFor = (canvas: { width: number; height: number }) => Math.min(canvas.width, canvas.height) * 0.05;
