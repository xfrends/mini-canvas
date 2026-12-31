/** The Style part of Properties. */
import type { Locator } from '@playwright/test';
import { expect, test } from './app.ts';

const slide = (range: Locator, value: number) =>
  range.evaluate((input: HTMLInputElement, v) => {
    input.value = String(v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);

test('gradient, border and spacing', async ({ editor }) => {
  const { page } = editor;
  await editor.tab('elements');
  const card = await editor.add(page.locator('[data-add="rect"][data-preset="rounded"]'));
  const one = async (id: string) => (await editor.elements()).find((el) => el.id === id)!;
  await expect(page.locator('#style-to')).toBeHidden();
  await expect(page.locator('#style-letters'), 'only for text').toBeHidden();
  await page.getByLabel('Gradient').check();
  await expect.poll(async () => (await one(card.id)).fillTo?.toLowerCase(), 'a color of the design').toBe('#ffb020');
  await page.locator('#style-angle').selectOption('0');
  await expect.poll(async () => (await one(card.id)).fillAngle).toBe(0);
  await expect(page.locator('#canvas [data-fill]')).toHaveCount(1);
  await slide(page.locator('#style-border'), 6);
  await expect.poll(async () => (await one(card.id)).borderWidth).toBe(6);
  await expect(page.locator('#style-border-color')).toBeVisible();
  await page.getByLabel('Gradient').uncheck();
  await expect.poll(async () => (await one(card.id)).fillTo).toBe('');

  await editor.tab('text');
  const title = await editor.add(page.locator('[data-add="text"][data-preset="h4"]'));
  await expect(page.locator('#style-lines'), 'one line').toBeHidden();
  await slide(page.locator('#style-letters'), 20);
  await expect.poll(async () => (await one(title.id)).letterSpacing).toBe(0.2);
  await page.locator('#edit-text').fill('Baris satu\nBaris dua');
  await expect(page.locator('#style-lines')).toBeVisible();
  const size = page.locator('#tb-size');
  const before = await size.inputValue();
  await slide(page.locator('#style-lines'), 1.5);
  await expect.poll(async () => (await one(title.id)).lineSpacing).toBe(1.5);
  await expect(size, 'the letters keep their size').toHaveValue(before);
});
