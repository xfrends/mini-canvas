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
  const state = canvasOf({ elements: [element({ type: 'rect', width: 800, height: 400, radius: 30, fill: '#2F6BFF', animIn: 'rise' }), text('Judul', { animIn: 'words' })] });
  const slide = state.slides[0]!;
  assert.ok((await renderSlidePng(state, slide, 640)).equals(await renderSlideAtPng(state, slide, 3, 640)));
  assert.ok(!(await renderSlidePng(state, slide, 640)).equals(await renderSlideAtPng(state, slide, 0.05, 640)), 'and not at its start');
});
