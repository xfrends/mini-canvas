/** Groups, replacing a picture, and saving a template. */
import { expect, test } from './app.ts';
import type { Editor } from './app.ts';

const post = async (editor: Editor, body: unknown) => {
  const res = await editor.page.request.post('/api/canvas', { data: body, headers: { origin: new URL(editor.page.url()).origin } });
  expect(res.ok(), await res.text()).toBe(true);
};
async function cards(editor: Editor): Promise<void> {
  const rect = (id: string, x: number, y: number, width: number, height: number) => ({ id, type: 'rect', x, y, width, height, fill: '#2F6BFF' });
  await post(editor, { action: 'add_elements', elements: [rect('a', 100, 100, 200, 100), { ...rect('b', 140, 130, 120, 40), type: 'text', text: 'Halo', fill: '#FFFFFF' }, rect('c', 800, 130, 100, 140)] });
  await expect(editor.page.locator('.layer')).toHaveCount(4);
}
const own = async (editor: Editor) => (await editor.elements()).slice(1);
const click = async (editor: Editor, x: number, y: number) => editor.page.mouse.click(...(await editor.onScreen([x, y])));

test('a group is picked, resized, turned and copied as one; a double click picks one of it', async ({ editor }) => {
  const { page } = editor;
  await cards(editor);
  const count = page.locator('#tb-count');
  const current = page.locator('.layer[aria-current]');
  await editor.drag([60, 60], [350, 250]);
  await expect(count).toHaveText('2 selected');
  await page.keyboard.press('Control+g');
  await expect(count).toHaveText('Group of 2');
  await page.keyboard.press('Escape');
  await click(editor, 110, 190);
  await expect(count, 'a click picks all of it').toHaveText('Group of 2');

  await editor.drag([300, 200], [500, 300]);
  await expect.poll(async () => (await own(editor)).slice(0, 2).map((el) => [el.x, el.y, el.width, el.height].map((v) => Math.round(v / 10)))).toEqual([[10, 10, 40, 20], [18, 16, 24, 8]]);
  const handle = page.locator('[data-turn-handle]');
  const at = await handle.evaluate((node) => [Number(node.getAttribute('cx')), Number(node.getAttribute('cy'))] as [number, number]);
  await editor.drag(at, [60, 200]); // from under it to its left: a quarter turn
  await expect.poll(async () => (await own(editor)).map((el) => el.rotation ?? 0)).toEqual([90, 90, 0]);

  await page.keyboard.press('Control+d');
  await expect.poll(async () => (await own(editor)).length).toBe(5);
  await expect(count, 'the copy is a group too').toHaveText('Group of 2');
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await own(editor)).length).toBe(3);

  const middle = await editor.onScreen([300, 200]);
  await page.mouse.dblclick(...middle);
  await expect(current).toHaveCount(1);
  await expect(page.locator('#edit-text'), 'its words can be changed right away').toBeFocused();
  await page.keyboard.press('Escape');
  await click(editor, 850, 200);
  await click(editor, 300, 200);
  await page.locator('#tb-group').click();
  await expect(count, 'taken apart').toHaveText('2 selected');
  await expect.poll(async () => (await own(editor)).map((el) => el.group ?? '')).toEqual(['', '', '']);
});

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('a picture takes the place of a panel, and of another picture', async ({ editor }) => {
  const { page } = editor;
  await cards(editor);
  await click(editor, 850, 200);
  const note = page.locator('#upload-replace');
  await page.locator('#prop-picture').click();
  await expect(note).toBeVisible();
  await page.locator('#upload-input').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PIXEL });
  const c = async () => (await own(editor))[2]!;
  await expect.poll(async () => (await c()).type, 'an uploaded one is used at once').toBe('image');
  await expect(note).toBeHidden();
  const { src, x, y, width, height } = await c();
  expect([x, y, width, height]).toEqual([800, 130, 100, 140]);

  await page.locator('#upload-input').setInputFiles({ name: 'b.png', mimeType: 'image/png', buffer: PIXEL });
  await expect(page.locator('.upload-thumb')).toHaveCount(2);
  await expect(page.locator('#prop-picture')).toHaveText('Replace picture…');
  await page.locator('#prop-picture').click();
  await expect(note).toBeVisible();
  await page.locator(`.upload-thumb:not(:has(img[src="${src}"]))`).click();
  await expect.poll(async () => (await c()).src).not.toBe(src);
  expect((await own(editor)).length).toBe(3);

  await page.locator('#prop-picture').click();
  await page.locator('#upload-replace-cancel').click();
  await expect(note).toBeHidden();
});

test('a design is saved as a template, used, renamed and deleted', async ({ editor }) => {
  const { page } = editor;
  await cards(editor);
  await editor.tab('templates');
  const answers = ['Kartu saya', 'Kartu baru'];
  page.on('dialog', (dialog) => void dialog.accept(dialog.type() === 'prompt' ? answers.shift() : undefined));
  await page.locator('#template-save').click();
  const mine = page.locator('#template-own-list .template');
  await expect(mine).toHaveCount(1);
  await mine.getByRole('button', { name: 'Add slide 1 of Kartu saya' }).click();
  await expect.poll(async () => (await editor.state()).slides.length).toBe(2);
  expect((await own(editor)).map((el) => el.type)).toEqual(['rect', 'text', 'rect']);

  await mine.getByRole('button', { name: 'Rename or delete' }).click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  await expect(mine.locator('h3')).toHaveText('Kartu baru');
  await mine.getByRole('button', { name: 'Rename or delete' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.locator('#template-own')).toBeHidden();
});
