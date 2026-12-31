/**
 * Design checks for what the agent builds ("harness"). The agent cannot see the canvas, so
 * these checks turn the usual visual defects into explicit findings with numbers it can act on:
 * text squeezed into a box that is too narrow, text that is too small, overlapping text,
 * weak contrast, off-palette colors, content hugging the edge, crowded slides, and in a video the
 * lack of any light or depth (images are plain by default, videos are not) and the timing it cannot
 * watch (nothing moves, everything arrives at once, text gone before it can be read, an element
 * that never shows).
 *
 * Used by the MCP server: `add_element` / `update_element` refuse text that would be squeezed,
 * and `check_slide` reports everything for a finished slide.
 */
import { fontSizeOf, heightFor } from '../scripts/text-size.ts';
import { turnedBox, unturned } from '../scripts/turn.ts';
import { hasCamera, isAnimated, isTimedStill, outSeconds, wordCount } from '../scripts/animation.ts';
import { carriedOver } from '../scripts/morph.ts';
import type { CanvasElement, CanvasState, Slide } from './canvas.ts';
import { measureTextRows } from './render-png.ts';

/** Text up to this much wider than its box is tolerated (server fonts differ a little from the browser's). */
const FIT_TOLERANCE = 1.12;
/** Recommended slack between the text and its box. */
const FIT_SLACK = 1.04;

export interface Finding {
  level: 'error' | 'warning';
  rule: string;
  /** Elements involved (ids), if any. */
  elements: string[];
  message: string;
}

export interface TextFit {
  /** Font size in px (line height x 0.8). */
  fontSize: number;
  /** Widest line at its natural size, px. */
  naturalWidth: number;
  /** naturalWidth / box width; above 1 the renderer squeezes the glyphs horizontally. */
  ratio: number;
}

const round = (n: number) => Math.round(n);

export async function textFit(el: CanvasElement): Promise<TextFit> {
  const widths = await measureTextRows(el);
  const naturalWidth = Math.max(0, ...widths);
  return { fontSize: fontSizeOf(el), naturalWidth, ratio: naturalWidth / el.width };
}

/**
 * If a text element would be visibly squeezed, explain how to fix it (with numbers); otherwise null.
 * `canvasWidth` lets the advice say whether simply widening the box is possible.
 */
export async function squeezeProblem(el: CanvasElement, canvasWidth: number): Promise<string | null> {
  if (el.type !== 'text' || !el.text.trim()) return null;
  const fit = await textFit(el);
  if (fit.ratio <= FIT_TOLERANCE) return null;

  const needed = Math.ceil(fit.naturalWidth * FIT_SLACK);
  const lines = el.text.split('\n').length;
  const room = Math.floor(canvasWidth * 0.9);
  const shrunk = Math.floor(el.height / (fit.ratio * FIT_SLACK));
  const longest = Math.max(...el.text.split('\n').map((line) => line.length));
  const perLine = Math.max(8, Math.floor(longest / (fit.ratio * FIT_SLACK)));
  const options = [
    needed <= room ? `widen the box to width >= ${needed}` : null,
    `break the text into more lines with "\\n" (about ${perLine} characters per line at this size) and grow height ` +
      `to ${round(el.height / lines)} x the new line count`,
    `or shrink it: height <= ${shrunk} keeps ${lines} line(s) inside width ${round(el.width)}`,
  ].filter(Boolean);
  return (
    `Text does not fit: at font size ${round(fit.fontSize)}px its widest line is ${round(fit.naturalWidth)}px but the box ` +
    `is ${round(el.width)}px wide, so it would be squeezed to ${round(100 / fit.ratio)}% width and look distorted. ` +
    `Fix one of: ${options.join('; ')}.`
  );
}

// ---------- Colors ----------

const NAMED: Record<string, string> = { white: '#ffffff', black: '#000000' };

/** #rgb / #rrggbb (or white/black) -> [r, g, b]; null for anything else (not checked). */
function rgb(color: string): [number, number, number] | null {
  let hex = (NAMED[color.trim().toLowerCase()] ?? color.trim()).toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(hex)) hex = '#' + [...hex.slice(1)].map((c) => c + c).join('');
  if (!/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(hex)) return null;
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

const normalize = (color: string) => {
  const parts = rgb(color);
  return parts ? '#' + parts.map((n) => n.toString(16).padStart(2, '0')).join('') : color.trim().toLowerCase();
};

function luminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio (1..21) of two colors; null if either can't be parsed. */
export function contrast(a: string, b: string): number | null {
  const [x, y] = [rgb(a), rgb(b)];
  if (!x || !y) return null;
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// ---------- Geometry ----------

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const SOLID = new Set(['rect', 'circle', 'triangle', 'polygon']);

const contains = (box: Box, px: number, py: number) =>
  px >= box.x && px <= box.x + box.width && py >= box.y && py <= box.y + box.height;

const covers = (el: CanvasElement, px: number, py: number) => {
  const { x, y } = unturned(el, px, py);
  return contains(el, x, y);
};

/** False if, in the video, one element has left before the other appears (see scripts/animation.ts). */
function onScreenTogether(a: CanvasElement, b: CanvasElement): boolean {
  const from = (el: CanvasElement) => (el.animIn !== 'none' ? el.animStart : 0);
  const until = (el: CanvasElement) => (el.animEnd > 0 ? el.animEnd : Infinity);
  return from(a) < until(b) && from(b) < until(a);
}

function overlapArea(a: Box, b: Box): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Where the glyphs actually are: the box narrowed to the text's real width, per its alignment. */
function inkBox(el: CanvasElement, fit: TextFit): Box {
  const width = Math.min(el.width, fit.naturalWidth);
  const x = el.align === 'center' ? el.x + (el.width - width) / 2 : el.align === 'right' ? el.x + el.width - width : el.x;
  return turnedBox(el, { x, y: el.y, width, height: el.height });
}

/** What is painted behind the center of `el`: the topmost solid shape below it, an image, or the canvas color. */
function backdrop(el: CanvasElement, slide: Slide, canvasColor: string): { colors: string[] } {
  const cx = el.x + el.width / 2;
  const cy = el.y + el.height / 2;
  const below = slide.elements.slice(0, slide.elements.indexOf(el)).reverse();
  for (const other of below) {
    if (!covers(other, cx, cy)) continue;
    if (other.effect) continue; // a finishing layer tints what is behind it, it does not replace it
    if (other.type === 'image' || other.type === 'video') return { colors: [] }; // a photo: cannot be judged from here
    if (SOLID.has(other.type) && (other.opacity ?? 1) >= 0.6) return { colors: other.fillTo ? [other.fill, other.fillTo] : [other.fill] };
  }
  return { colors: [canvasColor] };
}

// ---------- Slide check ----------

const label = (el: CanvasElement) => {
  const text = (el.text || '').replace(/\s+/g, ' ').trim();
  return text ? `"${text.length > 28 ? text.slice(0, 27) + '…' : text}"` : el.type;
};

/** All findings for one slide (index from 0). Errors must be fixed; warnings are worth a second look. */
export async function lintSlide(canvas: CanvasState, index: number): Promise<Finding[]> {
  const slide = canvas.slides[index];
  if (!slide) return [];
  const findings: Finding[] = [];
  const add = (level: Finding['level'], rule: string, elements: CanvasElement[], message: string) =>
    findings.push({ level, rule, elements: elements.map((e) => e.id), message });

  const short = Math.min(canvas.width, canvas.height);
  const minFont = Math.round(short * 0.022); // 15px on a 1200x675 slide, 24px on 1080-wide IG formats
  const margin = Math.round(short * 0.035);
  const canvasColor = canvas.designSystem?.colors.background ?? '#ffffff';
  const texts = slide.elements.filter((el) => el.type === 'text' && el.text.trim());

  if (slide.elements.filter((el) => !isBackground(el, canvas) && !el.effect).length === 0) {
    add('warning', 'empty', [], 'This slide has no content yet.');
    return findings;
  }

  const fits = new Map<CanvasElement, TextFit>();
  for (const el of texts) fits.set(el, await textFit(el));

  for (const el of texts) {
    const fit = fits.get(el)!;

    const squeezed = await squeezeProblem(el, canvas.width);
    if (squeezed) add('error', 'text-squeezed', [el], `${label(el)}: ${squeezed}`);

    if (fit.fontSize < minFont) {
      add(
        'warning',
        'text-too-small',
        [el],
        `${label(el)} is ${round(fit.fontSize)}px; below ${minFont}px is hard to read at this canvas size. ` +
          `Use height >= ${Math.ceil(heightFor(el, minFont))} or cut the text.`,
      );
    }

    const ink = inkBox(el, fit);
    if (ink.x < margin || ink.y < margin || ink.x + ink.width > canvas.width - margin || ink.y + ink.height > canvas.height - margin) {
      add(
        'warning',
        'outside-safe-margin',
        [el],
        `${label(el)} is closer than ${margin}px to the canvas edge. Keep text inside a margin of about ` +
          `${Math.round(short * 0.05)}px (5%).`,
      );
    }

    const behind = backdrop(el, slide, canvasColor);
    // With gradients: the two colors that differ least.
    const [worst] = (el.fillTo ? [el.fill, el.fillTo] : [el.fill])
      .flatMap((ink) => behind.colors.map((color) => ({ ink, color, ratio: contrast(ink, color) })))
      .filter((pair) => pair.ratio !== null)
      .sort((a, b) => a.ratio! - b.ratio!);
    if (worst) {
      const ratio = worst.ratio!;
      const needed = fit.fontSize >= 24 ? 3 : 4.5;
      if (ratio < needed) {
        add(
          ratio < 3 ? 'error' : 'warning',
          'low-contrast',
          [el],
          `${label(el)} in ${worst.ink} on ${worst.color} has contrast ${ratio.toFixed(1)}:1 (needs ${needed}:1). ` +
            'Pick a design-system color that stands out from what is behind it.',
        );
      }
    }
  }

  // Text on top of other text.
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const [a, b] = [texts[i]!, texts[j]!];
      // In a video, one text may replace another in the same place: fine if they never meet.
      if (!onScreenTogether(a, b)) continue;
      const [boxA, boxB] = [inkBox(a, fits.get(a)!), inkBox(b, fits.get(b)!)];
      const shared = overlapArea(boxA, boxB);
      if (shared > 0.12 * Math.min(boxA.width * boxA.height, boxB.width * boxB.height)) {
        add('error', 'text-overlap', [a, b], `${label(a)} and ${label(b)} overlap. Move one of them or reduce its size.`);
      }
    }
  }

  // Colors outside the design system.
  if (canvas.designSystem) {
    const palette = new Set(Object.values(canvas.designSystem.colors).map(normalize));
    const stray = new Map<string, CanvasElement[]>();
    for (const el of slide.elements) {
      const colors = [el.type === 'image' || el.type === 'video' ? '' : el.fill, el.fillTo, el.borderWidth ? el.borderColor : ''];
      for (const color of new Set(colors.flatMap((c) => (c ? [normalize(c)] : [])))) if (!palette.has(color)) stray.set(color, [...(stray.get(color) ?? []), el]);
    }
    for (const [color, elements] of stray) {
      add(
        'warning',
        'off-palette',
        elements,
        `${color} is not in the design system (${[...palette].join(', ')}). Use a palette color unless the user asked for this one.`,
      );
    }
  }

  // Too many type sizes: no clear hierarchy.
  const sizes = [...new Set(texts.map((el) => Math.round(fits.get(el)!.fontSize / 2) * 2))].sort((a, b) => b - a);
  if (sizes.length > 4) {
    add(
      'warning',
      'too-many-sizes',
      [],
      `${sizes.length} different text sizes (${sizes.join(', ')}px). Use 3 or 4 at most: title, subtitle, body, small label.`,
    );
  }

  // Same composition as an earlier slide: a carousel should vary its layouts. Not for a scene that
  // plays a video clip: scenes cut from one clip look alike on purpose.
  const playsClip = slide.elements.some((el) => el.type === 'video' && el.video);
  // A slide that morphs out of the one before is meant to hold the same things.
  const repeats = (playsClip || canvas.slides[index]!.transition === 'morph' ? [] : canvas.slides)
    .slice(0, index)
    .map((other, i) => ({ slide: i + 1, similarity: layoutSimilarity(slide, other, canvas) }))
    .filter((entry) => entry.similarity >= SAME_LAYOUT);
  const previous = repeats.find((entry) => entry.slide === index);
  if (previous) {
    add(
      'error',
      'same-layout',
      [],
      `This slide has the same layout as slide ${previous.slide} (${round(previous.similarity * 100)}% of the content sits in the ` +
        'same boxes). Keep the shared frame (background, brand mark, footer, page marker) but compose the content ' +
        'differently: pick the layout that fits this slide (big number, two columns, list, quote, steps, chart, ...).',
    );
  } else if (repeats.length > 0) {
    add(
      'warning',
      'same-layout',
      [],
      `This layout was already used on slide ${repeats.map((entry) => entry.slide).join(', ')}. Fine for a deliberate ` +
        'series, otherwise vary it.',
    );
  }

  // Too much text for one slide.
  const words = texts.reduce((sum, el) => sum + el.text.trim().split(/\s+/).length, 0);
  if (words > 75) {
    add('warning', 'too-much-text', [], `${words} words on one slide. Aim for under 50: one idea per slide, split the rest.`);
  }

  craftFindings(canvas, index, texts, fits, add);
  return findings;
}

// ---------- Craft: finishing layers and timing ----------

/** Text counts as read at about this many words per second, and needs at least this long on screen. */
const WORDS_PER_SECOND = 3.5;
const MIN_READ_SECONDS = 1;
/** From this many entrances at the same moment the slide "arrives at once". */
const TOGETHER = 3;

const r1 = (n: number) => Math.round(n * 10) / 10;

/** True if the design is (or is sized to be) a video: its timing is then worth checking. A fade or slide between slides alone is a presentation. */
export function isVideoDesign(canvas: CanvasState): boolean {
  if (canvas.preset === 'ig-reels' || canvas.preset === 'youtube') return true;
  if (canvas.music.length > 0 || canvas.voice.length > 0) return true;
  return canvas.slides.some((s) => s.transition === 'morph' || hasCamera(s.camera) || s.elements.some((el) => (el.type === 'video' && el.video) || isAnimated(el)));
}

/** The seconds of its slide during which a text can be read in full: after it has arrived, before it starts to leave. */
function readable(el: CanvasElement, duration: number): { from: number; until: number } {
  // Words that come one by one are read as they come, so half their run already counts.
  const arrives = el.animIn === 'none' ? 0 : el.animStart + (el.animIn === 'appear' ? 0 : el.animIn === 'words' || el.animIn === 'letters' ? el.animDuration / 2 : el.animDuration);
  const leaves = el.animEnd > 0 ? el.animEnd - (el.animOut === 'none' ? 0 : outSeconds(el.animOut)) : duration;
  return { from: arrives, until: Math.min(duration, leaves) };
}

type Add = (level: Finding['level'], rule: string, elements: CanvasElement[], message: string) => void;

function craftFindings(canvas: CanvasState, index: number, texts: CanvasElement[], fits: Map<CanvasElement, TextFit>, add: Add): void {
  const slide = canvas.slides[index]!;
  const content = slide.elements.filter((el) => !isBackground(el, canvas) && !el.effect);
  const playsClip = slide.elements.some((el) => el.type === 'video' && el.video);

  // A full-canvas overlay that a camera would move (and redraw on every frame).
  for (const el of slide.elements) {
    if ((el.effect === 'vignette' || el.effect === 'grain') && !el.pinned) {
      add('warning', 'overlay-not-pinned', [el], `The ${el.effect} must be \`pinned: true\`: otherwise a camera zooms it with the slide and the video renders much slower.`);
    }
  }

  if (!isVideoDesign(canvas)) return;
  const duration = slide.duration;

  // No light and no depth: text and solid shapes on one flat color. Only a video gets effects by default.
  const lit = slide.elements.some((el) => el.effect || el.effects || el.type === 'image' || el.type === 'video');
  if (!lit) {
    add(
      'warning',
      'flat',
      [],
      'If this design is a video: nothing on this slide has light or depth, it is text and solid shapes on one flat color. ' +
        'Give it a backdrop (add_effect "backdrop") and light the one thing that matters (a "glow" behind the headline or key ' +
        'number, or a "shadow" under a card or picture). Skip this for a still image, or when the user or the design system asks for a plain look.',
    );
  }

  // Timing that cannot work.
  for (const el of content) {
    if (el.type === 'video') continue;
    const from = el.animIn === 'none' ? 0 : el.animStart;
    if (from >= duration - 0.05) {
      add('error', 'never-visible', [el], `${label(el)} starts to appear at ${r1(from)} s, but the slide lasts ${r1(duration)} s: it is never seen. Start it earlier or make the slide longer with set_scene.`);
      continue;
    }
    if (el.animEnd > 0 && el.animEnd <= from) {
      add('error', 'never-visible', [el], `${label(el)} leaves at ${r1(el.animEnd)} s, before it appears at ${r1(from)} s: it is never seen.`);
      continue;
    }
    const late = (el.keyframes ?? []).filter((key) => key.t > duration + 0.05);
    if (late.length > 0) {
      add('warning', 'motion-cut-off', [el], `${label(el)} has keyframes after the slide ends (t = ${late.map((key) => r1(key.t)).join(', ')} s on a ${r1(duration)} s slide): that part of the move is never shown.`);
    }
  }
  const lateCamera = slide.camera.filter((key) => key.t > duration + 0.05);
  if (lateCamera.length > 0) {
    add('warning', 'motion-cut-off', [], `The camera has keyframes after the slide ends (t = ${lateCamera.map((key) => r1(key.t)).join(', ')} s on a ${r1(duration)} s slide).`);
  }

  // A morph in which nothing carries on is a plain fade; one name on two things is a coin toss.
  if (index > 0 && slide.transition === 'morph') {
    if (carriedOver(canvas.slides, index) === 0) {
      add('warning', 'morph-nothing', [], `This slide comes in with "morph", but no element has the same \`match\` name as one on slide ${index}, so nothing turns into anything. Give the element that carries on (a card, a headline, a logo) the same \`match\` on both slides, or use "fade".`);
    }
    const names = new Map<string, CanvasElement[]>();
    for (const el of content) if (el.match) names.set(el.match, [...(names.get(el.match) ?? []), el]);
    for (const [name, elements] of names) if (elements.length > 1) add('warning', 'match-twice', elements, `${elements.length} elements on this slide have \`match\` "${name}": a name may be on only one element per slide.`);
  }
  for (const el of content) {
    if (el.type !== 'text' && (['words', 'letters'].includes(el.animIn) || el.animOut === 'letters')) add('warning', 'letters-not-text', [el], `${label(el)} is not text, so "words" and "letters" do nothing on it. Use "fade", "rise" or "pixels".`);
  }

  // Text that is gone, or still arriving, before it can be read.
  for (const el of texts) {
    if (el.animIn === 'none' && el.animEnd <= 0) continue; // there for the whole slide: the slide's length decides
    const window = readable(el, duration);
    const words = wordCount(el.text);
    const needed = Math.max(MIN_READ_SECONDS, words / WORDS_PER_SECOND);
    const have = window.until - window.from;
    if (have > 0 && have < needed - 0.05) {
      add(
        'warning',
        'too-short-to-read',
        [el],
        `${label(el)} (${words} word${words === 1 ? '' : 's'}) can be read for only ${r1(have)} s; it needs about ${r1(needed)} s. ` +
          `Bring it in earlier, shorten its entrance, let it leave later, or lengthen the slide to ${r1(duration + needed - have)} s.`,
      );
    }
  }

  // Everything arriving in the same instant: the eye is not led anywhere.
  const entering = content.filter((el) => el.animIn !== 'none' && !isTimedStill(el));
  const moments = new Map<number, CanvasElement[]>();
  for (const el of entering) {
    const moment = Math.round(el.animStart * 10) / 10;
    moments.set(moment, [...(moments.get(moment) ?? []), el]);
  }
  for (const [moment, elements] of moments) {
    if (elements.length < TOGETHER) continue;
    add(
      'warning',
      'no-stagger',
      elements,
      `${elements.length} elements come in at the same moment (${moment} s). Stagger them in reading order, 0.15–0.4 s apart ` +
        '(headline first, call to action last), so the eye is led from one to the next. Things that belong together (a card and its text) may share a moment.',
    );
  }

  // A scene in which nothing happens.
  const moves = hasCamera(slide.camera) || slide.transition === 'morph' || content.some((el) => isAnimated(el) && !isTimedStill(el));
  if (!playsClip && !moves && content.length > 0 && duration >= 2) {
    add(
      'warning',
      'static-scene',
      [],
      `If this design is a video: nothing moves on this slide for ${r1(duration)} s, so it plays as a frozen picture. Bring the headline in ` +
        '(animIn), stagger what supports it, and give the scene a slow push-in (set_scene camera from zoom 1 to about 1.08 over its whole length, ease "linear").',
    );
  }

  // The hook: what the viewer sees in the first second decides whether they stay.
  if (index === 0 && !playsClip && texts.length > 0) {
    const headline = texts.reduce((big, el) => (fits.get(el)!.fontSize > fits.get(big)!.fontSize ? el : big));
    const arrives = readable(headline, duration).from;
    if (arrives > 0.8) {
      add(
        'warning',
        'late-hook',
        [headline],
        `The opening line ${label(headline)} is only readable from ${r1(arrives)} s. A video is kept or skipped in its first second: have the hook ` +
          'on screen by 0.5 s (animStart 0, animDuration 0.4 or less) and let the rest follow.',
      );
    }
  }

  // One or two kinds of entrance per video; more reads as a template demo.
  const kinds = new Set(canvas.slides.flatMap((s) => s.elements.filter((el) => !el.effect).map((el) => el.animIn)).filter((kind) => !['none', 'appear', 'words', 'letters'].includes(kind)));
  const own = new Set(entering.map((el) => el.animIn));
  if (kinds.size > 2 && [...own].some((kind) => kinds.has(kind))) {
    add('warning', 'too-many-entrances', [], `This video uses ${kinds.size} kinds of entrance (${[...kinds].join(', ')}). Keep to one or two for the whole video ("words" and "letters" do not count).`);
  }
}

const SHAPES = new Set(['rect', 'circle', 'triangle', 'polygon', 'line', 'arrow']);

/** From this share of matching content (by area) two slides count as the same layout. */
const SAME_LAYOUT = 0.7;

/**
 * How much of two slides' content sits in the same place: 0 = nothing, 1 = identical composition.
 * Elements match when they have the same type and nearly the same box (text and colors are
 * ignored, so a cloned slide with new wording still counts as the same layout). Weighted by area,
 * so a shared footer or page marker hardly matters while the title and body blocks do; plain
 * shapes count a quarter, so a panel or band kept as part of the frame does not decide it.
 */
function layoutSimilarity(a: Slide, b: Slide, canvas: CanvasState): number {
  const content = (slide: Slide) => slide.elements.filter((el) => el.type !== 'connector' && !el.effect && !isBackground(el, canvas));
  const [first, second] = [content(a), content(b)];
  const area = (el: CanvasElement) => el.width * el.height * (SHAPES.has(el.type) ? 0.25 : 1);
  const total = Math.max(first.reduce((sum, el) => sum + area(el), 0), second.reduce((sum, el) => sum + area(el), 0));
  if (total === 0) return 0;

  const near = (p: CanvasElement, q: CanvasElement) =>
    p.type === q.type &&
    Math.abs(p.x + p.width / 2 - (q.x + q.width / 2)) <= canvas.width * 0.05 &&
    Math.abs(p.y + p.height / 2 - (q.y + q.height / 2)) <= canvas.height * 0.05 &&
    Math.abs(p.width - q.width) <= Math.max(p.width, q.width) * 0.2 &&
    Math.abs(p.height - q.height) <= Math.max(p.height, q.height) * 0.2;

  const unused = [...second];
  let matched = 0;
  for (const el of first) {
    const hit = unused.findIndex((other) => near(el, other));
    if (hit === -1) continue;
    matched += Math.max(area(el), area(unused[hit]!));
    unused.splice(hit, 1);
  }
  return Math.min(1, matched / total);
}

/** A slide's elements without ids, to tell whether two slides are still identical. */
const fingerprint = (slide: Slide) =>
  JSON.stringify(slide.elements.map(({ id: _id, from: _from, to: _to, ...rest }) => rest));

/**
 * Why the carousel is not ready for another slide, or null if it is. Work goes one slide at a
 * time: a slide that is still empty, still an untouched copy of another, or (for the newest
 * one) still failing its checks has to be finished before the next is added.
 */
export async function unfinishedSlide(canvas: CanvasState): Promise<string | null> {
  for (const [i, slide] of canvas.slides.entries()) {
    if (slide.elements.every((el) => isBackground(el, canvas) || el.effect)) return `slide ${i + 1} is still empty`;
    const twin = canvas.slides.slice(0, i).findIndex((other) => fingerprint(other) === fingerprint(slide));
    if (twin !== -1) return `slide ${i + 1} is still an unchanged copy of slide ${twin + 1}`;
  }
  const last = canvas.slides.length - 1;
  const errors = (await lintSlide(canvas, last)).filter((f) => f.level === 'error');
  if (errors.length > 0) {
    return `slide ${last + 1} still has ${errors.length} problem(s): ${errors.slice(0, 3).map((f) => f.message).join(' | ')}`;
  }
  return null;
}

function isBackground(el: CanvasElement, canvas: CanvasState): boolean {
  return el.type === 'rect' && el.x <= 0 && el.y <= 0 && el.width >= canvas.width && el.height >= canvas.height;
}
