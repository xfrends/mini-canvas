/** Turning an element with its round handle, and working on it while it is turned. */
import { devices } from '@playwright/test';
import { expect, test, type Editor } from './app.ts';

/** Take the round handle and pull it to an angle (degrees clockwise) around the middle of the element. */
async function turnTo(editor: Editor, id: string, degrees: number, steps = false): Promise<void> {
  const { page } = editor;
  const el = (await editor.elements()).find((o) => o.id === id)!;
  const [cx, cy] = [el.x + el.width / 2, el.y + el.height / 2];
  const handle = await page.locator('[data-turn-handle]').evaluate((node) => [Number(node.getAttribute('cx')), Number(node.getAttribute('cy'))] as [number, number]);
  // It is under the element, which is 90 degrees on from its right side.
  const angle = ((90 + degrees) * Math.PI) / 180;
  const to: [number, number] = [cx + Math.cos(angle) * 200, cy + Math.sin(angle) * 200];
  if (steps) await page.keyboard.down('Shift');
  await editor.drag(handle, to);
  if (steps) await page.keyboard.up('Shift');
}
const one = async (editor: Editor, id: string) => (await editor.elements()).find((o) => o.id === id)!;
const addCard = async (editor: Editor) => {
  await editor.tab('elements');
  return editor.add(editor.page.locator('[data-add="rect"]:not([data-preset])'));
};

test('the round handle turns an element; it sticks to eighths, and goes in steps with Shift', async ({ editor }) => {
  const { page } = editor;
  const { id } = await addCard(editor);
  await turnTo(editor, id, 30);
  await expect.poll(async () => Math.abs((await one(editor, id)).rotation! - 30)).toBeLessThanOrEqual(1);
  await expect(page.locator('#prop-turn')).toHaveValue(String((await one(editor, id)).rotation));
  await page.waitForTimeout(400); // saves close together are one undo step
  await page.locator('#undo').click();
  await expect(page.locator('#prop-turn')).toHaveValue('0');
  await turnTo(editor, id, 43);
  await expect.poll(async () => (await one(editor, id)).rotation).toBe(45);
  await page.locator('#prop-turn').fill('0');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await one(editor, id)).rotation).toBe(0);
  await turnTo(editor, id, 64, true);
  await expect.poll(async () => (await one(editor, id)).rotation).toBe(60);
});

test('a turned element is picked, moved and resized where it is seen', async ({ editor }) => {
  const { page } = editor;
  const card = await addCard(editor); // 360 x 135, in the middle of 1200 x 675
  await page.locator('#prop-turn').fill('90');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await one(editor, card.id)).rotation).toBe(90);
  const [cx, cy] = [card.x + card.width / 2, card.y + card.height / 2];

  await page.mouse.click(...(await editor.onScreen([cx + 150, cy])));
  const row = page.locator(`.layer[data-id="${card.id}"]`);
  await expect(row, 'beside it, where its box is').not.toHaveAttribute('aria-current', 'true');
  await page.mouse.click(...(await editor.onScreen([cx, cy - 150])));
  await expect(row, 'on its upper part').toHaveAttribute('aria-current', 'true');

  // Its right side is below now: pulling it down makes it wider, and its upper end stays.
  await editor.drag([cx, cy + card.width / 2], [cx, cy + card.width / 2 + 60]);
  await expect.poll(async () => Math.abs((await one(editor, card.id)).width - card.width - 60)).toBeLessThanOrEqual(3);
  const wider = await one(editor, card.id);
  expect(wider.height).toBe(card.height);
  expect(Math.abs(wider.y + wider.height / 2 - wider.width / 2 - (cy - card.width / 2)), 'the other end').toBeLessThanOrEqual(2);

  // To the left edge, where it sticks although its box is then partly off the canvas.
  await editor.drag([cx, cy], [card.height / 2 + 4, cy]);
  await expect.poll(async () => { const el = await one(editor, card.id); return Math.abs(el.x + el.width / 2 - el.height / 2); }).toBeLessThanOrEqual(1);
  expect((await one(editor, card.id)).x).toBeLessThan(0);

  // Upright again it is put back on the canvas.
  await page.waitForTimeout(400);
  await page.locator('#prop-turn').fill('0');
  await page.keyboard.press('Enter');
  await expect.poll(async () => { const { x, rotation } = await one(editor, card.id); return [x, rotation]; }).toEqual([0, 0]);
});

test.describe('on a phone', () => {
  const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
  test.use(phone);

  test('a finger turns an element', async ({ editor }) => {
    editor.touch = true;
    const { id } = await addCard(editor);
    await editor.page.locator('#side-close').tap();
    await turnTo(editor, id, 90);
    await expect.poll(async () => (await one(editor, id)).rotation).toBe(90);
  });
});
