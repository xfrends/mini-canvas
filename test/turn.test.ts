/** Turned elements: where they are, and how they are drawn. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outOfBoundsReason, type CanvasElement } from '../src/lib/canvas.ts';
import { renderPptx } from '../src/lib/export-pptx.ts';
import { lintSlide } from '../src/lib/lint.ts';
import { createMotionRenderer } from '../src/lib/render-png.ts';
import { shownSlide } from '../src/scripts/morph.ts';
import { connectorLine } from '../src/scripts/nodes.ts';
import { normalTurn, turnedBox, unturned } from '../src/scripts/turn.ts';
import { canvasOf, element, text, useTempData } from './helpers.ts';

useTempData();

const alphaAt = (rgba: Buffer, x: number, y: number) => rgba[(y * 1920 + x) * 4 + 3]!;
const bar = { type: 'rect', x: 400, y: 450, width: 600, height: 100, fill: '#2F6BFF' } as const; // its middle: 700, 500
async function drawn(elements: CanvasElement[], t = 3) {
  const state = canvasOf({ elements });
  return (await createMotionRenderer(state, state.slides[0]!, elements)).frame(t);
}

test('angles and boxes', () => {
  assert.deepEqual([190, -180, 360, -90, 0.04].map(normalTurn), [-170, 180, 0, -90, 0]);
  const upright = turnedBox({ ...bar, rotation: 90 });
  assert.deepEqual(Object.values(upright).map(Math.round), [650, 200, 100, 600]);
  const { x, y } = unturned({ ...bar, rotation: 90 }, 700, 220);
  assert.deepEqual([x, y].map(Math.round), [420, 500]);
  assert.deepEqual(turnedBox({ ...bar, type: 'video', rotation: 90 }), { x: 400, y: 450, width: 600, height: 100 }, 'a clip stays upright');
});

test('a turned element may stand at the edge of the canvas', () => {
  const canvas = { width: 1920, height: 1080 };
  assert.ok(outOfBoundsReason({ ...bar, x: -250 }, canvas));
  assert.equal(outOfBoundsReason({ ...bar, x: -250, rotation: -90 }, canvas), null);
  assert.ok(outOfBoundsReason({ ...bar, x: -350, rotation: -90 }, canvas), 'its middle is off the canvas');
});

test('it is drawn turned, its shadow still falls down, and keyframes turn it further', async () => {
  const effects = { shadow: { strength: 0.5, opacity: 0.5, blur: 10 } };
  const picture = await drawn([element({ ...bar, rotation: 90, effects })]);
  assert.equal(alphaAt(picture, 700, 220), 255);
  assert.equal(alphaAt(picture, 450, 500), 0);
  assert.ok(alphaAt(picture, 700, 806) > 40 && alphaAt(picture, 700, 194) < alphaAt(picture, 700, 806), 'under it');
  const back = await drawn([element({ ...bar, rotation: 90, keyframes: [{ t: 0 }, { t: 1, rotate: -90 }] })]);
  assert.deepEqual([alphaAt(back, 450, 500), alphaAt(back, 700, 220)], [255, 0]);
});

test('a morph turns the short way from one angle to the other', async () => {
  const state = canvasOf(
    { elements: [element({ ...bar, id: 'a', match: 'bar', rotation: 170 })] },
    { transition: 'morph', elements: [element({ ...bar, id: 'b', match: 'bar', rotation: -100 })] },
  );
  const slide = shownSlide(state.slides, 1, state);
  const frames = await createMotionRenderer(state, slide as (typeof state.slides)[number], slide.elements as CanvasElement[]);
  // Half way it is at -145: 250 px along that line from its middle there is something, across it nothing.
  const at = (degrees: number) => [Math.round(700 + 250 * Math.cos((degrees * Math.PI) / 180)), Math.round(500 + 250 * Math.sin((degrees * Math.PI) / 180))] as const;
  const half = frames.frame(0.3);
  assert.deepEqual([alphaAt(half, ...at(-145)), alphaAt(half, ...at(125))], [255, 0]);
  const end = frames.frame(2);
  assert.deepEqual([alphaAt(end, ...at(-100)), alphaAt(end, ...at(-145))], [255, 0]);
});

test('connectors, the check and PowerPoint know it is turned', async () => {
  const from = element({ ...bar, id: 'from', rotation: 90 });
  const to = element({ ...bar, id: 'to', x: 1200, width: 200 });
  const line = connectorLine(element({ id: 'line', type: 'connector', from: 'from', to: 'to', strokeWidth: 5 }), [from, to])!;
  assert.ok(Math.abs(line.x1 - 754) < 1, `starts at its side: ${line.x1}`);

  const label = { x: 300, y: 500, width: 800, height: 80, fill: '#111111' };
  const rules = async (rotation: number) => (await lintSlide(canvasOf({ elements: [text('Di tepi kiri', { ...label, x: -340, rotation })] }), 0)).map((finding) => finding.rule);
  assert.ok((await rules(-90)).includes('outside-safe-margin'));

  const state = canvasOf({ elements: [element({ ...bar, rotation: -90 }), text('Miring', { ...label, rotation: 10 })] });
  const { default: JSZip } = await import('jszip');
  const xml = await (await JSZip.loadAsync(await renderPptx(state, 'x'))).file('ppt/slides/slide1.xml')!.async('string');
  assert.deepEqual([...xml.matchAll(/ rot="(\d+)"/g)].map(([, value]) => Number(value) / 60000), [270, 10]);
});
