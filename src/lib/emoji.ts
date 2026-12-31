/**
 * Color emoji for the server's pictures (PNG, MP4).
 *
 * resvg draws letters as outlines, and an emoji font has none: Noto Color Emoji, the one Linux
 * systems use, holds a small PNG per emoji (its CBDT table). So the emoji came out as empty boxes.
 * This file takes those PNGs out of the installed font; lib/render-png.ts puts them where the
 * emoji stand in the text. It is the font the browser uses on the same computer, so the video and
 * the preview show the same emoji.
 *
 * Only what that takes is read: which glyph a character has (cmap), which glyphs join into one
 * (GSUB ligatures: families, skin tones, flags), its width (hmtx) and its picture (CBLC, CBDT).
 */
import { readFile } from 'node:fs/promises';

/** One emoji. Sizes are shares of the font size, measured from the baseline. */
export interface EmojiPicture {
  href: string;
  /** How far the text goes on after it. */
  advance: number;
  /** Left edge of the picture from where the emoji starts, and its top above the baseline. */
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface EmojiFont {
  /** The pictures of one emoji as written (more than one if the font has no joined version), or null if it has none. */
  pictures(emoji: string): EmojiPicture[] | null;
}

const segmenter = new Intl.Segmenter();
/** Drawn as a picture by itself, or asked to be one with the emoji variation selector (as in a red heart). */
const EMOJI = /\p{Emoji_Presentation}|\uFE0F/u;
const TEXT_STYLE = '\uFE0E';

export const hasEmoji = (text: string): boolean => EMOJI.test(text);

/** A text cut into runs of ordinary letters and single emoji. */
export function splitEmoji(text: string): { text: string; emoji: boolean }[] {
  const runs: { text: string; emoji: boolean }[] = [];
  for (const { segment } of segmenter.segment(text)) {
    const emoji = EMOJI.test(segment) && !segment.includes(TEXT_STYLE);
    const last = runs.at(-1);
    if (!emoji && last && !last.emoji) last.text += segment;
    else runs.push({ text: segment, emoji });
  }
  return runs;
}

/** Read an emoji font; null if the file is not one with PNG pictures in it. */
export async function readEmojiFont(file: string): Promise<EmojiFont | null> {
  try {
    return parseEmojiFont(await readFile(file));
  } catch {
    return null;
  }
}

function parseEmojiFont(font: Buffer): EmojiFont | null {
  const u8 = (at: number) => font.readUInt8(at);
  const i8 = (at: number) => font.readInt8(at);
  const u16 = (at: number) => font.readUInt16BE(at);
  const u32 = (at: number) => font.readUInt32BE(at);

  const tables = new Map<string, number>();
  for (let i = 0; i < u16(4); i++) tables.set(font.toString('latin1', 12 + i * 16, 16 + i * 16), u32(12 + i * 16 + 8));
  const [cmap, cblc, cbdt, hmtx, hhea, head] = ['cmap', 'CBLC', 'CBDT', 'hmtx', 'hhea', 'head'].map((name) => tables.get(name));
  if (!cmap || !cblc || !cbdt || !hmtx || !hhea || !head) return null;

  // ---------- Characters to glyphs ----------
  let groups = 0;
  for (let i = 0; i < u16(cmap + 2); i++) {
    const at = cmap + u32(cmap + 4 + i * 8 + 4);
    if (u16(at) === 12) groups = at;
  }
  if (!groups) return null;
  const glyphOf = (code: number): number => {
    let [low, high] = [0, u32(groups + 12) - 1];
    while (low <= high) {
      const middle = (low + high) >> 1;
      const at = groups + 16 + middle * 12;
      if (code < u32(at)) high = middle - 1;
      else if (code > u32(at + 4)) low = middle + 1;
      else return u32(at + 8) + code - u32(at);
    }
    return 0;
  };

  // ---------- Glyphs that join into one ----------
  /** Per lookup: first glyph -> the ligatures that start with it, longest preferred by the font's own order. */
  const lookups: Map<number, { rest: number[]; glyph: number }[]>[] = [];
  const gsub = tables.get('GSUB');
  if (gsub) {
    const features = gsub + u16(gsub + 6);
    const list = gsub + u16(gsub + 8);
    const used = new Set<number>();
    for (let i = 0; i < u16(features); i++) {
      const at = features + u16(features + 2 + i * 6 + 4);
      for (let k = 0; k < u16(at + 2); k++) used.add(u16(at + 4 + k * 2));
    }
    for (const index of [...used].sort((a, b) => a - b)) {
      const lookup = list + u16(list + 2 + index * 2);
      const joins = new Map<number, { rest: number[]; glyph: number }[]>();
      for (let s = 0; s < u16(lookup + 4); s++) {
        let sub = lookup + u16(lookup + 6 + s * 2);
        let type = u16(lookup);
        if (type === 7) [type, sub] = [u16(sub + 2), sub + u32(sub + 4)];
        if (type !== 4) continue;
        coverage(sub + u16(sub + 2)).forEach((first, c) => {
          const set = sub + u16(sub + 6 + c * 2);
          const found = joins.get(first) ?? [];
          for (let l = 0; l < u16(set); l++) {
            const at = set + u16(set + 2 + l * 2);
            found.push({ glyph: u16(at), rest: Array.from({ length: u16(at + 2) - 1 }, (_, r) => u16(at + 4 + r * 2)) });
          }
          joins.set(first, found);
        });
      }
      if (joins.size > 0) lookups.push(joins);
    }
  }
  function coverage(at: number): number[] {
    const count = u16(at + 2);
    if (u16(at) === 1) return Array.from({ length: count }, (_, i) => u16(at + 4 + i * 2));
    const out: number[] = [];
    for (let i = 0; i < count; i++) for (let g = u16(at + 4 + i * 6); g <= u16(at + 6 + i * 6); g++) out.push(g);
    return out;
  }
  const join = (glyphs: number[]): number[] => {
    for (const joins of lookups) {
      const out: number[] = [];
      for (let i = 0; i < glyphs.length; ) {
        const hit = joins.get(glyphs[i]!)?.find(({ rest }) => rest.every((g, k) => glyphs[i + 1 + k] === g));
        out.push(hit ? hit.glyph : glyphs[i]!);
        i += hit ? hit.rest.length + 1 : 1;
      }
      glyphs = out;
    }
    return glyphs;
  };

  // ---------- Pictures ----------
  let size = cblc + 8; // the record of the largest pictures
  for (let i = 1; i < u32(cblc + 4); i++) if (u8(cblc + 8 + i * 48 + 45) > u8(size + 45)) size = cblc + 8 + i * 48;
  const perEm = u8(size + 45);
  const ranges = cblc + u32(size);
  const unitsPerEm = u16(head + 18);
  const widths = u16(hhea + 34);
  const advanceOf = (glyph: number) => u16(hmtx + Math.min(glyph, widths - 1) * 4) / unitsPerEm;

  const pictureOf = (glyph: number): EmojiPicture | null => {
    for (let i = 0; i < u32(size + 8); i++) {
      const first = u16(ranges + i * 8);
      if (glyph < first || glyph > u16(ranges + i * 8 + 2)) continue;
      const index = ranges + u32(ranges + i * 8 + 4);
      const [format, image] = [u16(index), u16(index + 2)];
      const n = glyph - first;
      let [at, end, shared] = [0, 0, 0]; // `shared` = metrics all pictures of the range have in common
      if (format === 1) [at, end] = [u32(index + 8 + n * 4), u32(index + 12 + n * 4)];
      else if (format === 3) [at, end] = [u16(index + 8 + n * 2), u16(index + 10 + n * 2)];
      else if (format === 2) [at, end, shared] = [n * u32(index + 8), (n + 1) * u32(index + 8), index + 12];
      else if (format === 4) {
        for (let k = 0; k < u32(index + 8); k++) if (u16(index + 12 + k * 4) === glyph) [at, end] = [u16(index + 14 + k * 4), u16(index + 18 + k * 4)];
      } else if (format === 5) {
        for (let k = 0; k < u32(index + 20); k++) if (u16(index + 24 + k * 2) === glyph) [at, end, shared] = [k * u32(index + 8), (k + 1) * u32(index + 8), index + 12];
      }
      if (end <= at) continue;
      const data = cbdt + u32(index + 4) + at;
      const [metrics, start] = image === 17 ? [data, data + 5] : image === 18 ? [data, data + 8] : image === 19 && shared ? [shared, data] : [0, 0];
      if (!metrics) return null;
      const png = font.subarray(start + 4, start + 4 + u32(start));
      return {
        href: `data:image/png;base64,${png.toString('base64')}`,
        advance: advanceOf(glyph),
        height: u8(metrics) / perEm,
        width: u8(metrics + 1) / perEm,
        left: i8(metrics + 2) / perEm,
        top: i8(metrics + 3) / perEm,
      };
    }
    return null;
  };

  const known = new Map<string, EmojiPicture[] | null>();
  return {
    pictures(emoji) {
      let found = known.get(emoji);
      if (found === undefined) {
        // The variation selector only says "as a picture", which it is here.
        const glyphs = [...emoji].filter((c) => c !== '\uFE0F').map((c) => glyphOf(c.codePointAt(0)!));
        const drawn = glyphs.includes(0) ? [] : join(glyphs).map(pictureOf).filter((p) => p !== null);
        found = drawn.length > 0 ? drawn : null;
        known.set(emoji, found);
      }
      return found;
    },
  };
}
