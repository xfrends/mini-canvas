/** Gradients, borders and the space between letters and lines. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CanvasElement } from '../src/lib/canvas.ts';
import { renderPptx } from '../src/lib/export-pptx.ts';
import { lintSlide } from '../src/lib/lint.ts';
import { createMotionRenderer, measureTextRows } from '../src/lib/render-png.ts';
import { shownSlide } from '../src/scripts/morph.ts';
import { fontSizeOf, heightFor } from '../src/scripts/text-size.ts';
import { canvasOf, element, text, useTempData } from './helpers.ts';

useTempData();

const box = { type: 'rect', x: 400, y: 300, width: 600, height: 400, fill: '#FF0000', fillTo: '#0000FF' } as const;
const at = (rgba: Buffer, x: number, y: number) => [...rgba.subarray((y * 1920 + x) * 4, (y * 1920 + x) * 4 + 4)];
async function drawn(elements: CanvasElement[], t = 3) {
  const state = canvasOf({ elements });
  return (await createMotionRenderer(state, state.slides[0]!, elements)).frame(t);
}

test('a gradient runs from one color to the other in its direction', async () => {
  const down = await drawn([element(box)]);
  assert.ok(at(down, 700, 305)[0]! > 240 && at(down, 700, 695)[2]! > 240);
  assert.deepEqual(at(down, 420, 500), at(down, 980, 500));
  const right = await drawn([element({ ...box, fillAngle: 0 })]);
  assert.ok(at(right, 405, 500)[0]! > 240 && at(right, 995, 500)[2]! > 240);
});

test('a border is centered on the edge, and a text has it around its letters', async () => {
  const framed = await drawn([element({ ...box, fillTo: '', borderWidth: 20, borderColor: '#00FF00' })]);
  assert.deepEqual([at(framed, 393, 500), at(framed, 407, 500), at(framed, 415, 500)], [[0, 255, 0, 255], [0, 255, 0, 255], [255, 0, 0, 255]]);
  const green = (rgba: Buffer) => rgba.reduce((n, v, i) => n + (i % 4 === 1 && v > 200 && rgba[i - 1]! < 60 ? 1 : 0), 0);
  const word = { x: 300, y: 300, width: 1200, height: 200, fill: '#FF0000', borderWidth: 6, borderColor: '#00FF00' };
  assert.ok(green(await drawn([text('Judul', word)])) > 2000);
  assert.equal(green(await drawn([text('Judul', { ...word, animIn: 'words' })], 0)), 0, 'and comes in with them');
});

test('a gradient goes along in a morph', async () => {
  const state = canvasOf(
    { elements: [element({ ...box, id: 'a', match: 'm', fillTo: '' })] },
    { transition: 'morph', elements: [element({ ...box, id: 'b', match: 'm', x: 1000 })] },
  );
  const slide = shownSlide(state.slides, 1, state);
  const frames = await createMotionRenderer(state, slide as (typeof state.slides)[number], slide.elements as CanvasElement[]);
  assert.deepEqual(at(frames.frame(0), 700, 690), [255, 0, 0, 255], 'one color, as it was');
  const end = frames.frame(2);
  assert.ok(at(end, 1300, 690)[2]! > 240 && at(end, 1300, 310)[0]! > 240);
});

test('spacing widens a text; line spacing leaves the letters their size when the box grows', async () => {
  const label = text('SPASI', { width: 1500, height: 100 }); // letters of 80 px
  const [plain, wide] = [(await measureTextRows(label))[0]!, (await measureTextRows({ ...label, letterSpacing: 0.25 }))[0]!];
  assert.ok(Math.abs(wide - plain - 4 * 20) < 3 || Math.abs(wide - plain - 5 * 20) < 3, `${plain} to ${wide}`);
  const two = { text: 'satu\ndua', height: 200, lineSpacing: 1.5 };
  assert.equal(Math.round(fontSizeOf({ ...two, height: heightFor(two, 80) })), 80);
  assert.equal(fontSizeOf({ ...two, text: 'satu', height: 100 }), 80, 'one line has nothing to be apart from');
});

test('the check looks at both colors, and PowerPoint gets what it can draw', async () => {
  const state = canvasOf({ elements: [element({ ...box, fill: '#111111', fillTo: '#FFFFFF' }), text('Tidak terbaca', { x: 420, y: 460, width: 560, height: 60, fill: '#FFFFFF' })] });
  assert.ok((await lintSlide(state, 0)).some((finding) => finding.rule === 'low-contrast'));
  const { default: JSZip } = await import('jszip');
  const file = canvasOf({ elements: [element(box), element({ ...box, fillTo: '', borderWidth: 8, borderColor: '#00FF00' }), text('Jarak', { letterSpacing: 0.1, width: 900 })] });
  const xml = await (await JSZip.loadAsync(await renderPptx(file, 'x'))).file('ppt/slides/slide1.xml')!.async('string');
  assert.equal([...xml.matchAll(/<p:pic>/g)].length, 1, 'the gradient as a picture');
  assert.match(xml, /<a:ln[^>]*>.*?00FF00/s);
  assert.match(xml, / spc="\d+"/);
});
