/** Templates: they fit every size and style, and go into a design. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_SLIDES, PRESETS, addSlide, emptyCanvas, insertSlides, outOfBoundsReason, readCanvas, stepHistory, type PresetId } from '../src/lib/canvas.ts';
import { designSystemSchema } from '../src/lib/design-system.ts';
import { lintSlide } from '../src/lib/lint.ts';
import { templatesFor } from '../src/lib/templates.ts';
import { openCanvas, useTempData } from './helpers.ts';

useTempData();

const style = (fontFamily: 'sans' | 'serif' | 'mono', background: string, text: string, primary: string, secondary: string, accent: string) =>
  designSystemSchema.parse({ name: fontFamily, fontFamily, colors: { background, text, primary, secondary, accent } });
const STYLES = [
  style('sans', '#F3F5F8', '#0F1419', '#2F6BFF', '#5B6775', '#FFB020'),
  style('mono', '#0B0F1A', '#F2F4F8', '#7CF5C4', '#8A94A6', '#FF5C8A'),
  style('serif', '#FFF8E7', '#3A2A1A', '#FFD54A', '#B08D57', '#FFE28A'), // pale colors
];

for (const preset of Object.keys(PRESETS) as PresetId[]) {
  test(`every template passes the check at ${preset}`, async () => {
    const problems: string[] = [];
    for (const designSystem of STYLES) {
      const canvas = emptyCanvas(preset, designSystem);
      for (const { id, slides } of templatesFor(canvas)) {
        const filled = { ...canvas, slides };
        for (const [i, slide] of slides.entries()) {
          for (const el of slide.elements) if (outOfBoundsReason(el, canvas)) problems.push(`${designSystem.name} ${id} ${i + 1}: ${el.id} is outside`);
          // Meant: black or white where no color of the design can be read, no effects, and a card that comes in with all that is on it.
          for (const f of await lintSlide(filled, i)) if (!['off-palette', 'flat', 'no-stagger'].includes(f.rule)) problems.push(`${designSystem.name} ${id} ${i + 1}: ${f.rule} ${f.message}`);
        }
      }
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

test('a set takes the place of an empty slide, and goes after a filled one', async () => {
  await openCanvas(emptyCanvas('youtube', STYLES[0]));
  const [tips, product] = templatesFor(await readCanvas());
  await insertSlides(tips!.slides);
  let canvas = await readCanvas();
  assert.deepEqual([canvas.slides.length, canvas.activeSlide, canvas.slides[0]!.transition, canvas.slides[1]!.transition], [5, 1, 'none', 'fade']);
  await insertSlides(product!.slides.slice(1, 2));
  await new Promise((resolve) => setTimeout(resolve, 400)); // changes right after each other are undone together
  await insertSlides(product!.slides.slice(1, 2));
  canvas = await readCanvas();
  assert.deepEqual([canvas.slides.length, canvas.activeSlide], [7, 3]);
  const ids = canvas.slides.flatMap((slide) => [slide.id, ...slide.elements.map((el) => el.id)]);
  assert.equal(new Set(ids).size, ids.length, 'every id is its own');
  await stepHistory('undo');
  assert.equal((await readCanvas()).slides.length, 6);
});

test('only a video gets motion, and there is a limit to the slides', async () => {
  const still = templatesFor(emptyCanvas('ig-feed', STYLES[0])).flatMap((t) => t.slides);
  assert.ok(still.every((s) => s.transition === 'none' && s.camera.length === 0 && s.elements.every((el) => el.animIn === 'none' && !el.effects)));
  await openCanvas(emptyCanvas('ig-feed', STYLES[0]));
  await addSlide();
  await assert.rejects(insertSlides(Array.from({ length: MAX_SLIDES }, () => still[0]!)), /maximum/);
  assert.equal((await readCanvas()).slides.length, 2);
});
