/** Several elements at once: selecting, moving, lining up, copying; and the guides while dragging. */
import { devices } from '@playwright/test';
import type { CanvasElement } from '../../src/lib/canvas.ts';
import { type Editor, expect, test } from './app.ts';

/** Three boxes on the slide: a (100, 100), b (400, 160) and c (800, 130), and a line from a to b. */
async function boxes(editor: Editor): Promise<void> {
  const rect = (id: string, x: number, y: number, width: number, height: number) => ({ id, type: 'rect', x, y, width, height, fill: '#2F6BFF' });
  const elements = [rect('a', 100, 100, 200, 100), rect('b', 400, 160, 120, 60), rect('c', 800, 130, 100, 140), { id: 'l', type: 'connector', x: 0, y: 0, width: 1, height: 1, from: 'a', to: 'b', fill: '#0F1419' }];
  const res = await editor.page.request.post('/api/canvas', { data: { action: 'add_elements', elements }, headers: { origin: new URL(editor.page.url()).origin } });
  expect(res.ok(), await res.text()).toBe(true);
  await expect(editor.page.locator('.layer')).toHaveCount(5);
}
/** Leaves the chat, where a new design starts, so that keys go to the canvas. */
const leaveChat = (editor: Editor) => clickAt(editor, 1100, 600);
const rects = async (editor: Editor): Promise<CanvasElement[]> => (await editor.elements()).filter((el) => el.type === 'rect' && el.width < 1000);
const corners = async (editor: Editor) => (await rects(editor)).map((el) => [el.x, el.y]);
const START = [[100, 100], [400, 160], [800, 130]];

const clickAt = async (editor: Editor, x: number, y: number, modifier?: 'Shift') => {
  const at = await editor.onScreen([x, y]);
  if (modifier) await editor.page.keyboard.down(modifier);
  await editor.page.mouse.click(...at);
  if (modifier) await editor.page.keyboard.up(modifier);
};

test('Shift+click selects several; they move together, in one undo step', async ({ editor }) => {
  const { page } = editor;
  await boxes(editor);
  const count = page.locator('#tb-count');
  await clickAt(editor, 150, 120);
  await clickAt(editor, 450, 190, 'Shift');
  await expect(count).toHaveText('2 selected');

  await page.keyboard.down('Control'); // no guides: exactly where the pointer goes
  await editor.drag([450, 190], [500, 390]);
  await page.keyboard.up('Control');
  const near = (wanted: number[][]) => expect.poll(async () => Math.max(...(await corners(editor)).flatMap((at, i) => at.map((v, j) => Math.abs(v - wanted[i]![j]!))))).toBeLessThanOrEqual(3);
  await near([[150, 300], [450, 360], [800, 130]]);
  await expect(count, 'still selected').toHaveText('2 selected');
  await page.locator('#undo').click();
  await near(START);

  await clickAt(editor, 450, 190);
  await expect(count, 'a plain click selects only that one').toBeHidden();
  await clickAt(editor, 450, 190, 'Shift');
  await expect(page.locator('.layer[aria-current]'), 'Shift+click takes it out again').toHaveCount(0);
});

test('a box over an empty part selects what it touches; Ctrl+A everything', async ({ editor }) => {
  const { page } = editor;
  await boxes(editor);
  await editor.drag([60, 60], [450, 300]);
  await expect(page.locator('#tb-count')).toHaveText('2 selected');
  await expect(page.locator('.layer[aria-current]')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(page.locator('#tb-count')).toBeHidden();
  await page.keyboard.press('Control+a');
  await expect(page.locator('#tb-count'), 'without the background and the line').toHaveText('3 selected');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => corners(editor)).toEqual(START.map(([x, y]) => [x! + 1, y]));
});

test('lining up, copying, locking and deleting several', async ({ editor }) => {
  const { page } = editor;
  await boxes(editor);
  await leaveChat(editor);
  await page.keyboard.press('Control+a');
  await page.locator('[data-arrange="top"]').click();
  await expect.poll(async () => (await corners(editor)).map(([, y]) => y)).toEqual([100, 100, 100]);
  await page.locator('[data-arrange="spread-x"]').click();
  await expect.poll(async () => (await corners(editor)).map(([x]) => x)).toEqual([100, 490, 800]);

  await page.keyboard.press('Control+d');
  await expect.poll(async () => (await rects(editor)).length).toBe(6);
  const lines = (await editor.elements()).filter((el) => el.type === 'connector');
  expect(lines.length, 'the line between two of them is copied too').toBe(2);
  expect(lines[1]!.from).not.toBe(lines[0]!.from);
  await expect(page.locator('#tb-count'), 'the copies are selected').toHaveText('3 selected');

  await page.locator('#edit-lock').click();
  await expect.poll(async () => (await rects(editor)).map((el) => Boolean(el.locked))).toEqual([false, false, false, true, true, true]);
  await expect(page.locator('#edit-delete')).toBeDisabled();
  await page.locator('#edit-lock').click();
  await expect(page.locator('#edit-delete')).toBeEnabled();
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await editor.elements()).length).toBe(5);
});

test('copied elements can be pasted on another slide', async ({ editor }) => {
  const { page } = editor;
  await boxes(editor);
  await leaveChat(editor);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  await page.locator('.slide-add').click();
  await expect.poll(async () => (await editor.state()).activeSlide).toBe(2);
  await expect(page.locator('.layer')).toHaveCount(1);
  await page.keyboard.press('Control+v');
  await expect.poll(() => corners(editor), 'at the same place').toEqual(START);
});

test('a dragged element sticks to others and shows a guide; with Ctrl it does not', async ({ editor }) => {
  const { page } = editor;
  await boxes(editor);
  const from = await editor.onScreen([450, 190]);
  const to = await editor.onScreen([155, 390]); // 5 px right of the left edge of a
  const guides = page.locator('#canvas [data-guide="x"]');
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 5 });
  await expect(guides).toHaveCount(1);
  await page.keyboard.down('Control');
  await page.mouse.move(to[0] + 1, to[1]);
  await expect(guides).toHaveCount(0);
  await page.keyboard.up('Control');
  await page.mouse.move(...to);
  await page.mouse.up();
  await expect.poll(async () => (await corners(editor))[1]![0]).toBe(100);
  await expect(guides, 'gone when it is let go').toHaveCount(0);
});

test.describe('on a phone', () => {
  const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
  test.use(phone);

  test('"Select more" adds elements by tapping', async ({ editor }) => {
    const { page } = editor;
    editor.touch = true;
    await boxes(editor);
    await page.locator('#side-close').tap();
    const tap = async (x: number, y: number) => page.touchscreen.tap(...(await editor.onScreen([x, y])));
    await tap(200, 150);
    await page.locator('#edit-more').tap();
    await tap(460, 190);
    await tap(850, 200);
    await expect(page.locator('#tb-count')).toHaveText('3 selected');
    await tap(850, 200);
    await expect(page.locator('#tb-count')).toHaveText('2 selected');
    await editor.drag([200, 150], [300, 450]);
    await expect.poll(async () => (await corners(editor)).map(([, y]) => y! > 200)).toEqual([true, true, false]);
    // Lines that do not fit are reached by swiping the toolbar, not by a wider page.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  });
});
