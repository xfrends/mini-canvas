/** The order of the slides: dragging in the strip and the timeline, duplicating, and the menu. */
import { devices, type Locator } from '@playwright/test';
import { type Editor, expect, test } from './app.ts';

const order = async (editor: Editor) => (await editor.state()).slides.map((slide) => slide.id);

/** Two more slides; returns the ids of all three. */
async function three(editor: Editor, add: string): Promise<string[]> {
  for (const count of [2, 3]) {
    await editor.page.locator(add).click();
    await expect.poll(async () => (await order(editor)).length).toBe(count);
  }
  await expect(editor.page.locator('[data-slide]:visible')).toHaveCount(3);
  return order(editor);
}

const middle = async (item: Locator) => {
  const box = (await item.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width };
};

/** Press `item` and pull it to just past the middle of `target`; it is not let go yet. */
async function pull(editor: Editor, item: Locator, target: Locator, past: number): Promise<void> {
  const [from, to] = [await middle(item), await middle(target)];
  await editor.page.mouse.move(from.x, from.y);
  await editor.page.mouse.down();
  await editor.page.mouse.move(to.x + past, to.y, { steps: 6 });
}

test('dragging a thumbnail moves the slide; the open one stays open', async ({ editor }) => {
  const { page } = editor;
  const [a, b, c] = await three(editor, '.slide-add');
  const items = page.locator('#slides [data-slide]');
  await pull(editor, items.nth(0), items.nth(1), 15);
  await expect(page.locator('.drop-line')).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => order(editor)).toEqual([b, a, c]);
  expect((await editor.state()).activeSlide, 'letting go does not open a slide').toBe(3);
  await expect(page.locator('.drop-line')).toHaveCount(0);

  await pull(editor, items.nth(2), items.nth(0), -15);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await items.nth(1).locator('.slide-thumb').click();
  await expect.poll(async () => (await editor.state()).activeSlide, 'a click still opens a slide').toBe(2);
  expect(await order(editor), 'Esc puts it back').toEqual([b, a, c]);
});

test('duplicate with the button, move and delete with the menu', async ({ editor }) => {
  const { page } = editor;
  const [a, b, c] = await three(editor, '.slide-add');
  const items = page.locator('#slides [data-slide]');
  await items.nth(0).hover();
  await items.nth(0).locator('.slide-copy').click();
  await expect.poll(async () => (await order(editor)).length).toBe(4);
  const copy = (await order(editor))[1]!;
  expect(await order(editor)).toEqual([a, copy, b, c]);
  await expect(items).toHaveCount(4);

  await items.nth(3).click({ button: 'right' });
  await expect(page.locator('#ctx-menu').getByText('Move right')).toBeVisible();
  await page.locator('#ctx-menu').getByText('Move left').click();
  await expect.poll(() => order(editor)).toEqual([a, copy, c, b]);
  page.once('dialog', (dialog) => void dialog.accept());
  await items.nth(1).click({ button: 'right' });
  await page.locator('#ctx-menu').getByText('Delete slide').click();
  await expect.poll(() => order(editor)).toEqual([a, c, b]);
});

test('scenes are moved and duplicated in the timeline', async ({ film }) => {
  const { page } = film;
  const [a, b, c] = await three(film, '.tl-scene-add');
  const scenes = page.locator('#tl-scenes [data-slide]');
  await pull(film, scenes.nth(0), scenes.nth(2), 30);
  await page.mouse.up();
  await expect.poll(() => order(film)).toEqual([b, c, a]);
  await page.locator('.tl-scene-copy').click(); // of the open scene, c
  await expect.poll(async () => (await order(film)).length).toBe(4);
  expect((await order(film)).filter((_, i) => i !== 2)).toEqual([b, c, a]);
});

test.describe('on a phone', () => {
  const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
  test.use(phone);

  test('holding a slide opens its menu', async ({ editor }) => {
    const { page } = editor;
    editor.touch = true;
    await page.locator('#side-close').tap();
    const [a, b, c] = await three(editor, '.slide-add');
    const at = await middle(page.locator('#slides [data-slide]').nth(1));
    await editor.fingers([[[at.x, at.y], [at.x, at.y]]], 700);
    await page.locator('#ctx-menu').getByText('Move left').tap();
    await expect.poll(() => order(editor)).toEqual([b, a, c]);
  });
});
