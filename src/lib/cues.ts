/**
 * What happens when in the video: the moments its sound can follow (lib/music/).
 *
 * Read from the canvas, in seconds of the whole video: the changes of scene, what comes in and
 * how, words that appear one by one, a cursor that clicks, and the camera moving in on something.
 * No sound is made here.
 */
import { cameraTrack, hasCamera, outSeconds, resolveTrack, wordCount, type Ease, type Morph } from '../scripts/animation.ts';
import { MORPH_SECONDS, shownSlide } from '../scripts/morph.ts';
import { TRANSITION_SECONDS, type CanvasState } from './canvas.ts';

export type CueKind = 'scene' | 'punch' | 'click' | 'pop' | 'move' | 'type';

export interface Cue {
  /** Second of the video. For a change of scene with a transition: the middle of the transition. */
  t: number;
  kind: CueKind;
  /** How much it matters, 0..1. */
  strength: number;
}

/** Two cues of one kind closer than this are one moment (a card and the text in it). */
const SAME_MOMENT = 0.09;
/** What wins when different things happen at one moment. */
const RANK: Record<CueKind, number> = { scene: 5, punch: 4, click: 3, pop: 2, move: 1, type: 0 };

type Slide = CanvasState['slides'][number];

/** When the letters of a text come in, in seconds from its start: a few moments for a long text, as they run into each other. */
function letterTimes(el: Slide['elements'][number]): number[] {
  const letters = Math.max(1, (el.text ?? '').replace(/\s/g, '').length);
  const run = el.animDuration * (letters / (letters + Math.max(5, letters * 0.6)));
  const count = Math.max(1, Math.min(letters, 14, Math.floor(run / 0.065)));
  return Array.from({ length: count }, (_, i) => (i / count) * run);
}

/** The moments of one slide, in seconds from its start. */
function slideCues(slide: Slide, canvas: { width: number; height: number }): Cue[] {
  const cues: Cue[] = [];
  const area = canvas.width * canvas.height;
  for (const el of slide.elements) {
    if (el.effect) continue;
    const share = Math.min(1, (el.width * el.height) / area);
    const until = el.animEnd > 0 ? el.animEnd : slide.duration;
    if (el.animIn === 'words') {
      const words = wordCount(el.text ?? '');
      for (let i = 0; i < words; i++) cues.push({ t: el.animStart + (i / words) * el.animDuration, kind: 'type', strength: i === 0 ? 0.7 : 0.45 });
    } else if (el.animIn === 'letters') {
      letterTimes(el).forEach((t, i) => cues.push({ t: el.animStart + t, kind: 'type', strength: i === 0 ? 0.6 : 0.3 }));
    } else if (el.animIn === 'pop') {
      cues.push({ t: el.animStart, kind: 'pop', strength: 0.5 + 0.5 * Math.sqrt(share) });
    } else if (['rise', 'drop', 'slide-left', 'slide-right', 'pixels'].includes(el.animIn)) {
      cues.push({ t: el.animStart, kind: 'move', strength: 0.3 + 0.7 * Math.sqrt(share) });
    }
    if (el.animOut === 'pixels' && el.animEnd > 0 && el.animEnd <= slide.duration) cues.push({ t: el.animEnd - outSeconds('pixels'), kind: 'move', strength: 0.4 + 0.6 * Math.sqrt(share) });
    // A press: it shrinks quickly and comes back (how a cursor clicks a button).
    const keys = resolveTrack<'scale'>(el.keyframes ?? [], { scale: 1 });
    for (let i = 1; i < keys.length - 1; i++) {
      const [before, at, after] = [keys[i - 1]!, keys[i]!, keys[i + 1]!];
      if (at.scale < before.scale * 0.95 && after.scale > at.scale * 1.05 && at.t - before.t <= 0.3 && after.t - at.t <= 0.3 && at.t < until) {
        cues.push({ t: at.t, kind: 'click', strength: 0.9 });
      }
    }
  }
  if (hasCamera(slide.camera)) {
    const track = cameraTrack(slide.camera as { t: number; ease?: Ease }[]);
    for (let i = 1; i < track.length; i++) {
      const [from, to] = [track[i - 1]!, track[i]!];
      // A fast move closer; a slow push-in is not a moment.
      if (to.t - from.t <= 1 && to.zoom >= from.zoom * 1.25) cues.push({ t: from.t + (to.t - from.t) / 2, kind: 'punch', strength: Math.min(1, 0.5 + (to.zoom / from.zoom - 1) / 2) });
    }
  }
  return cues.filter((cue) => cue.t >= 0 && cue.t < slide.duration - 0.02);
}

/** A slide without what a morph has left in it of the one before. */
const ownOf = (slide: Slide): Slide => ({ ...slide, elements: slide.elements.filter((el) => !el.id.endsWith('-was')) });

/** Every moment of the video, in time order; things that happen together are one cue. */
export function cuesOf(state: Pick<CanvasState, 'slides' | 'width' | 'height'>): Cue[] {
  const all: Cue[] = [];
  let start = 0;
  state.slides.forEach((slide, i) => {
    if (i > 0) all.push({ t: start + (slide.transition === 'none' ? 0 : TRANSITION_SECONDS / 2), kind: 'scene', strength: slide.transition === 'morph' ? 0.6 : 1 });
    for (const cue of slideCues(ownOf(shownSlide(state.slides, i, state)), state)) all.push({ ...cue, t: start + cue.t });
    start += slide.duration;
  });
  all.sort((a, b) => a.t - b.t || RANK[b.kind] - RANK[a.kind]);
  const out: Cue[] = [];
  for (const cue of all) {
    const last = out.at(-1);
    if (!last || cue.t - last.t >= SAME_MOMENT) out.push({ ...cue });
    else if (RANK[cue.kind] > RANK[last.kind]) out[out.length - 1] = { ...cue };
    else if (cue.kind === last.kind) last.strength = Math.max(last.strength, cue.strength);
  }
  return out;
}

// ---------- Movements: the same moments with their shape, for music made of them (music/motion.ts) ----------

export type GestureKind = 'scene' | 'enter' | 'exit' | 'word' | 'swap' | 'glide' | 'zoom' | 'click' | 'ripple';

export interface Gesture {
  /** Second of the video it starts at, and how many seconds it takes. */
  t: number;
  length: number;
  kind: GestureKind;
  /** Which scene it is in (0 = the first). */
  scene: number;
  /** Where on the picture it starts and ends: -1 (left) .. 1 (right). */
  from: number;
  to: number;
  /** Which way it goes: 1 = up or closer, -1 = down or away, 0 = neither. For `glide` and `zoom` how far, too. */
  lift: number;
  /** Share of the picture it covers, 0..1. */
  size: number;
  /** enter, exit: the animation. word: `letters` for a letter. scene: its transition. */
  how: string;
  ease: Ease;
}

const LIFTS: Record<string, number> = { rise: 1, drop: -1, pop: 1 };

function slideGestures(slide: Slide, scene: number, canvas: { width: number; height: number }): Gesture[] {
  const out: Gesture[] = [];
  const side = (x: number) => Math.max(-1, Math.min(1, (x / canvas.width) * 2 - 1));
  for (const el of slide.elements) {
    if (el.effect === 'ripple') out.push({ t: el.animStart, length: el.animDuration, kind: 'ripple', scene, from: side(el.x + el.width / 2), to: side(el.x + el.width / 2), lift: 0, size: 0.2, how: '', ease: 'out' });
    if (el.effect) continue;
    const size = Math.min(1, (el.width * el.height) / (canvas.width * canvas.height));
    const at = side(el.x + el.width / 2);
    const base = { scene, from: at, to: at, lift: 0, size, how: '', ease: 'out' as Ease };
    const until = el.animEnd > 0 ? Math.min(el.animEnd, slide.duration) : slide.duration;
    if (el.animIn === 'words') {
      const words = Math.max(1, wordCount(el.text ?? ''));
      const each = el.animDuration / words;
      const [left, right] = [side(el.x), side(el.x + el.width)];
      for (let i = 0; i < words; i++) out.push({ ...base, t: el.animStart + i * each, length: each, kind: 'word', from: left + ((right - left) * (i + 0.5)) / words, lift: 1 });
    } else if (el.animIn === 'letters') {
      const times = letterTimes(el);
      const [left, right] = [side(el.x), side(el.x + el.width)];
      times.forEach((t, i) => out.push({ ...base, t: el.animStart + t, length: 0.06, kind: 'word', from: left + ((right - left) * (i + 0.5)) / times.length, lift: 1, how: 'letters' }));
    } else if (el.animIn !== 'none' && !(el.animIn === 'appear' && el.animStart === 0)) {
      const slide = el.animIn === 'slide-left' ? 0.5 : el.animIn === 'slide-right' ? -0.5 : 0;
      out.push({ ...base, t: el.animStart, length: el.animIn === 'appear' ? 0 : el.animDuration, kind: el.animIn === 'appear' ? 'swap' : 'enter', from: Math.max(-1, Math.min(1, at + slide)), lift: LIFTS[el.animIn] ?? 0, how: el.animIn });
    }
    if (el.animEnd > 0 && (el.animEnd < slide.duration - 0.05 || (el.animOut === 'pixels' && el.animEnd <= slide.duration)) && el.animOut !== 'none') out.push({ ...base, t: el.animEnd - outSeconds(el.animOut), length: outSeconds(el.animOut), kind: 'exit', lift: el.animOut === 'rise' ? 1 : -1, how: el.animOut, ease: 'in' });

    // It travels here from the scene before.
    const morph = (el as { morph?: Morph }).morph;
    if (morph) {
      const { from: a, to: b, seconds } = morph;
      const [x, y] = [b.x + b.width / 2 - a.x - a.width / 2, a.y + a.height / 2 - b.y - b.height / 2];
      const grow = Math.log2(Math.max(1, b.width * b.height) / Math.max(1, a.width * a.height)) / 2;
      const far = Math.hypot(x / canvas.width, y / canvas.height) + Math.abs(grow) * 0.3;
      const way = y / canvas.height + grow * 0.3;
      if (far > 0.03) out.push({ ...base, t: 0, length: seconds, kind: 'glide', from: side(a.x + a.width / 2), lift: Math.sign(way || x || 1) * Math.min(1, Math.max(0.15, far)), how: 'morph', ease: 'in-out' });
    }

    const keys = resolveTrack<'dx' | 'dy' | 'scale' | 'rotate'>(el.keyframes ?? [], { dx: 0, dy: 0, scale: 1, rotate: 0 });
    for (let i = 1; i < keys.length; i++) {
      const [a, b, c] = [keys[i - 1]!, keys[i]!, keys[i + 1]];
      const length = b.t - a.t;
      if (length <= 0 || a.t >= until) continue;
      if (c && b.scale < a.scale * 0.95 && c.scale > b.scale * 1.05 && length <= 0.3 && c.t - b.t <= 0.3) {
        out.push({ ...base, t: b.t, length: c.t - b.t, kind: 'click', from: side(el.x + el.width / 2 + b.dx), to: side(el.x + el.width / 2 + b.dx) });
        i++; // coming back up is part of the click
        continue;
      }
      // How far it goes, as a share of the picture: over it, in size, and in turns.
      const [dx, dy] = [(b.dx - a.dx) / canvas.width, (a.dy - b.dy) / canvas.height];
      const grow = Math.log2(Math.max(0.05, b.scale) / Math.max(0.05, a.scale));
      const far = Math.hypot(dx, dy) + Math.abs(grow) * 0.4 + Math.abs(b.rotate - a.rotate) / 720;
      if (far / length < 0.06) continue; // a slow drift is not heard
      const way = dy + grow * 0.4;
      out.push({ ...base, t: a.t, length, kind: 'glide', from: side(el.x + el.width / 2 + a.dx), to: side(el.x + el.width / 2 + b.dx), lift: Math.abs(way) > 0.02 ? Math.sign(way) * Math.min(1, far) : (dx >= 0 ? 0.4 : -0.4) * Math.min(1, far), ease: b.ease });
    }
  }
  if (hasCamera(slide.camera)) {
    const track = cameraTrack(slide.camera as { t: number; ease?: Ease }[]);
    for (let i = 1; i < track.length; i++) {
      const [a, b] = [track[i - 1]!, track[i]!];
      const length = b.t - a.t;
      const closer = Math.log2(b.zoom / a.zoom);
      const across = Math.hypot(b.x - a.x, b.y - a.y);
      if (length <= 0 || Math.abs(closer) + across < 0.03) continue;
      out.push({ t: a.t, length, kind: 'zoom', scene, from: a.x * 2 - 1, to: b.x * 2 - 1, lift: Math.abs(closer) > 0.02 ? closer : across * 0.3, size: 1, how: '', ease: b.ease });
    }
  }
  return out.filter((g) => g.t >= -0.001 && g.t < slide.duration - 0.02).map((g) => ({ ...g, length: Math.min(g.length, slide.duration - g.t) }));
}

/** Every movement of the video in time order. Things that move together are one: the largest of them. */
export function gesturesOf(state: Pick<CanvasState, 'slides' | 'width' | 'height'>): Gesture[] {
  const all: Gesture[] = [];
  let start = 0;
  state.slides.forEach((slide, scene) => {
    if (scene > 0) all.push({ t: start, length: slide.transition === 'none' ? 0 : slide.transition === 'morph' ? MORPH_SECONDS : TRANSITION_SECONDS, kind: 'scene', scene, from: slide.transition === 'slide' ? 1 : -0.4, to: slide.transition === 'slide' ? -1 : 0.4, lift: 0, size: 1, how: slide.transition, ease: 'in-out' });
    for (const g of slideGestures(ownOf(shownSlide(state.slides, scene, state)), scene, state)) all.push({ ...g, t: start + g.t });
    start += slide.duration;
  });
  all.sort((a, b) => a.t - b.t);
  const out: Gesture[] = [];
  for (const g of all) {
    const twin = out.findLastIndex((o) => g.t - o.t < 0.06 && o.kind === g.kind && (g.kind !== 'glide' || Math.sign(o.lift) === Math.sign(g.lift)));
    if (twin < 0) out.push(g);
    else if (g.size > out[twin]!.size) out[twin] = { ...g, t: out[twin]!.t };
  }
  // Something that leaves as another thing takes its place is one change, heard in what comes.
  return out.filter((g) => g.kind !== 'exit' || !out.some((o) => g.how !== 'pixels' && g.how !== 'letters' && (o.kind === 'enter' || o.kind === 'swap' || o.kind === 'scene') && Math.abs(o.t - (g.t + g.length)) < 0.12));
}
