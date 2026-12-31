/** Importing a PowerPoint file (lib/pptx): made here the way PowerPoint writes one, and by our own export. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { elementInputSchema, emptyCanvas, type CanvasElement } from '../src/lib/canvas.ts';
import { designSystemSchema } from '../src/lib/design-system.ts';
import { renderPptx } from '../src/lib/export-pptx.ts';
import { isVideoDesign } from '../src/lib/lint.ts';
import { PptxError, importPptx } from '../src/lib/pptx/index.ts';
import { renderSlidePng } from '../src/lib/render-png.ts';
import { templatesFor } from '../src/lib/templates.ts';
import { readUpload } from '../src/lib/uploads.ts';
import { useTempData } from './helpers.ts';
import { chartXml, cm, frame, pageNumber, para, png, pptx, preset, run, shape, solid, xfrm, type SlideParts } from './pptx-file.ts';

useTempData();

const PX = 1200 / 12_192_000; // canvas px per EMU
const near = (a: number, b: number, by = 1.5, what = '') => assert.ok(Math.abs(a - b) <= by, `${what} ${a} is not ${b}`);
async function slidesOf(...parts: SlideParts[]) {
  const { canvas, notes } = await importPptx(await pptx(parts), 'Deck');
  return { canvas, notes, slides: canvas.slides.map((slide) => slide.elements) };
}
const textOf = (elements: CanvasElement[], start: string) => {
  const found = elements.find((el) => el.type === 'text' && el.text.startsWith(start));
  assert.ok(found, `no text "${start}" in ${JSON.stringify(elements.map((el) => el.text).filter(Boolean))}`);
  return found;
};

test('a slide takes its look from its layout, master and theme', async () => {
  const { canvas, slides, notes } = await slidesOf({
    tree: shape({ ph: 'type="title"', body: para(run('Halo dunia')) }) + shape({ ph: 'idx="1"', body: para(run('Pertama &amp; utama')) + para(run('Lebih dalam'), 'lvl="1"') }) + shape({ ph: 'idx="1"' }) + pageNumber(),
  });
  assert.deepEqual([canvas.width, canvas.height, canvas.preset, notes], [1200, 675, 'thumbnail', []]);
  const [background, stripe, ...rest] = slides[0]!;
  assert.deepEqual([background!.type, background!.fill, background!.width, background!.height], ['rect', '#FFFFFF', 1200, 675]);
  assert.deepEqual([stripe!.type, stripe!.fill], ['rect', '#2F6BFF'], 'a shape of the master');

  const title = textOf(rest, 'Halo');
  assert.deepEqual([title.fill, title.fontFamily, title.bold], ['#1F2A44', 'serif', false], 'color and typeface of titles');
  near(title.x, cm(2.33) * PX + 9, 1.5, 'left edge');
  near(title.y + title.height / 2, cm(1.01 + 3.68 / 2) * PX, 2, 'in the middle of its box');
  const [first, deeper] = [textOf(rest, 'Pertama & utama'), textOf(rest, 'Lebih dalam')];
  assert.equal(first.fontFamily, 'sans');
  assert.ok(first.height > deeper.height && first.x < deeper.x, 'the second level is smaller and further in');
  assert.equal(rest.filter((el) => el.text === '•').length, 2);
  assert.equal(textOf(rest, '1').align, 'right', 'the number of this slide, not the one that was saved');
  assert.deepEqual(canvas.designSystem?.colors.primary, '#2F6BFF');
});

test('long text is broken into lines that fit, and styles inside a line stay', async () => {
  const words = 'Kalimat yang cukup panjang supaya tidak muat dalam satu baris saja di kotak ini';
  const { slides } = await slidesOf({
    tree:
      shape({ place: xfrm(2, 2, 10, 5), geometry: preset('rect'), body: para(run(words)) }) +
      shape({ place: xfrm(2, 10, 28, 2), geometry: preset('rect'), body: para(run('Naik ') + run('24 persen', 'b="1"', solid('FF0000')) + run(' tahun ini')) }) +
      shape({ place: xfrm(2, 14, 28, 2), geometry: preset('rect'), body: `<a:p>${run('Atas')}<a:br/>${run('Bawah')}</a:p>` }),
  });
  const wrapped = textOf(slides[0]!, 'Kalimat');
  assert.equal(wrapped.text.replaceAll('\n', ' '), words);
  assert.ok(wrapped.text.includes('\n') && wrapped.width <= cm(10) * PX + 1);
  const [a, b, c] = [textOf(slides[0]!, 'Naik'), textOf(slides[0]!, '24 persen'), textOf(slides[0]!, 'tahun ini')];
  assert.deepEqual([a.bold, b.bold, b.fill, c.bold], [false, true, '#FF0000', false]);
  assert.ok(a.x + a.width < b.x + 6 && b.x + b.width < c.x && c.x - b.x - b.width < 12, 'one after another, with a space between');
  assert.ok(a.group && a.group === b.group, 'and they move together');
  assert.equal(textOf(slides[0]!, 'Atas').text, 'Atas\nBawah');
});

test('shapes, groups, lines and freeform shapes stand where they were', async () => {
  const group = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="9" name="Grup"/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="${cm(10)}" y="${cm(2)}"/><a:ext cx="${cm(5)}" cy="${cm(5)}"/><a:chOff x="0" y="0"/><a:chExt cx="${cm(10)}" cy="${cm(10)}"/></a:xfrm></p:grpSpPr>${shape({ place: xfrm(2, 4, 4, 4), geometry: preset('ellipse'), look: solid('accent2') })}${shape({ place: xfrm(6, 4, 4, 4), geometry: preset('rect'), look: solid('accent3', '<a:alpha val="50000"/>') })}</p:grpSp>`;
  const { slides, notes } = await slidesOf({
    tree:
      shape({ place: xfrm(2, 2, 4, 2, 'rot="2700000"'), geometry: preset('roundRect', '<a:gd name="adj" fmla="val 50000"/>'), look: `${solid('accent1', '<a:lumMod val="50000"/>')}<a:ln w="25400">${solid('00FF00')}</a:ln>`, body: para(run('Miring'), 'algn="ctr"') }) +
      group +
      `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="8" name="L"/></p:nvCxnSpPr><p:spPr>${xfrm(2, 10, 6, 0, 'flipH="1"')}${preset('straightConnector1')}<a:ln w="12700">${solid('tx1')}<a:tailEnd type="triangle"/></a:ln></p:spPr></p:cxnSp>` +
      shape({ place: xfrm(10, 10, 4, 4), geometry: '<a:custGeom><a:pathLst><a:path w="10" h="10"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="10" y="0"/></a:lnTo><a:lnTo><a:pt x="0" y="10"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>', look: solid('FF0000') }) +
      shape({ place: xfrm(20, 10, 4, 4), geometry: preset('noSuchShape'), look: solid('accent1') }),
  });
  const own = slides[0]!.slice(2);
  const [round, label] = own;
  assert.deepEqual([round!.type, round!.rotation, round!.borderColor], ['rect', 45, '#00FF00']);
  near(round!.radius, cm(1) * PX, 0.5, 'radius');
  near(round!.borderWidth!, 2.5, 0.1, 'border');
  assert.notEqual(round!.fill, '#2F6BFF', 'half as light as the theme color');
  assert.equal(label!.rotation, 45);
  const circle = own.find((el) => el.type === 'circle')!;
  for (const [name, is, want] of [['x', circle.x, 11], ['y', circle.y, 4], ['width', circle.width, 2]] as const) near(is, cm(want) * PX, 0.5, name);
  assert.equal(own.find((el) => el.opacity === 0.5)?.group, circle.group);
  assert.deepEqual(own.filter((el) => el.type === 'arrow').map((el) => el.direction), ['left']);
  const pictures = own.filter((el) => el.type === 'image');
  assert.equal(pictures.length, 2, 'the freeform shape and the unknown one');
  assert.ok((await readUpload(pictures[0]!.src.split('/').pop()!))!.bytes.length > 100);
  assert.deepEqual(notes, ['A shape the canvas does not know was drawn as a rectangle (slide 1).']);
});

test('pictures keep their file, or are cut the way they were seen', async () => {
  const photo = png('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="20" height="20" fill="red"/><rect x="20" width="20" height="20" fill="blue"/></svg>');
  const pic = (place: string, id = 'rId5', crop = '') => `<p:pic><p:nvPicPr><p:cNvPr id="7" name="P"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${id}"/>${crop}<a:stretch/></p:blipFill><p:spPr>${place}${preset('rect')}</p:spPr></p:pic>`;
  const { canvas, slides, notes } = await slidesOf({
    tree: pic(xfrm(2, 2, 8, 4)) + pic(xfrm(12, 2, 8, 4)) + pic(xfrm(2, 8, 4, 4), 'rId5', '<a:srcRect l="50000"/>') + pic(xfrm(22, 2, 4, 4), 'rId6'),
    files: { rId5: { type: 'image', path: 'media/image1.png', content: photo }, rId6: { type: 'image', path: 'media/image2.emf', content: new Uint8Array([1, 0, 0, 0, 88]) } },
  });
  const pictures = slides[0]!.filter((el) => el.type === 'image');
  assert.equal(pictures.length, 3);
  assert.equal(pictures[0]!.src, pictures[1]!.src, 'saved once');
  assert.deepEqual((await readUpload(pictures[0]!.src.split('/').pop()!))!.bytes, Buffer.from(photo));
  assert.match(notes.join(), /format that cannot be read was left out \(slide 1\)/);
  // The right half of the photo: blue only.
  const { Resvg } = await import('@resvg/resvg-js');
  const cut = (await readUpload(pictures[2]!.src.split('/').pop()!))!.bytes;
  const [r, , b] = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><image width="4" height="4" href="data:image/png;base64,${cut.toString('base64')}"/></svg>`).render().pixels;
  assert.ok(r! < 60 && b! > 200, `${r} ${b}`);
  assert.ok((await renderSlidePng(canvas, canvas.slides[0]!)).length > 1000);
});

test('tables and charts', async () => {
  const cell = (text: string, more = '') => `<a:tc ${more}><a:txBody><a:bodyPr/>${para(run(text))}</a:txBody><a:tcPr/></a:tc>`;
  const table = `<a:tbl><a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr><a:tblGrid><a:gridCol w="${cm(5)}"/><a:gridCol w="${cm(5)}"/></a:tblGrid><a:tr h="${cm(1)}">${cell('Kota')}${cell('Jumlah')}</a:tr><a:tr h="${cm(1)}">${cell('Bandung, kota kembang di Jawa Barat')}${cell('830')}</a:tr></a:tbl>`;
  const chart = (id: string) => `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${id}"/>`;
  const one = { name: 'A', labels: ['Jan', 'Feb'], values: [3, 5] };
  const { slides, notes } = await slidesOf(
    { tree: frame([2, 2, 10, 2], table) },
    {
      tree: frame([1, 1, 10, 8], chart('rId5')) + frame([12, 1, 10, 8], chart('rId6')) + frame([1, 10, 10, 8], chart('rId7')),
      files: {
        rId5: { type: 'chart', path: 'charts/chart1.xml', content: chartXml('barChart', '<c:barDir val="col"/>', [one]) },
        rId6: { type: 'chart', path: 'charts/chart2.xml', content: chartXml('barChart', '<c:barDir val="col"/><c:grouping val="clustered"/>', [one, { ...one, name: 'B', values: [1, -2] }]) },
        rId7: { type: 'chart', path: 'charts/chart3.xml', content: chartXml('scatterChart', '', [one]) },
      },
    },
  );
  const [header, long] = [textOf(slides[0]!, 'Kota'), textOf(slides[0]!, 'Bandung')];
  assert.deepEqual([header.bold, header.fill, long.bold], [true, '#FFFFFF', false]);
  assert.ok(long.text.includes('\n'), 'broken inside its cell');
  const fills = slides[0]!.filter((el) => el.type === 'rect').slice(2);
  assert.equal(fills.length, 4);
  assert.ok(fills[2]!.height > fills[0]!.height, 'the row grew with its text');

  const native = slides[1]!.find((el) => el.type === 'chart')!;
  assert.deepEqual([native.chartType, native.data], ['bar', [{ label: 'Jan', value: 3 }, { label: 'Feb', value: 5 }]]);
  const bars = slides[1]!.filter((el) => el.type === 'rect' && el.fill === '#FF7A45');
  assert.equal(bars.length, 3, 'two bars and the legend of series B');
  assert.deepEqual(notes, ['A chart of a kind that cannot be drawn was left out (slide 2).']);
});

test('backgrounds, transitions, hidden slides and other sizes', async () => {
  const file = await pptx(
    [
      { tree: '', attributes: 'show="0"' },
      { tree: '', bg: `<p:bg><p:bgPr>${solid('102030')}</p:bgPr></p:bg>`, after: '<p:transition advTm="7000"><p:push/></p:transition>' },
      { tree: '', attributes: 'showMasterSp="0"' },
    ],
    [9_144_000, 6_858_000],
  );
  const { canvas, notes } = await importPptx(file, 'Deck');
  assert.deepEqual([canvas.width, canvas.height, canvas.slides.length], [1200, 900, 2]);
  assert.deepEqual([canvas.slides[0]!.elements[0]!.fill, canvas.slides[0]!.transition, canvas.slides[0]!.duration], ['#102030', 'slide', 4]);
  assert.equal(isVideoDesign(canvas), false, 'a presentation, not a video');
  assert.equal(canvas.slides[1]!.elements.length, 1, 'without the shapes of the master');
  assert.deepEqual(notes, ['1 hidden slide was left out.']);
});

test('what is not a presentation is refused in words', async () => {
  for (const [bytes, says] of [
    [new TextEncoder().encode('hello'), /not a PowerPoint file/],
    [new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), /old PowerPoint file/],
  ] as const) {
    await assert.rejects(importPptx(bytes, 'x'), (err) => err instanceof PptxError && says.test(err.message));
  }
});

test('our own export comes back as it was', async () => {
  const designSystem = designSystemSchema.parse({ name: 'T', colors: { background: '#F3F5F8', text: '#0F1419', primary: '#2F6BFF', secondary: '#5B6775', accent: '#FFB020' } });
  const canvas = emptyCanvas('thumbnail', designSystem);
  canvas.slides = templatesFor(canvas).flatMap((t) => t.slides).slice(0, 8);
  const { canvas: back, notes } = await importPptx(new Uint8Array(await renderPptx(canvas, 'T')), 'T');
  assert.deepEqual(notes, []);
  assert.equal(back.slides.length, canvas.slides.length);
  const words = (elements: CanvasElement[]) => elements.filter((el) => el.type === 'text').flatMap((el) => (el.uppercase ? el.text.toUpperCase() : el.text).split(/\s+/)).sort();
  canvas.slides.forEach((slide, i) => {
    assert.deepEqual(words(back.slides[i]!.elements), words(slide.elements), `slide ${i + 1}`);
    for (const el of slide.elements.filter((e) => e.type === 'text')) {
      const same = back.slides[i]!.elements.find((e) => e.type === 'text' && e.text === (el.uppercase ? el.text.toUpperCase() : el.text));
      assert.ok(same, `"${el.text}" kept its lines`);
      near(same.y + same.height / 2, el.y + el.height / 2, 4, el.text);
      near(same.height, el.height, el.height * 0.12, el.text);
    }
  });
  for (const slide of back.slides) for (const el of slide.elements) elementInputSchema.parse(el);
});
