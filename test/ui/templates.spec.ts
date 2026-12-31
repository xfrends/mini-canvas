/** The Templates tab. */
import { devices } from '@playwright/test';
import { expect, test } from './app.ts';

test('one slide, a whole set, and undo', async ({ editor }) => {
  const { page } = editor;
  const count = async () => (await editor.state()).slides.length;
  await editor.tab('templates');
  await expect(page.locator('.template')).toHaveCount(3);
  await page.getByRole('button', { name: 'Add slide 2 of Report' }).click();
  await expect.poll(async () => (await editor.elements()).some((el) => el.type === 'chart'), 'in place of the empty slide').toBe(true);
  expect(await count()).toBe(1);

  await page.getByRole('button', { name: 'Use all 5 slides of Tips' }).click();
  await expect.poll(count).toBe(6);
  await expect(page.locator('#slides [data-slide]')).toHaveCount(6);
  expect((await editor.state()).activeSlide).toBe(2);
  await page.locator('#stage').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+z');
  await expect.poll(count).toBe(1);
});

test('they follow the size of the design', async ({ editor }) => {
  const { page } = editor;
  await editor.tab('templates');
  const drawing = page.locator('.template-slide svg').first();
  await expect(drawing).toHaveAttribute('viewBox', '0 0 1200 675');
  await page.locator('#convert').click();
  await page.locator('#convert-dialog input[value="ig-feed"]').check();
  await page.locator('#convert-submit').click();
  await expect(drawing).toHaveAttribute('viewBox', '0 0 1080 1440');
});

test.describe('on a phone', () => {
  const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
  test.use(phone);
  test('the menu closes to show the new slide', async ({ film }) => {
    film.touch = true;
    await film.tab('templates');
    await film.page.getByRole('button', { name: 'Add slide 1 of Product' }).tap();
    await expect(film.page.locator('#side')).toBeHidden();
    await expect.poll(async () => (await film.elements()).some((el) => el.shape === 'star' && el.type === 'polygon')).toBe(true);
  });
});
