/**
 * Subtitles: the words spoken in a clip or in the voice-over, shown a few at a time while they
 * are said.
 *
 * No DOM here. A transcript is a list of words with their times in the clip or sound file
 * (lib/transcribe.ts). For a scene, the words that are heard during it are grouped into short
 * phrases, and every phrase becomes ordinary canvas elements (text and, optionally, a dark plate
 * behind it) that are on screen for just that moment. With a highlight, every word is its own
 * text, and the word being said is marked while it is said. The preview and the export both draw
 * those elements, on top of everything else in the scene (the camera does not move them).
 */
import type { CanvasElement, CanvasState, Slide } from './render.ts';

export interface Word {
  text: string;
  /** Seconds from the start of the clip. */
  start: number;
  end: number;
}

export interface Phrase {
  text: string;
  start: number;
  end: number;
  words: Word[];
}

/** Width in px of `text` in typeface `family` (default sans) at a font size of `size` px. */
export type Measure = (text: string, size: number, bold: boolean, family?: CanvasElement['fontFamily']) => number;

/** A pause this long between two words always starts a new phrase. */
const PAUSE_SECONDS = 0.45;
/** A phrase stays on screen this long after its last word, unless the next one starts sooner. */
const LINGER_SECONDS = 0.25;
const MAX_PHRASE_CHARS = 30;

const endsSentence = (text: string) => /[.!?…]["')\]]?$/.test(text);
const endsClause = (text: string) => /[,;:]["')\]]?$/.test(text);

/** Group words into phrases of at most `maxWords` words, broken at pauses and punctuation. */
export function phrasesOf(words: Word[], maxWords: number): Phrase[] {
  const phrases: Phrase[] = [];
  let current: Word[] = [];
  const close = () => {
    if (current.length === 0) return;
    phrases.push({ text: current.map((w) => w.text).join(' '), start: current[0]!.start, end: current.at(-1)!.end, words: current });
    current = [];
  };
  for (const word of words) {
    const last = current.at(-1);
    if (last) {
      const length = current.reduce((sum, w) => sum + w.text.length + 1, 0) + word.text.length;
      const full = current.length >= maxWords || length > MAX_PHRASE_CHARS;
      // A comma breaks only a phrase that is already half full, so short asides stay together.
      const clause = endsClause(last.text) && current.length * 2 >= maxWords;
      if (full || clause || endsSentence(last.text) || word.start - last.end > PAUSE_SECONDS) close();
    }
    current.push(word);
  }
  close();
  // Hold each phrase until the next one starts, when that is soon; otherwise let it linger a moment.
  phrases.forEach((phrase, i) => {
    const next = phrases[i + 1];
    phrase.end = next && next.start - phrase.end < PAUSE_SECONDS ? next.start : phrase.end + LINGER_SECONDS;
  });
  return phrases;
}

/** Subtitles are drawn without a full stop or comma at the end, like on screen captions usually are. */
const tidy = (text: string) => text.replace(/[.,;:]+$/, '');

/** Width of a text in the sans typeface, roughly, as a share of its font size per character. */
const CHAR_WIDTH = 0.56;
const estimate: Measure = (text, size, bold) => text.length * size * (bold ? CHAR_WIDTH * 1.08 : CHAR_WIDTH);

type CaptionCanvas = Pick<CanvasState, 'width' | 'height' | 'captions' | 'voice'>;

/**
 * The phrases shown during one scene, with times in seconds of that scene (not yet cut off at its
 * ends). `sceneStart` is the second of the video at which the scene starts; `wordsOf` gives the
 * transcript of a clip or of the voice-over (by its path), or undefined if it has none. Muted
 * clips get no subtitles.
 */
export function scenePhrases(
  canvas: CaptionCanvas,
  slide: Slide,
  sceneStart: number,
  wordsOf: (src: string) => Word[] | undefined,
): { id: string; phrase: Phrase }[] {
  const style = canvas.captions;
  if (!style) return [];
  const out: { id: string; phrase: Phrase }[] = [];
  const shifted = (phrase: Phrase, by: number): Phrase => ({
    text: phrase.text,
    start: phrase.start - by,
    end: phrase.end - by,
    words: phrase.words.map((w) => ({ text: w.text, start: w.start - by, end: w.end - by })),
  });

  for (const clip of slide.elements) {
    if (clip.type !== 'video' || !clip.video || clip.muted) continue;
    const words = wordsOf(clip.video);
    if (!words?.length) continue;
    const from = clip.trimStart ?? 0;
    const until = from + slide.duration;
    // A word belongs to the scene if its middle is heard in it.
    const heard = words.filter((w) => (w.start + w.end) / 2 >= from && (w.start + w.end) / 2 < until);
    phrasesOf(heard, style.maxWords).forEach((phrase, i) => out.push({ id: `caption-${clip.id}-${i}`, phrase: shifted(phrase, from) }));
  }

  // The voice-over runs over the scenes: each of its clips gives the words of its own part of the
  // file (by their middle), at the clip's second of the video. A phrase that is still being said
  // when the scene changes is shown in both.
  for (const voice of canvas.voice) {
    const said = wordsOf(voice.src);
    if (!said?.length) continue;
    const until = voice.length > 0 ? voice.offset + voice.length : Infinity;
    const heard = said.filter((w) => (w.start + w.end) / 2 >= voice.offset && (w.start + w.end) / 2 < until);
    const by = sceneStart - voice.start + voice.offset;
    phrasesOf(heard, style.maxWords).forEach((phrase, i) => {
      if (phrase.end - by <= 0 || phrase.start - by >= slide.duration) return;
      out.push({ id: `caption-voice-${voice.id}-${i}`, phrase: shifted(phrase, by) });
    });
  }
  return out;
}

/** Black or white, whichever reads better on `hex`. */
function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? '#000000' : '#ffffff';
}

/**
 * The subtitle elements of one scene, bottom to top (see scenePhrases for the parameters).
 * `measure` gives text widths, so that every word can be placed on its own; without it they are
 * estimated.
 */
export function captionElements(
  canvas: CaptionCanvas,
  slide: Slide,
  sceneStart: number,
  wordsOf: (src: string) => Word[] | undefined,
  measure: Measure = estimate,
): CanvasElement[] {
  const style = canvas.captions;
  if (!style) return [];
  const elements: CanvasElement[] = [];
  const maxWidth = canvas.width * 0.9;
  const highlight = style.highlight ?? 'none';
  const marker = style.highlightColor ?? '#ffd60a';
  const bold = style.bold ?? highlight !== 'none';
  const family = style.font ?? 'sans';
  const upper = style.uppercase ?? false;
  const measured = (text: string, size: number) => measure(text, size, bold, family);
  const looks = { bold, fontFamily: family } as const;
  const inScene = (t: number) => Math.min(slide.duration, Math.max(0, t));
  const window = (start: number, end: number) =>
    ({ animIn: 'appear', animStart: round(inScene(start)), animDuration: 0.5, animOut: 'none', animEnd: round(inScene(end)) }) as const;

  for (const { id, phrase } of scenePhrases(canvas, slide, sceneStart, wordsOf)) {
    const words = phrase.words
      .map((w, i) => ({ ...w, text: i === phrase.words.length - 1 ? tidy(w.text) : w.text }))
      .map((w) => (upper ? { ...w, text: w.text.toLocaleUpperCase() } : w))
      .filter((w) => w.text);
    if (words.length === 0 || inScene(phrase.end) - inScene(phrase.start) < 0.05) continue;
    const shown = window(phrase.start, phrase.end);

    // The words side by side, centered; a phrase too wide for the picture is set smaller.
    const gapShare = 0.3;
    const natural = (size: number) => words.reduce((sum, w) => sum + measured(w.text, size), 0) + (words.length - 1) * size * gapShare;
    const fit = Math.min(1, maxWidth / Math.max(1, natural(style.size * 0.8)));
    const height = style.size * fit;
    const font = height * 0.8;
    const total = natural(font);
    const y = Math.round(canvas.height * style.position - height / 2);
    // Centered on its point, but never out of the picture.
    const half = total / 2 + height * 0.35 + canvas.width * 0.02;
    const center = half * 2 >= canvas.width ? canvas.width / 2 : Math.min(canvas.width - half, Math.max(half, canvas.width * (style.x ?? 0.5)));
    const left = center - total / 2;

    if (style.plate) {
      const pad = height * 0.35;
      elements.push(
        element({ id: `${id}-plate`, type: 'rect', x: left - pad, y: y - height * 0.12, width: total + pad * 2, height: height * 1.24, fill: style.plateColor ?? '#000000', opacity: style.plateOpacity ?? 0.55, radius: height * 0.22, ...shown }),
      );
    }
    if (highlight === 'none') {
      const text = words.map((w) => w.text).join(' ');
      elements.push(element({ id, type: 'text', x: center - maxWidth / 2, y, width: maxWidth, height, text, fill: style.color, align: 'center', ...looks, ...shown }));
      continue;
    }

    // One text per word, so the word being said can be marked. Each box is a little wider than
    // its word: the two renderers do not measure text exactly alike.
    const slack = font * 0.06;
    let x = left;
    const boxes = words.map((w) => {
      const width = measured(w.text, font);
      const box = { x: x - slack, width: width + slack * 2 };
      x += width + font * gapShare;
      return box;
    });
    words.forEach((w, i) => {
      elements.push(element({ id: `${id}-w${i}`, type: 'text', ...boxes[i]!, y, height, text: w.text, fill: style.color, align: 'center', ...looks, ...shown }));
    });
    words.forEach((w, i) => {
      // A word stays marked until the next one starts, so one word is marked at any moment.
      const from = i === 0 ? phrase.start : w.start;
      const until = i === words.length - 1 ? phrase.end : words[i + 1]!.start;
      if (inScene(until) - inScene(from) < 0.02) return;
      const said = window(from, until);
      if (highlight === 'box') {
        const pad = font * 0.13;
        elements.push(
          element({ id: `${id}-m${i}`, type: 'rect', x: boxes[i]!.x - pad + slack, y: y - height * 0.08, width: boxes[i]!.width + (pad - slack) * 2, height: height * 1.16, fill: marker, radius: height * 0.2, ...said }),
        );
      }
      elements.push(
        element({ id: `${id}-s${i}`, type: 'text', ...boxes[i]!, y, height, text: w.text, fill: highlight === 'box' ? inkOn(marker) : marker, align: 'center', ...looks, ...said }),
      );
    });
  }
  return elements;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** A canvas element with every field the renderer reads, from the few a subtitle needs. */
function element(fields: Partial<CanvasElement> & Pick<CanvasElement, 'id' | 'type' | 'x' | 'y' | 'width' | 'height'>): CanvasElement {
  return {
    fill: '#ffffff',
    text: '',
    src: '',
    video: '',
    trimStart: 0,
    muted: false,
    strokeWidth: 6,
    direction: 'right',
    cells: [],
    chartType: 'bar',
    data: [],
    shape: 'diamond',
    dashed: false,
    bothEnds: false,
    kind: 'process',
    from: '',
    to: '',
    arrow: true,
    diagramType: 'flowchart',
    nodes: [],
    edges: [],
    animIn: 'none',
    animStart: 0,
    animDuration: 0.5,
    animOut: 'none',
    animEnd: 0,
    opacity: 1,
    radius: 0,
    fontFamily: 'sans',
    bold: true,
    italic: false,
    underline: false,
    strike: false,
    uppercase: false,
    align: 'left',
    ...fields,
  } as CanvasElement;
}
