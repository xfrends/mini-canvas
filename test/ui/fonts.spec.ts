/** The canvas and the server draw text with the same fonts. */
import { readFile } from 'node:fs/promises';
import { renderSlidePng } from '../../src/lib/render-png.ts';
import { expect, test } from './app.ts';

test('a downloaded picture looks like the one the server draws, in every typeface', async ({ editor }) => {
  const { page } = editor;
  const requested: string[] = [];
  page.on('request', (request) => void (request.url().includes('.ttf') && requested.push(request.url())));
  const looks = (['sans', 'serif', 'mono'] as const).flatMap((fontFamily) => [
    { fontFamily, bold: true, italic: false },
    { fontFamily, bold: false, italic: false },
    { fontFamily, bold: false, italic: true },
  ]);
  const elements = looks.map((look, i) => ({ id: `t${i}`, type: 'text', text: 'Harga Rp455 juta, naik!', x: 60, y: 20 + i * 70, width: 1000, height: 60, fill: '#0F1419', ...look }));
  // One that is too long for its box: how much it is squeezed depends on the widths of the letters.
  elements.push({ ...elements[0]!, id: 'long', y: 600, width: 300 });
  const res = await page.request.post('/api/canvas', { data: { action: 'add_elements', elements }, headers: { origin: new URL(page.url()).origin } });
  expect(res.ok(), await res.text()).toBe(true);
  await expect(page.locator('.layer')).toHaveCount(11);

  await expect.poll(() => new Set(requested.map((url) => url.split('/').at(-1)!.split('.')[0])).size, 'only the fonts in use are fetched').toBe(9);
  await expect(page.locator('#canvas text[textLength]'), 'only the long one is squeezed').toHaveCount(1);

  await page.locator('#share').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
  const state = await editor.state();
  const pictures = [await readFile((await download.path())!), await renderSlidePng(state, state.slides[0]!)].map((png) => `data:image/png;base64,${png.toString('base64')}`);
  // Where each line of text begins and ends. (The two smooth thin letters differently, so pixels are not compared.)
  const [browser, server] = await page.evaluate(async (sources) => {
    const [a, b] = await Promise.all(
      sources.map(async (src) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = [image.width, image.height];
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        return Array.from({ length: 9 }, (_, line) => {
          const { data } = context.getImageData(0, 20 + line * 70, image.width, 60);
          const inked: number[] = [];
          for (let p = 0; p < data.length; p += 4) if (data[p]! < 128) inked.push((p / 4) % image.width);
          return [inked.reduce((x, y) => Math.min(x, y)), inked.reduce((x, y) => Math.max(x, y))];
        });
      }),
    );
    return [a!, b!];
  }, pictures);
  browser!.forEach((edges, line) => edges.forEach((x, i) => expect(Math.abs(x - server![line]![i]!), `line ${line}: ${edges} and ${server![line]}`).toBeLessThanOrEqual(2)));
});
