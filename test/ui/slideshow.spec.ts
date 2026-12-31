/** A PowerPoint file, from the start page to the slideshow behind its share link. */
import { devices, type Page } from '@playwright/test';
import { para, pptx, run, shape } from '../pptx-file.ts';
import { expect, test } from './app.ts';

const deck = () =>
  pptx(['Satu', 'Dua', 'Tiga', 'Empat'].map((title, i) => ({ tree: shape({ ph: 'type="title"', body: para(run(title)) }), ...(i === 1 ? { after: '<p:transition><p:fade/></p:transition>' } : {}), ...(i === 3 ? { attributes: 'show="0"' } : {}) })));

/** Import the deck in a new project and turn on its link; returns the address. */
async function share(page: Page): Promise<string> {
  await page.goto('/');
  await page.locator('[data-do="new-project"]:visible').first().click();
  await page.locator('#name-input').fill('Impor');
  await page.locator('#name-save').click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import PowerPoint' }).click();
  await (await chooser).setFiles({ name: 'Rapat bulanan.pptx', mimeType: 'application/octet-stream', buffer: Buffer.from(await deck()) });
  const dialog = page.locator('#import-dialog');
  await expect(dialog).toContainText('3 slides imported');
  await expect(dialog).toContainText('1 hidden slide was left out.');
  await dialog.getByRole('link', { name: 'Open the slides' }).click();
  await expect(page.locator('#topbar-title')).toHaveText('Rapat bulanan');
  await expect(page.locator('#slides [data-slide]')).toHaveCount(3);
  await expect(page.locator('#canvas')).toContainText('Satu');
  await expect(page.locator('body'), 'the slide editor, though a slide has a transition').toHaveAttribute('data-mode', 'slides');
  return page.evaluate(async () => ((await (await fetch('/api/share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"enabled":true}' })).json()) as { url: string }).url);
}

const shows = async (page: Page, n: number) => {
  await expect(page.locator(`#stage .slide[src*="/${n}.png"]`)).toHaveCount(1);
  await expect(page.locator('#stage .slide'), 'the one before is gone').toHaveCount(1);
  await expect(page.locator('#pick')).toHaveValue(String(n));
};

test('a PowerPoint file is imported and shown as a slideshow', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const url = await share(page);
  await page.locator('#share').click();
  await expect(page.locator('#share-open')).toHaveAttribute('href', url);

  await page.goto(url);
  await expect(page).toHaveTitle('Rapat bulanan');
  await shows(page, 1);
  const picture = page.locator('#stage .slide');
  expect(await picture.evaluate((img: HTMLImageElement) => img.naturalWidth), 'sharp on a large screen').toBe(1920);
  expect(await picture.boundingBox()).toEqual({ x: 0, y: 0, width: 1600, height: 1000 });

  await page.keyboard.press('ArrowRight');
  await shows(page, 2);
  expect(new URL(page.url()).hash).toBe('#2');
  await page.locator('#stage').click();
  await shows(page, 3);
  await page.keyboard.press(' '); // there is no slide after the last one
  await shows(page, 3);
  await page.keyboard.press('Home');
  await shows(page, 1);
  await page.keyboard.press('3');
  await page.keyboard.press('Enter');
  await shows(page, 3);
  await page.locator('#prev').click();
  await shows(page, 2);
  await page.locator('#pick').selectOption('1');
  await shows(page, 1);

  await page.keyboard.press('b');
  await expect(page.locator('#cover')).toBeVisible();
  await page.keyboard.press('b');
  await expect(page.locator('#cover')).toBeHidden();
  await page.keyboard.press('f');
  await expect(page.locator('#full')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('f');
  await page.locator('#auto').selectOption('2');
  await shows(page, 2);

  await page.goto('about:blank');
  await page.goto(`${url}#3`);
  await shows(page, 3);
  await page.getByRole('link', { name: 'All slides' }).click();
  await expect(page.getByRole('link', { name: 'Download PNG' })).toHaveCount(3);
  await page.getByRole('link', { name: 'Slideshow' }).click();
  await shows(page, 1);
  expect(errors).toEqual([]);
});

test('a file that is not a presentation is refused in words', async ({ page }) => {
  await page.goto('/');
  await page.locator('[data-do="new-project"]:visible').first().click();
  await page.locator('#name-input').fill('Salah');
  await page.locator('#name-save').click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import PowerPoint' }).click();
  await (await chooser).setFiles({ name: 'x.pptx', mimeType: 'application/octet-stream', buffer: Buffer.from('hello') });
  await expect(page.locator('#import-dialog')).toContainText('This is not a PowerPoint file');
  await page.locator('#import-close').click();
  await expect(page.locator('#import-dialog')).toBeHidden();
});

test.describe('on a phone', () => {
  const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
  test.use(phone);

  test('a swipe or a tap turns the slide', async ({ page }) => {
    await page.goto(await share(page));
    await shows(page, 1);
    const { width, height } = page.viewportSize()!;
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (from: number, to: number) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y: height / 2 }] });
      for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + ((to - from) * i) / 6, y: height / 2 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await swipe(width * 0.8, width * 0.2);
    await shows(page, 2);
    await page.touchscreen.tap(width * 0.8, height / 2);
    await shows(page, 3);
    await swipe(width * 0.2, width * 0.8);
    await shows(page, 2);
    await page.touchscreen.tap(width * 0.1, height / 2);
    await shows(page, 1);
  });
});
