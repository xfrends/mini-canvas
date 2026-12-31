/** Changing the canvas: the rules the editor and the agent share, effects, clicks, morph and undo. */
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { CanvasError, type CanvasElement, addElement, addElements, addSlide, deleteElement, deleteElements, duplicateSlide, elementInputSchema, moveSlide, readCanvas, setActiveSlide, splitScene, stepHistory, updateElement, updateElements } from '../src/lib/canvas.ts';
import { addClick, addCursor, addEffect, addEffectEverywhere, removeEffect } from '../src/lib/effects.ts';
import { lintSlide } from '../src/lib/lint.ts';
import { POST } from '../src/pages/api/canvas.ts';
import { animationAt } from '../src/scripts/animation.ts';
import { shownSlide } from '../src/scripts/morph.ts';
import { canvasOf, element, find, openCanvas, text, useTempData } from './helpers.ts';

useTempData();

const background = () => element({ id: 'bg', type: 'rect', x: 0, y: 0, width: 1920, height: 1080, fill: '#F3F5F8' });
const start = () =>
  canvasOf(
    { duration: 5, elements: [background(), element({ id: 'card', type: 'rect', x: 300, y: 300, width: 800, height: 400, fill: '#ffffff', match: 'card' }), element({ id: 'button', type: 'rect', x: 600, y: 560, width: 200, height: 80, fill: '#2F6BFF' })] },
    { duration: 4, transition: 'morph', elements: [element({ ...background(), id: 'bg2' }), element({ id: 'page', type: 'rect', x: 100, y: 100, width: 1700, height: 880, fill: '#ffffff', match: 'card' })] },
  );
beforeEach(() => openCanvas(start()));

const effects = async (slide = 1) => (await readCanvas()).slides[slide - 1]!.elements.filter((el) => el.effect);
/** How designs made before effects were part of an element have a shadow. */
const oldShadow = elementInputSchema.parse({ type: 'image', x: 280, y: 290, width: 840, height: 460, effect: 'shadow', from: 'card' });
const refused = (message: RegExp) => (err: unknown) => err instanceof CanvasError && message.test(err.message);

test('an element outside the canvas is refused', async () => {
  const input = elementInputSchema.parse({ type: 'rect', x: 1800, y: 0, width: 400, height: 100, fill: '#000' });
  await assert.rejects(addElement(input), CanvasError);
  await assert.rejects(updateElement('card', { x: 1500 }), CanvasError);
  assert.equal((await find('card')).x, 300, 'and nothing changed');
});

test('undo and redo', async () => {
  await updateElement('card', { x: 400 });
  assert.equal(await stepHistory('undo'), true);
  assert.equal((await find('card')).x, 300);
  assert.equal(await stepHistory('redo'), true);
  assert.equal((await find('card')).x, 400);
});

test('several elements change in one step, or not at all', async () => {
  const { element: shadow } = await addElement(oldShadow, 1);
  await updateElements([{ id: 'card', patch: { x: 350 } }, { id: 'button', patch: { x: 650 } }]);
  assert.deepEqual([(await find('card')).x, (await find('button')).x, (await find(shadow.id)).x], [350, 650, shadow.x + 50]);
  await updateElements([{ id: 'card', patch: { x: 360 } }, { id: shadow.id, patch: { x: shadow.x + 60 } }]);
  assert.equal((await find(shadow.id)).x, shadow.x + 60, 'a shadow moved along with its card is not moved twice');
  await assert.rejects(updateElements([{ id: 'button', patch: { x: 10 } }, { id: 'card', patch: { x: 1900 } }]), CanvasError);
  assert.equal((await find('button')).x, 650, 'one refused = none changed');

  await openCanvas(start());
  await deleteElements(['card', 'button']);
  assert.deepEqual((await readCanvas()).slides[0]!.elements.map((el) => el.id), ['bg']);
  await stepHistory('undo');
  assert.equal((await readCanvas()).slides[0]!.elements.length, 3, 'one undo brings all of them back');
});

test('copies keep their lines and shadows to themselves', async () => {
  await addElement(oldShadow, 1);
  const [card, button, shadow] = [await find('card'), await find('button'), (await effects())[0]!];
  await addElements([shadow, card, button, element({ id: 'line', type: 'connector', x: 0, y: 0, width: 1, height: 1, from: 'card', to: 'button' })]);
  const added = (await readCanvas()).slides[0]!.elements.slice(4);
  assert.deepEqual(added.map((el) => el.effect || el.type), ['shadow', 'rect', 'rect', 'connector']);
  assert.equal(added[0]!.from, added[1]!.id);
  assert.deepEqual([added[3]!.from, added[3]!.to], [added[1]!.id, added[2]!.id]);
});

test('a duplicated slide comes right after its source, with its own ids and its timing', async () => {
  const state = start();
  state.slides[0]!.duration = 6;
  state.slides[0]!.camera = [{ t: 0, zoom: 1, x: 0.5, y: 0.5, ease: 'in-out' }, { t: 3, zoom: 1.5, x: 0.5, y: 0.5, ease: 'in-out' }];
  await openCanvas(state); // two slides
  await addElement(element({ type: 'connector', x: 0, y: 0, width: 1, height: 1, from: 'card', to: 'button' }), 1);
  assert.deepEqual(await duplicateSlide(1), { slide: 2, slideCount: 3 });
  const { slides, activeSlide } = await readCanvas();
  const [first, copy] = slides;
  assert.equal(activeSlide, 2);
  assert.deepEqual([copy!.duration, copy!.camera], [6, first!.camera]);
  assert.equal(copy!.elements.length, first!.elements.length);
  const ids = slides.flatMap((slide) => slide.elements.map((el) => el.id));
  assert.equal(new Set(ids).size, ids.length, 'every id is used once');
  const line = copy!.elements.find((el) => el.type === 'connector')!;
  assert.ok([line.from, line.to].every((id) => copy!.elements.some((el) => el.id === id)), 'the line joins the copies');
});

test('a moved slide takes its new place and the open slide stays open', async () => {
  await addSlide(); // a third
  const order = async () => (await readCanvas()).slides.map((slide) => slide.id);
  const [a, b, c] = await order();
  await setActiveSlide(2);
  assert.deepEqual(await moveSlide(1, 3), { slideCount: 3, activeSlide: 1 });
  assert.deepEqual(await order(), [b, c, a]);
  await moveSlide(3, 1);
  assert.deepEqual(await order(), [a, b, c]);
  assert.equal((await readCanvas()).activeSlide, 2);
  await assert.rejects(moveSlide(1, 4), CanvasError);
});

test('an effect on every slide is one step, and keeps what it was asked to look like', async () => {
  await addEffectEverywhere({ effect: 'backdrop', color: 'accent', strength: 0.8, from: 'top' });
  await addEffectEverywhere({ effect: 'backdrop', color: 'accent', strength: 0.8, from: 'bottom' });
  const { slides } = await readCanvas();
  assert.deepEqual(slides.map((slide) => slide.elements.filter((el) => el.effect).map((el) => el.look)), slides.map(() => [{ strength: 0.8, color: 'accent', from: 'bottom' }]));
  await assert.rejects(addEffectEverywhere({ effect: 'glow' }), CanvasError);
  await deleteElements(slides.flatMap((slide) => slide.elements.filter((el) => el.effect).map((el) => el.id)));
  assert.deepEqual([...(await effects(1)), ...(await effects(2))], []);
});

test('a glow, shadow and corners are part of their element', async () => {
  const before = (await readCanvas()).slides[0]!.elements.length;
  for (const effect of ['glow', 'shadow', 'corners'] as const) await addEffect({ effect, slide: 1, target: 'card' });
  await addEffect({ effect: 'shadow', slide: 1, target: 'card', strength: 1 });
  assert.equal((await readCanvas()).slides[0]!.elements.length, before, 'no layers');
  const { effects: own } = await find('card');
  assert.deepEqual([Object.keys(own!).sort(), own!.shadow!.strength, own!.glow!.color], [['corners', 'glow', 'shadow'], 1, 'accent']);

  const { slide } = await addSlide(1);
  const copy = (await readCanvas()).slides[slide - 1]!.elements.find((el) => el.effects);
  assert.deepEqual(copy?.effects, own, 'copied with it');

  for (const effect of ['glow', 'shadow', 'corners'] as const) assert.ok((await removeEffect({ effect, target: 'card' })).removed);
  assert.ok(!('effects' in (await find('card'))), 'nothing is left behind');
});

test('a shadow that an older design has as a layer goes with its card, and becomes part of it', async () => {
  const { element: layer } = await addElement(oldShadow, 1);
  const { x } = await find('card');
  await updateElement('card', { x: x + 40 });
  assert.equal((await find(layer.id)).x, layer.x + 40, 'moves with it');
  await addEffect({ effect: 'shadow', slide: 1, target: 'card' });
  assert.deepEqual(await effects(), []);
  assert.ok((await find('card')).effects?.shadow);
  await addElement(oldShadow, 1);
  await removeEffect({ effect: 'shadow', target: 'card' });
  assert.deepEqual([await effects(), (await find('card')).effects], [[], undefined]);
});

test('layers of the slide are stacked under and over the content', async () => {
  for (const effect of ['grain', 'vignette', 'dots', 'backdrop'] as const) await addEffect({ effect, slide: 1 });
  await addEffect({ effect: 'ripple', slide: 1, target: 'card', at: 1 });
  const order = (await readCanvas()).slides[0]!.elements.map((el) => el.effect || el.id);
  assert.deepEqual(order, ['bg', 'backdrop', 'dots', 'ripple', 'card', 'button', 'vignette', 'grain']);
  await deleteElement('card');
  assert.ok(!(await effects()).some((el) => el.effect === 'ripple'), 'deleted with it');
});

test('a cursor travels to what it clicks, with a ripple at the click', async () => {
  const { id, ripples } = await addCursor({ slide: 1, clicks: [{ target: 'button', at: 2 }] });
  const cursor = await find(id);
  const [button, press] = [await find('button'), animationAt(cursor, 2, 54)];
  const [x, y] = [cursor.x + press.dx, cursor.y + press.dy];
  assert.ok(x > button.x && x < button.x + button.width && y > button.y && y < button.y + button.height, 'its tip is on the button');
  assert.equal((await find(ripples[0]!)).animStart, 2);

  await assert.rejects(addCursor({ slide: 1, clicks: [{ target: 'button', at: 0.1 }] }), refused(/No time/));
  await assert.rejects(addCursor({ slide: 1, clicks: [{ target: 'button', at: 9 }] }), refused(/lasts 5 s/));
  await assert.rejects(addEffect({ effect: 'ripple', slide: 1 }), refused(/target/));
});

test('Cursor click: the same cursor goes on to the next element', async () => {
  const first = await addClick({ slide: 1, target: 'button', at: 0 });
  assert.equal(first.at, 0.82, 'the first moment it can make');
  const second = await addClick({ slide: 1, target: 'card', at: 3 });
  assert.deepEqual([second.id, second.at], [first.id, 3]);
  assert.equal((await find(first.id)).keyframes.length, 8);
  await assert.rejects(addClick({ slide: 1, target: 'button', at: 4.95 }), refused(/too short/));
  await assert.rejects(addClick({ slide: 1, target: first.id, at: 4 }), refused(/Select the element/));
});

test('morph: an element starts in its old box and ends in its own', async () => {
  const state = await readCanvas();
  const page = shownSlide(state.slides, 1, state).elements.find((el) => el.id === 'page')!;
  const box = animationAt(page, 0, 54).morph!.box;
  assert.deepEqual([box.x, box.y, box.width, box.height].map(Math.round), [300, 300, 800, 400]);
  assert.equal(animationAt(page, 0.61, 54).morph, null, 'it is there after 0.6 s');
});

test('splitting a scene keeps its length and its way in', async () => {
  await splitScene(2, 1.5);
  const { slides } = await readCanvas();
  assert.deepEqual(slides.map((slide) => [slide.duration, slide.transition]), [[5, 'none'], [1.5, 'morph'], [2.5, 'none']]);
});

test('the check reports text on a background it cannot be read on', async () => {
  await openCanvas(canvasOf({ elements: [background(), text('Tidak terbaca', { fill: '#E9ECF0', width: 900 })] }));
  const rules = (await lintSlide(await readCanvas(), 0)).map((finding) => finding.rule);
  assert.ok(rules.includes('low-contrast'), rules.join());
});

test('the editor API answers with the new canvas, or with what is wrong', async () => {
  const post = async (body: unknown) => {
    const request = new Request('http://localhost/api/canvas', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const res = await POST({ request } as Parameters<typeof POST>[0]);
    return { status: res.status, body: (await res.json()) as { error?: string; slides?: { elements: CanvasElement[] }[] } };
  };
  const added = await post({ action: 'add_effect', effect: 'corners', target: 'card' });
  assert.equal(added.status, 200);
  assert.ok(added.body.slides![0]!.elements.some((el) => el.effects?.corners));
  assert.ok(!(await post({ action: 'remove_effect', effect: 'corners', target: 'card' })).body.slides![0]!.elements.some((el) => el.effects));
  assert.equal((await post({ action: 'add_click', target: 'button', at: 1 })).status, 200);
  assert.equal((await post({ action: 'add_effect', effect: 'sparkles' })).status, 400);
  assert.match((await post({ action: 'add_effect', effect: 'corners', target: 'nope' })).body.error!, /nope/);
});
