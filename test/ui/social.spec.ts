/** Share > Post to social media: the dialog, with the answers of the server made up here. */
import type { Page } from '@playwright/test';
import { expect, test } from './app.ts';

const platform = (id: string, label: string, more: object = {}) => ({ platform: id, label, caption_limit: 2200, username: id === 'threads' ? null : 'kopisenja', ready: true, reason: null, images: 20, ...more });
const account = {
  brand: { name: 'Kopi Senja' },
  subscription: { active: true },
  accounts_url: 'https://app.example/brands/b1',
  platforms: [
    platform('instagram', 'Instagram'),
    platform('threads', 'Threads', { caption_limit: 20 }),
    platform('tiktok', 'TikTok', { privacy_levels: [{ value: 'PUBLIC_TO_EVERYONE', label: 'Everyone' }] }),
    platform('linkedin', 'LinkedIn', { ready: false, reason: 'Belum terhubung.' }),
    platform('youtube', 'YouTube', { images: 0 }),
  ],
};

/** Stand in for the server; returns what was posted. */
async function pretend(page: Page, connected: boolean, video = false): Promise<Record<string, any>[]> {
  const posted: Record<string, any>[] = [];
  const view = (on: boolean) => ({ connected: on, service: 'https://app.example', offer: 'https://app.example/apps/mini-canvas', job: null, design: { id: 's1234567', title: 'Seduh kopi', video, pictures: 1, seconds: 65, width: 1200, height: 675 }, ...(on && { account }) });
  await page.route('**/api/social', async (route) => {
    const body = route.request().postDataJSON() as { token?: string; disconnect?: boolean } | null;
    if (body?.token === 'salah') return route.fulfill({ status: 400, json: { error: 'This is not a KontenRutin token.' } });
    if (body) connected = !body.disconnect;
    return route.fulfill({ json: view(connected) });
  });
  await page.route('**/api/social/posts**', (route) => {
    const base = { id: 'k1', designId: 's1234567', progress: 0.5 };
    if (route.request().method() === 'POST') {
      posted.push(route.request().postDataJSON());
      return route.fulfill({ status: 202, json: { job: { ...base, status: 'uploading' } } });
    }
    const targets = Object.keys(posted.at(-1)!.captions).map((id) => ({ platform: id, label: id, status: id === 'tiktok' ? 'failed' : 'published', url: id === 'tiktok' ? null : 'https://social.example/1', error: id === 'tiktok' ? 'Ditolak TikTok.' : null }));
    return route.fulfill({ json: { job: { ...base, status: 'done', post: { id: 'p1', status: 'partial', url: 'https://app.example/social/p1', platforms: targets } } } });
  });
  await page.locator('#share').click();
  await page.locator('#post-social').click();
  return posted;
}

test('connect with a token, and disconnect', async ({ page, editor }) => {
  expect(await editor.elements()).toBeTruthy();
  page.on('dialog', (dialog) => dialog.accept());
  await pretend(page, false);
  const dialog = page.locator('#post-dialog');
  await expect(dialog.getByRole('link', { name: 'KontenRutin' })).toHaveAttribute('href', 'https://app.example/apps/mini-canvas');
  await dialog.locator('#post-token').fill('salah');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('This is not a KontenRutin token.');
  await dialog.locator('#post-token').fill('kr_benar');
  await page.keyboard.press('Enter');
  await expect(dialog.locator('#post-brand')).toHaveText('Kopi Senja');
  await expect(dialog.locator('#post-token')).toHaveValue('');
  await dialog.getByRole('button', { name: 'Disconnect' }).click();
  await expect(dialog.locator('#post-connect')).toBeVisible();
});

test('a picture: asks what is missing, then posts and shows how each platform went', async ({ page, editor }) => {
  expect(await editor.elements()).toBeTruthy();
  const posted = await pretend(page, true);
  const dialog = page.locator('#post-dialog');
  const send = dialog.getByRole('button', { name: 'Post now' });
  const alert = dialog.getByRole('alert');
  await expect(dialog.getByLabel('LinkedIn')).toBeDisabled();
  await expect(dialog.getByLabel('YouTube')).toBeDisabled();
  await send.click();
  await expect(alert).toHaveText('Choose at least one platform.');
  for (const name of ['Instagram', 'Threads', 'TikTok']) await dialog.getByLabel(name).check();
  await dialog.locator('#post-captions textarea').fill('Lebih dari dua puluh huruf');
  await expect(dialog.locator('#post-captions .over')).toHaveText('26 / 20');
  await send.click();
  await expect(alert).toContainText('too long for Threads');
  await dialog.getByLabel('A different caption for each platform').check();
  await dialog.getByLabel('Caption for Threads').fill('Singkat');
  await send.click();
  await expect(alert).toHaveText('Choose who can see the TikTok post.');
  await dialog.getByLabel('Who can see it').selectOption('Everyone');
  await send.click();
  await expect(dialog.locator('#post-step')).toContainText('Posted on some platforms.');
  expect(posted).toEqual([{
    designId: 's1234567', title: '', alt: '',
    captions: { instagram: 'Lebih dari dua puluh huruf', threads: 'Singkat', tiktok: 'Lebih dari dua puluh huruf' },
    tiktok: { privacy: 'PUBLIC_TO_EVERYONE', comments: false, promotion: false },
  }]);
  await expect(dialog.locator('#post-results')).toContainText('Ditolak TikTok.');
  await expect(dialog.getByRole('link', { name: 'See the post' })).toHaveCount(2);
});

test('a video for YouTube, at a later time', async ({ page, film }) => {
  expect(await film.elements()).toBeTruthy();
  const posted = await pretend(page, true, true);
  const dialog = page.locator('#post-dialog');
  await expect(dialog.locator('#post-media')).toHaveText('Video, 1:05 · 1200 × 675');
  await dialog.getByLabel('YouTube').check();
  await dialog.locator('#post-captions textarea').fill('Deskripsi');
  await expect(dialog.getByLabel('Title')).toHaveValue('Seduh kopi');
  await dialog.getByLabel('Later').check();
  await dialog.getByLabel('Date and time').fill('2020-01-01T10:00');
  const send = dialog.getByRole('button', { name: 'Schedule' });
  await send.click();
  await expect(dialog.getByRole('alert')).toContainText('made for kids');
  await dialog.getByLabel('No', { exact: true }).check();
  await send.click();
  await expect(dialog.getByRole('alert')).toHaveText('Choose a time that is still to come.');
  const at = await page.evaluate(() => { const d = new Date(Date.now() + 86_400_000); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); });
  await dialog.getByLabel('Date and time').fill(at);
  await send.click();
  await expect(dialog.locator('#post-results li')).toHaveCount(1);
  expect(posted[0]).toMatchObject({ title: 'Seduh kopi', madeForKids: false, captions: { youtube: 'Deskripsi' } });
  expect(new Date(posted[0]!.publishAt).getTime()).toBeGreaterThan(Date.now());
});
