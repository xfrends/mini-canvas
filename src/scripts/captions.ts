/**
 * Subtitles: the words spoken in a clip, shown a few at a time while they are said.
 *
 * No DOM here. A clip's transcript is a list of words with their times in the clip
 * (lib/transcribe.ts). For a scene, the words that fall inside the part of the clip the scene
 * plays are grouped into short phrases, and every phrase becomes ordinary canvas elements (a text
 * and, optionally, a dark plate behind it) that are on screen for just that moment. The preview
 * and the export both draw those elements, on top of everything else in the scene.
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
}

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
    phrases.push({ text: current.map((w) => w.text).join(' '), start: current[0]!.start, end: current.at(-1)!.end });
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

/**
 * The subtitle elements of one scene, bottom to top. `wordsOf` gives the transcript of a clip
 * (by its `video` path), or undefined if it has none. Muted clips get no subtitles.
 */
export function captionElements(
  canvas: Pick<CanvasState, 'width' | 'height' | 'captions'>,
  slide: Slide,
  wordsOf: (video: string) => Word[] | undefined,
): CanvasElement[] {
  const style = canvas.captions;
  if (!style) return [];
  const elements: CanvasElement[] = [];
  const height = style.size;
  const y = Math.round(canvas.height * style.position - height / 2);
  const maxWidth = canvas.width * 0.9;

  for (const clip of slide.elements) {
    if (clip.type !== 'video' || !clip.video || clip.muted) continue;
    const words = wordsOf(clip.video);
    if (!words?.length) continue;
    const from = clip.trimStart ?? 0;
    const until = from + slide.duration;
    // A word belongs to the scene if its middle is heard in it.
    const heard = words.filter((w) => (w.start + w.end) / 2 >= from && (w.start + w.end) / 2 < until);
    phrasesOf(heard, style.maxWords).forEach((phrase, i) => {
      const text = tidy(phrase.text);
      if (!text) return;
      const start = Math.max(0, phrase.start - from);
      const end = Math.min(slide.duration, phrase.end - from);
      if (end - start < 0.05) return;
      const timing = { animIn: 'appear', animStart: round(start), animDuration: 0.5, animOut: 'none', animEnd: round(end) } as const;
      const id = `caption-${clip.id}-${i}`;
      if (style.plate) {
        const width = Math.min(maxWidth, text.length * height * 0.8 * CHAR_WIDTH + height * 0.7);
        elements.push(
          element({ id: `${id}-plate`, type: 'rect', x: (canvas.width - width) / 2, y: y - height * 0.12, width, height: height * 1.24, fill: '#000000', opacity: 0.55, radius: height * 0.22, ...timing }),
        );
      }
      elements.push(
        element({ id, type: 'text', x: (canvas.width - maxWidth) / 2, y, width: maxWidth, height, text, fill: style.color, align: 'center', bold: false, ...timing }),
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
