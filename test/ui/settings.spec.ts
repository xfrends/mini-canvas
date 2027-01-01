/** The Settings page: the LLM API, and the keys for subtitles and stock photos. */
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

test('the LLM API: set up, offered in the Chat panel, and its key forgotten with its service', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto('/settings#llm');
  const form = page.locator('#llm-form');
  const save = form.getByRole('button', { name: 'Save LLM settings' });
  await expect(form.locator('.state')).toContainText('Off:');
  await expect(form.getByRole('button', { name: 'Test the saved settings' })).toBeDisabled();
  await expect(form.locator('[name=guests]')).not.toBeChecked();
  await expect(form.locator('[name=model]')).toHaveAttribute('placeholder', /^Default: claude-/);

  // Nothing listens there: no request leaves this computer.
  await form.locator('[name=service]').selectOption('compatible');
  await expect(form.locator('.guide:visible')).toHaveCount(1);
  await form.locator('[name=apiKey]').fill('kunci-uji-llm-2468');
  await form.locator('[name=model]').fill('acme/vision');
  await form.locator('[name=apiUrl]').fill('http://127.0.0.1:9/v1');
  await form.locator('[name=guests]').check();
  await save.click();
  await expect(form.locator('.state')).toContainText('key …2468');
  await expect(form.locator('[name=guests]')).toBeChecked();
  expect(await page.content()).not.toContain('kunci-uji');
  await form.getByRole('button', { name: 'Test the saved settings' }).click();
  await expect(form.locator('.note')).toHaveClass(/failed/, { timeout: 30_000 });
  await expect(page.locator('#agents .card.agent')).toHaveCount(3);

  const agents = await (await page.request.get('/api/agents')).json();
  expect(agents.find((agent: { id: string }) => agent.id === 'api')).toMatchObject({ label: 'API', available: true });

  await form.locator('[name=service]').selectOption('openai');
  await save.click();
  await expect(form.locator('.state')).toContainText('Off:');
  await expect(form.locator('[name=model]')).toHaveValue('');
});
