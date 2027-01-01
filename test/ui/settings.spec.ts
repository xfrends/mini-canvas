/** The Settings page: keys for subtitles and stock photos. */
import { expect, test } from './app.ts';

test('a stock photo key is saved, hinted at, kept and removed', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto('/settings#stock');
  const form = page.locator('#stock-form');
  const [pexels, unsplash] = [form.locator('fieldset').nth(0), form.locator('fieldset').nth(1)];
  await expect(pexels.locator('.state')).toHaveText('Off: No API key yet.');

  await form.locator('[name=pexelsKey]').fill('kunci-uji-pexels-4321');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(pexels.locator('.state')).toHaveText('Ready: key …4321.');
  await expect(unsplash.locator('.state')).toHaveText('Off: No API key yet.');
  expect(await page.content()).not.toContain('kunci-uji');

  // An empty field keeps the key.
  await form.locator('[name=unsplashKey]').fill('kunci-uji-unsplash-8765');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(unsplash.locator('.state')).toHaveText('Ready: key …8765.');
  await expect(pexels.locator('.state')).toHaveText('Ready: key …4321.');

  await pexels.getByRole('button', { name: 'Remove the stored key' }).click();
  await expect(pexels.locator('.state')).toHaveText('Off: No API key yet.');
  await unsplash.getByRole('button', { name: 'Remove the stored key' }).click();
  await expect(unsplash.locator('.state')).toHaveText('Off: No API key yet.');
});

test('the subtitle service: engine, key, and a refused address', async ({ page }) => {
  await page.goto('/settings#subtitles');
  const form = page.locator('#speech-form');
  const api = form.locator('fieldset[data-engine=api]');
  await form.locator('input[value=local]').check();
  await expect(api).toBeHidden();
  await form.locator('input[value=api]').check();
  await expect(api).toBeVisible();

  await form.locator('[name=transcribeKey]').fill('kunci-uji-suara-1357');
  await form.locator('[name=transcribeUrl]').fill('bukan alamat');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.locator('.note')).toHaveText('The service address must start with https://.');

  await form.locator('[name=transcribeUrl]').fill('');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(api.locator('.state')).toHaveText('Ready: key …1357.');
  await expect(form.locator('input[value=api]')).toBeChecked();
});
