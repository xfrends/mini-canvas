/**
 * Where in a clip someone is speaking, from the sound itself.
 *
 * Speech-to-text gives every word a time, but only roughly: words drift into the pauses around
 * them. The silences found in the sound (ffmpeg's silencedetect) are exact. So the silences
 * decide where the speech is, the words are pulled back out of them (`alignWords`), and a clip
 * is cut where a silence is long enough (`speechSegments`).
 */
import type { Word } from '../scripts/captions.ts';

/** A stretch of silence in a clip: [start, end] in seconds. */
export type Silence = [number, number];

export interface Segment {
  /** Seconds in the clip. */
  start: number;
  end: number;
  /** What is said in it. */
  text: string;
}

/** A silence at least this long between two words is cut out. */
export const DEFAULT_PAUSE_SECONDS = 0.6;
/** Air kept before the first and after the last sound of a segment. */
const AIR_BEFORE = 0.08;
const AIR_AFTER = 0.15;
/** A word is never squeezed shorter than this. */
const MIN_WORD_SECONDS = 0.08;

const round = (n: number) => Math.round(n * 1000) / 1000;

/** The stretches between silences of at least `pause` seconds: [start, end] of each. */
function regions(silences: Silence[], clipSeconds: number, pause: number): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (const [start, end] of silences) {
    if (end - start < pause) continue;
    if (start - from > 0.02) out.push([from, start]);
    from = end;
  }
  if (clipSeconds - from > 0.02) out.push([from, clipSeconds]);
  return out;
}

/**
 * Words with their times corrected by the silences: a word that the speech-to-text placed in a
 * silence is moved to the nearest speech, and its neighbors make room. Returns new words.
 */
export function alignWords(words: Word[], silences: Silence[], clipSeconds: number): Word[] {
  const speech = regions(silences, clipSeconds, 0.3);
  if (speech.length === 0) return words;
  const groups: Word[][] = speech.map(() => []);
  for (const word of words) {
    const mid = (word.start + word.end) / 2;
    // The region the word is in, or else the nearest one.
    let best = 0;
    let distance = Infinity;
    speech.forEach(([start, end], i) => {
      const d = mid < start ? start - mid : mid > end ? mid - end : 0;
      if (d < distance) [best, distance] = [i, d];
    });
    groups[best]!.push({ ...word });
  }
  groups.forEach((group, g) => {
    const [start, end] = speech[g]!;
    // Words past the end of the speech are pushed back, each making room for the next.
    let limit = end;
    for (let i = group.length - 1; i >= 0 && group[i]!.end > limit; i--) {
      const word = group[i]!;
      word.end = limit;
      word.start = Math.max(start, Math.min(word.start, limit - MIN_WORD_SECONDS));
      limit = word.start;
    }
    // And the same for words before its start.
    limit = start;
    for (let i = 0; i < group.length && group[i]!.start < limit; i++) {
      const word = group[i]!;
      word.start = limit;
      word.end = Math.min(end, Math.max(word.end, limit + MIN_WORD_SECONDS));
      limit = word.end;
    }
  });
  return groups.flat().map((w) => ({ text: w.text, start: round(w.start), end: round(Math.max(w.start, w.end)) }));
}

/**
 * The parts of a clip to keep when the pauses are cut out: every stretch of sound in which at
 * least one word is said (a cough or a click between two silences is dropped). At most `limit`
 * segments are returned (the shortest pauses stay in until that fits).
 */
export function speechSegments(words: Word[], silences: Silence[], clipSeconds: number, pause = DEFAULT_PAUSE_SECONDS, limit = Infinity): Segment[] {
  const said = (start: number, end: number) => words.filter((w) => (w.start + w.end) / 2 >= start && (w.start + w.end) / 2 <= end);
  let kept = regions(silences, clipSeconds, pause).filter(([start, end]) => said(start, end).length > 0);
  // Too many scenes: close the shortest gap between two neighbors, until it fits.
  while (kept.length > Math.max(1, limit)) {
    let at = 1;
    for (let i = 2; i < kept.length; i++) {
      if (kept[i]![0] - kept[i - 1]![1] < kept[at]![0] - kept[at - 1]![1]) at = i;
    }
    kept.splice(at - 1, 2, [kept[at - 1]![0], kept[at]![1]]);
  }
  return kept.map(([start, end], i) => {
    const before = kept[i - 1]?.[1] ?? 0;
    const after = kept[i + 1]?.[0] ?? clipSeconds;
    // The air never reaches further than halfway into the pause, so neighbors don't overlap.
    const from = Math.max(0, start - Math.min(AIR_BEFORE, (start - before) / 2));
    const until = Math.min(clipSeconds, end + Math.min(AIR_AFTER, (after - end) / 2));
    return { start: round(from), end: round(until), text: said(start, end).map((w) => w.text).join(' ') };
  });
}
