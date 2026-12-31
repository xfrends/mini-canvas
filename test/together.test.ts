/** Several elements resized and turned as one, groups in copies, and templates of one's own. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addElements, addSlide, emptyCanvas, insertSlides, outOfBoundsReason, readCanvas, updateElements, type CanvasElement } from '../src/lib/canvas.ts';
import { runAs } from '../src/lib/context.ts';
import { designSystemSchema } from '../src/lib/design-system.ts';
import { deleteTemplate, ownTemplatesFor, renameTemplate, saveTemplate } from '../src/lib/own-templates.ts';
import { scaleBy, scaledTogether, turnedTogether } from '../src/scripts/together.ts';
import { canvasOf, element, openCanvas, text, useTempData } from './helpers.ts';

useTempData();

const SIZE = { width: 1920, height: 1080 };
const card = element({ id: 'card', type: 'rect', x: 100, y: 100, width: 400, height: 200, radius: 20, group: 'g' });
const word = text('Judul', { id: 'word', x: 150, y: 150, width: 300, height: 50, group: 'g' });
const parts = [card, word] as unknown as Parameters<typeof scaledTogether>[0];
const boxOf = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => [x, y, width, height];

test('pulling a corner scales everything from the opposite one, up to the edge of the canvas', () => {
  const frame = { x: 100, y: 100, width: 400, height: 200 };
  assert.equal(scaleBy(frame, { hx: 1, hy: 1 }, 400, 200, SIZE), 2);
  assert.equal(scaleBy(frame, { hx: 1, hy: 1 }, 9000, 9000, SIZE), 1820 / 400);
  assert.equal(scaleBy(frame, { hx: -1, hy: -1 }, 9000, 9000, SIZE), 0.05);
  const [a, b] = scaledTogether(parts, 2, 100, 100, SIZE);
  assert.deepEqual([boxOf(a!), a!.radius, boxOf(b!)], [[100, 100, 800, 400], 40, [200, 200, 600, 100]]);
  const full = scaledTogether(parts, 1820 / 400, 100, 100, SIZE);
  assert.ok(full.every((el) => outOfBoundsReason(el, SIZE) === null));
});

test('turning goes around the middle of them all, and back to where it was', () => {
  const frame = { x: 100, y: 100, width: 400, height: 200 };
  const turned = turnedTogether(parts, frame, 90);
  assert.deepEqual([boxOf(turned[0]!), turned[0]!.rotation], [[100, 100, 400, 200], 90]);
  assert.deepEqual([turned[1]!.x + 150, turned[1]!.y + 25], [325, 200], 'what was above the middle is right of it');
  assert.deepEqual(turnedTogether(turned, frame, -90).map(boxOf), parts.map(boxOf));
});

test('a copy of a group is a group of its own; one element of it is in none', async () => {
  await openCanvas(canvasOf({ elements: [card, word] }));
  await addElements([card, word]);
  await addElements([word]);
  const groups = (await readCanvas()).slides[0]!.elements.map((el) => el.group);
  assert.deepEqual([groups[0], groups[1], groups[4]], ['g', 'g', '']);
  assert.ok(groups[2] && groups[2] === groups[3] && groups[2] !== 'g');
  await updateElements([{ id: 'card', patch: { group: '' } }]);
  assert.equal((await readCanvas()).slides[0]!.elements[0]!.group, '');
});

const look = (background: string, primary: string, fontFamily: 'sans' | 'serif') => designSystemSchema.parse({ name: 'x', fontFamily, colors: { background, text: '#0F1419', primary, secondary: '#5B6775', accent: '#FFB020' } });

test('a design is kept as a template and takes on the look and size of another', async () => {
  const [blue, red] = [look('#FFFFFF', '#2F6BFF', 'sans'), look('#FFF8E7', '#D02020', 'serif')];
  const line = element({ id: 'line', type: 'connector', from: 'card', to: 'word', x: 0, y: 0, width: 1, height: 1 });
  const design = canvasOf(
    { elements: [{ ...card, fill: '#2f6bff', borderColor: '#123456' } as CanvasElement, word, line] },
    { elements: [text('Kedua', { animIn: 'rise' })], transition: 'fade', duration: 6 },
  );
  await openCanvas({ ...design, designSystem: blue });
  const all = await saveTemplate('  Promo ');
  const one = await saveTemplate('Satu', 2);

  const feed = emptyCanvas('ig-feed', red);
  await openCanvas(feed);
  const own = await ownTemplatesFor(feed);
  const promo = own.find((t) => t.id === all)!;
  assert.deepEqual([promo.name, promo.slides.length, own.find((t) => t.id === one)!.slides.length], ['Promo', 2, 1]);
  const [first, second] = promo.slides;
  assert.deepEqual([first!.elements[0]!.fill, first!.elements[0]!.borderColor, first!.elements[1]!.fontFamily], ['#D02020', '#123456', 'serif']);
  assert.ok(promo.slides.flatMap((s) => s.elements).every((el) => outOfBoundsReason(el, feed) === null));
  assert.deepEqual([second!.elements[0]!.animIn, second!.transition], ['none', 'none'], 'a still design gets no motion');
  assert.equal((await ownTemplatesFor(feed, true)).find((t) => t.id === all)!.slides[0]!.elements[0]!.fill, '#2f6bff', 'or it keeps its own look');

  await insertSlides(promo.slides);
  const now = await readCanvas();
  const [a, b, c] = now.slides[0]!.elements;
  assert.deepEqual([now.slides.length, c!.from, c!.to], [2, a!.id, b!.id], 'the line still connects its two elements');
  await addSlide();

  const video = await ownTemplatesFor(emptyCanvas('youtube', red));
  assert.deepEqual([video.find((t) => t.id === all)!.slides[1]!.transition, video.find((t) => t.id === all)!.slides[1]!.duration], ['fade', 6]);
});

test('templates belong to who made them', async () => {
  const canvas = emptyCanvas('ig-feed', null);
  const id = (await ownTemplatesFor(canvas))[0]!.id;
  await runAs('someone', 'stest0001', async () => {
    assert.deepEqual(await ownTemplatesFor(canvas), []);
    assert.deepEqual([await renameTemplate(id, 'x'), await deleteTemplate(id)], [false, false]);
  });
  assert.ok(await renameTemplate(id, 'Baru'));
  assert.equal((await ownTemplatesFor(canvas)).find((t) => t.id === id)!.name, 'Baru');
  assert.ok(await deleteTemplate(id));
  assert.ok(!(await ownTemplatesFor(canvas)).some((t) => t.id === id));
  assert.equal(await deleteTemplate('../designs'), false);
});
