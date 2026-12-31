/** Groups and replacing a picture on a phone, by touch. */
import { devices } from '@playwright/test';
import { expect, test } from './app.ts';

const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
test.use(phone);

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('a group is made, picked, moved and opened by tapping; a picture is replaced', async ({ editor }) => {
  const { page } = editor;
  editor.touch = true;
  const rect = (id: string, x: number, y: number, width: number, height: number) => ({ id, type: 'rect', x, y, width, height, fill: '#2F6BFF' });
  const res = await page.request.post('/api/canvas', { data: { action: 'add_elements', elements: [rect('a', 100, 100, 300, 200), { ...rect('b', 500, 130, 250, 120), type: 'text', text: 'Halo' }] }, headers: { origin: new URL(page.url()).origin } });
  expect(res.ok()).toBe(true);
  await expect(page.locator('.layer')).toHaveCount(3);
  await page.locator('#side-close').tap();
  const tap = async (x: number, y: number) => page.touchscreen.tap(...(await editor.onScreen([x, y])));
  const own = async () => (await editor.elements()).slice(1);
  const count = page.locator('#tb-count');

  await tap(200, 200);
  await page.locator('#edit-more').tap();
  await tap(600, 190);
  await page.locator('#tb-group').tap();
  await expect(count).toHaveText('Group of 2');
  await tap(900, 600);
  await expect(count).toBeHidden();
  await tap(200, 200);
  await expect(count, 'one tap picks all of it').toHaveText('Group of 2');
  await page.screenshot({ path: process.env.SHOT ? `${process.env.SHOT}/ph1.png` : test.info().outputPath('group.png') });
  await editor.drag([200, 200], [300, 400]);
  await expect.poll(async () => (await own()).map((el) => el.y > 250)).toEqual([true, true]);

  const at = (await own())[0]!;
  const middle = [at.x + 60, at.y + 100] as const;
  await tap(...middle);
  await tap(...middle);
  await expect(count, 'two taps pick one of it').toBeHidden();
  await expect(page.locator('.layer[aria-current]')).toHaveCount(1);

  await page.locator('#layers-toggle').tap();
  await page.locator('#prop-picture').tap();
  await expect(page.locator('#upload-replace')).toBeVisible();
  await page.screenshot({ path: process.env.SHOT ? `${process.env.SHOT}/ph2.png` : test.info().outputPath('replace.png') });
  await page.locator('#upload-input').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PIXEL });
  await expect.poll(async () => (await own())[0]!.type).toBe('image');
  await expect(page.locator('#side'), 'the menu makes room for the canvas').toBeHidden();
  const now = (await own())[0]!;
  expect([now.x, now.y, now.width, now.height]).toEqual([at.x, at.y, at.width, at.height]);
});
