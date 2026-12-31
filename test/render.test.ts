/** What the server draws for PNG and MP4: fonts, emoji and text that comes in piece by piece. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CanvasElement } from '../src/lib/canvas.ts';
import { splitEmoji } from '../src/lib/emoji.ts';
import { createMotionRenderer, measureTextRows, renderSlideAtPng, renderSlidePng } from '../src/lib/render-png.ts';
import { canvasOf, element, missingFonts, text, useTempData } from './helpers.ts';

useTempData();

/** The pixels of elements alone, `t` seconds into their slide. */
async function pixels(elements: CanvasElement[], t = 3): Promise<Buffer> {
  const state = canvasOf({ elements });
  return (await createMotionRenderer(state, state.slides[0]!, elements)).frame(t);
}

/** How many pixels have a color of their own, not a shade of gray. */
function colorful(rgba: Buffer): number {
  let count = 0;
  for (let i = 0; i < rgba.length; i += 4) if (Math.max(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!) - Math.min(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!) > 60) count++;
  return count;
}

/** Left and right edge of what is drawn. */
function span(rgba: Buffer, width = 1920): [number, number] {
  let [left, right] = [width, 0];
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i]! < 40) continue;
    const x = ((i - 3) / 4) % width;
    left = Math.min(left, x);
    right = Math.max(right, x);
  }
  return [left, right];
}

const noEmoji = missingFonts('Noto Color Emoji');

test('emoji are cut out of a text whole', () => {
  const emoji = (content: string) => splitEmoji(content).filter((run) => run.emoji).map((run) => run.text);
  assert.deepEqual(emoji('Hi 👨‍👩‍👧 a 🇮🇩👍🏽 b ❤️ 1️⃣'), ['👨‍👩‍👧', '🇮🇩', '👍🏽', '❤️', '1️⃣']);
  assert.deepEqual(emoji('1 # © plain 日本'), []);
});

test('emoji are drawn in color', { skip: noEmoji }, async () => {
  for (const emoji of ['🚀', '👨‍👩‍👧', '🇮🇩', '👍🏽', '❤️', '1️⃣']) {
    // Black text: any color comes from the emoji. The family of Noto is gray, so there only that something is drawn.
    const drawn = await pixels([text(emoji, { height: 200 })]);
    const [left, right] = span(drawn);
    assert.ok(right - left > 100, `${emoji} is drawn`);
    if (emoji !== '👨‍👩‍👧') assert.ok(colorful(drawn) > 500, `${emoji} has color`);
  }
});

test('a line with emoji keeps its alignment', { skip: noEmoji }, async () => {
  const box = { x: 200, width: 1400, height: 100 };
  const [left] = span(await pixels([text('🎉 Halo 🎉', { ...box, align: 'left' })]));
  const [, right] = span(await pixels([text('🎉 Halo 🎉', { ...box, align: 'right' })]));
  const [from, to] = span(await pixels([text('🎉 Halo 🎉', { ...box, align: 'center' })]));
  assert.ok(Math.abs(left - 200) < 12, `starts at the left edge (${left})`);
  assert.ok(Math.abs(right - 1600) < 12, `ends at the right edge (${right})`);
  assert.ok(Math.abs((from + to) / 2 - 900) < 6, `is centered (${(from + to) / 2})`);
});

test('a line with emoji that is too long is squeezed into its box', { skip: noEmoji }, async () => {
  const [left, right] = span(await pixels([text('Sangat panjang 🎯 sampai harus dimampatkan 🎯', { x: 200, width: 500, height: 100 })]));
  assert.ok(left >= 198 && right <= 702, `${left}..${right}`);
});

test('emoji come in with the words and letters around them', { skip: noEmoji }, async () => {
  for (const animIn of ['words', 'letters'] as const) {
    const el = text('a b c d e f 🚀', { width: 1200, animIn, animDuration: 1 });
    assert.equal(colorful(await pixels([el], 0.2)), 0, `${animIn}: not there yet`);
    assert.ok(colorful(await pixels([el], 2)) > 200, `${animIn}: there at the end`);
  }
});

test('serif and mono are drawn in fonts of their own', { skip: missingFonts('Liberation Serif', 'Liberation Mono') }, async () => {
  const width = async (content: string, fontFamily: 'sans' | 'serif' | 'mono') => (await measureTextRows(text(content, { fontFamily, bold: false })))[0]!;
  assert.ok(Math.abs((await width('|iiiiiiii|', 'mono')) - (await width('|WWWWWWWW|', 'mono'))) < 1, 'all letters of mono are equally wide');
  assert.ok((await width('|WWWWWWWW|', 'serif')) - (await width('|iiiiiiii|', 'serif')) > 100, 'those of serif are not');
  const [sans, serif] = await Promise.all((['sans', 'serif'] as const).map((fontFamily) => pixels([text('Rag', { fontFamily, bold: false })])));
  assert.ok(!sans!.equals(serif!), 'serif does not look like sans');
});

test('text at rest looks the same with and without an entrance', async () => {
  for (const content of ['Halo AVATAR To', 'Dua baris\nteks baru', 'مرحبا بالعالم', 'Kopi 🚀 baru']) {
    const plain = await pixels([text(content, { width: 1200 })]);
    for (const animIn of ['letters', 'fade', 'pixels'] as const) assert.ok(plain.equals(await pixels([text(content, { width: 1200, animIn })])), `${animIn}: ${content}`);
  }
});

test('the still picture is the slide at rest', async () => {
  const state = canvasOf({ elements: [element({ type: 'rect', effects: { corners: { strength: 0.5, color: 'accent', fill: '#FFB020', stroke: 4, gap: 20 } }, width: 800, height: 400, radius: 30, fill: '#2F6BFF', animIn: 'rise' }), text('Judul', { animIn: 'words' })] });
  const slide = state.slides[0]!;
  assert.ok((await renderSlidePng(state, slide, 640)).equals(await renderSlideAtPng(state, slide, 3, 640)));
  assert.ok(!(await renderSlidePng(state, slide, 640)).equals(await renderSlideAtPng(state, slide, 0.05, 640)), 'and not at its start');
});

/** How dark the shadow is at a point of a 1920 x 1080 picture. */
const alphaAt = (rgba: Buffer, x: number, y: number) => rgba[(y * 1920 + x) * 4 + 3]!;
const lit = { shadow: { strength: 0.5, opacity: 0.5, blur: 20 }, glow: { strength: 0.5, color: 'accent', fill: '#FFB020', opacity: 0.4, reach: 600 }, corners: { strength: 0.5, color: 'accent', fill: '#FFB020', stroke: 4, gap: 20 } } as const;

test('a shadow has the shape of its element and goes where it goes', async () => {
  const at = { x: 400, y: 300, width: 400, height: 400, effects: { shadow: lit.shadow } };
  const box = await pixels([element({ ...at, type: 'rect', fill: '#fff' })]);
  assert.ok(alphaAt(box, 600, 712) > 40 && alphaAt(box, 420, 712) > 20, 'under a box');
  const triangle = await pixels([element({ ...at, type: 'triangle', fill: '#fff' })]);
  assert.equal(alphaAt(triangle, 410, 310), 0, 'none beside the tip of a triangle');
  const moved = await pixels([element({ ...at, type: 'rect', fill: '#fff', keyframes: [{ t: 0 }, { t: 1, dx: 500 }] })], 2);
  assert.equal(alphaAt(moved, 600, 720), 0);
  assert.ok(Math.abs(alphaAt(moved, 1100, 720) - alphaAt(box, 600, 720)) <= 3);
});

test('a glow and shadow come in with the words they belong to', async () => {
  const words = text('Satu dua tiga', { x: 300, y: 400, width: 1200, height: 120, animIn: 'words', animDuration: 1, effects: lit });
  const total = (rgba: Buffer) => rgba.reduce((sum, value, i) => (i % 4 === 3 ? sum + value : sum), 0);
  const [start, middle, end] = [total(await pixels([words], 0)), total(await pixels([words], 0.5)), total(await pixels([words], 2))];
  assert.equal(start, 0);
  assert.ok(middle > 0 && middle < end * 0.8, `${middle} of ${end}`);
});

test('text with a shadow is measured as without one', async () => {
  const effects = { shadow: { strength: 0.5, opacity: 0.1, blur: 10 } };
  for (const [content, width] of [['Halo dunia, ini panjang sekali', 500], ['Kopi 🚀 baru', 1200]] as const) {
    const [plain, shaded] = [span(await pixels([text(content, { x: 100, width })])), span(await pixels([text(content, { x: 100, width, effects })]))];
    assert.ok(Math.abs(plain[0] - shaded[0]) <= 1 && Math.abs(plain[1] - shaded[1]) <= 1, `${content}: ${plain} and ${shaded}`);
  }
});
