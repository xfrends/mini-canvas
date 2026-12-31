/** A design that is a video, behind its share link: it plays there without a rendered file. And Play in the editor. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import type { CanvasElement } from '../../src/lib/canvas.ts';
import { expect, test } from './app.ts';

/** Three seconds of one color with a tone, in a format every Chromium plays. */
function clip(color: string): Buffer {
  const file = test.info().outputPath(`${color}.webm`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=${color}:s=160x90:r=25:d=3`, '-f', 'lavfi', '-i', 'sine=440:d=3', '-c:v', 'libvpx', '-c:a', 'libopus', '-shortest', file]);
  return readFileSync(file);
}

/** Scene 1 (3 s): a red clip and a title that appears at 1.5 s. Scene 2 (2 s): a green box. With subtitles. */
async function makeVideo(page: Page): Promise<{ url: string; clip: string }> {
  const origin = new URL(page.url()).origin;
  const send = async (method: 'post' | 'put', address: string, data: unknown, type = 'application/json') => {
    const res = await page.request[method](address, { data: data as Buffer, headers: { origin, 'content-type': type } });
    expect(res.ok(), `${address}: ${await res.text()}`).toBe(true);
    return res.json() as Promise<Record<string, unknown>>;
  };
  const action = (body: Record<string, unknown>) => send('post', '/api/canvas', body);
  const red = (await send('post', '/api/videos?name=red.webm', clip('red'), 'video/webm')) as { video: string; poster: string };
  await action({ action: 'add_element', slide: 1, element: { type: 'video', src: red.poster, video: red.video, x: 0, y: 0, width: 1200, height: 675 } });
  await action({ action: 'add_element', slide: 1, element: { type: 'text', text: 'Muncul', x: 100, y: 60, width: 800, height: 120, fill: '#ffffff', animIn: 'fade', animStart: 1.5, animDuration: 0.3 } });
  await action({ action: 'set_scene', slide: 1, duration: 3 });
  await action({ action: 'add_slide' });
  await action({ action: 'add_element', slide: 2, element: { type: 'rect', x: 0, y: 0, width: 1200, height: 675, fill: '#00ff00' } });
  await action({ action: 'set_scene', slide: 2, duration: 2, transition: 'fade' });
  await send('put', '/api/videos/transcript', { video: red.video, words: [{ text: 'Halo', start: 0.2, end: 2.5 }] });
  await action({ action: 'set_captions', captions: { size: 40 } });
  const { url } = (await send('post', '/api/share', { enabled: true })) as { url: string };
  return { url, clip: red.video };
}

/** The color in the middle of what is on the screen. */
async function middle(page: Page): Promise<string> {
  const shot = await page.screenshot({ clip: { x: 800, y: 380, width: 2, height: 2 } });
  const [r, g] = execFileSync('ffmpeg', ['-v', 'error', '-i', '-', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { input: shot });
  return r! > 180 && g! < 80 ? 'red' : g! > 180 && r! < 80 ? 'green' : `${r} ${g}`;
}

const seconds = async (page: Page) => {
  const [m, s] = (await page.locator('#time').innerText()).split(' / ')[0]!.split(':');
  return Number(m) * 60 + Number(s);
};
const opacityOf = (page: Page, text: string) =>
  page.locator('#stage').evaluate((stage, wanted) => {
    let node: Element | null | undefined = [...stage.querySelectorAll('text')].find((t) => t.textContent === wanted);
    if (!node) return 0;
    let opacity = 1;
    for (; node && node !== stage; node = node.parentElement) opacity *= getComputedStyle(node).display === 'none' || getComputedStyle(node).visibility === 'hidden' ? 0 : Number(getComputedStyle(node).opacity);
    return opacity;
  }, text);

test('a shared video plays in the browser, scene after scene', async ({ page, editor }) => {
  const { url, clip: file } = await makeVideo(page);
  expect((await editor.state()).slides).toHaveLength(2);
  const errors: string[] = [];
  const asked: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.context().clearCookies();
  await page.goto(url);
  page.on('request', (request) => asked.push(`${request.method()} ${new URL(request.url()).pathname}`));

  const play = page.locator('#play');
  await expect(play).toBeEnabled();
  await expect(page.locator('#time')).toHaveText('0:00 / 0:05');
  expect(await page.evaluate(() => document.compatMode)).toBe('CSS1Compat');
  expect(await page.locator('#stage').boundingBox()).toEqual({ x: 0, y: 50, width: 1600, height: 900 });
  await expect.poll(() => middle(page).then((c) => c === 'red' || c), { message: 'a moment of the first scene, though it does not play yet' }).toBe(true);

  await page.locator('#start').click();
  await expect(play).toHaveAttribute('aria-label', 'Pause');
  await expect(page.locator('#start')).toBeHidden();
  await expect.poll(() => opacityOf(page, 'Halo'), 'the subtitle').toBe(1);
  expect(await opacityOf(page, 'Muncul'), 'the title is not there from the start').toBeLessThan(0.1);
  expect(await page.locator('#stage video').evaluate((v: HTMLVideoElement) => !v.paused && !v.muted)).toBe(true);
  await expect.poll(() => opacityOf(page, 'Muncul')).toBe(1);
  await expect(page.locator('#stage .vp-scene rect').first(), 'the second scene').toBeVisible({ timeout: 6000 });
  await expect.poll(() => middle(page)).toBe('green');
  await expect(play, 'it stops at the end').toHaveAttribute('aria-label', 'Play', { timeout: 6000 });
  await expect(page.locator('#time')).toHaveText('0:05 / 0:05');

  // Again, from the start; then pause with a click on the picture.
  await page.keyboard.press(' ');
  await expect.poll(() => middle(page)).toBe('red');
  await page.locator('#stage').click({ position: { x: 400, y: 600 } });
  await expect(play).toHaveAttribute('aria-label', 'Play');
  expect(await page.locator('#stage video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await page.locator('#seek').fill('800');
  await expect.poll(() => middle(page)).toBe('green');
  expect(await seconds(page)).toBe(4);
  await page.keyboard.press('Home');
  await page.keyboard.press('m');
  await expect(page.locator('#mute')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.locator('#stage video').evaluate((v: HTMLVideoElement) => v.muted)).toBe(true);

  // Only files of this design, only by its link, and nothing that changes anything.
  expect(asked.filter((a) => a !== 'GET /favicon.svg' && !a.startsWith(`GET ${new URL(url).pathname}/files/`))).toEqual([]);
  const name = file.split('/').pop();
  const status = async (address: string) => (await page.request.get(address, { headers: { range: 'bytes=0-9' } })).status();
  expect(await status(`${url}/files/videos/${name}`)).toBe(206);
  expect(await status(`${url}/files/audio/${name}`)).toBe(404);
  expect(await status(`${url}/files/videos/other.webm`)).toBe(404);
  expect(await status(`${url.replace(/[^/]+$/, 'AAAAAAAAAAAAAAAAAAAAAA')}/files/videos/${name}`)).toBe(404);

  await page.getByRole('link', { name: 'Slides' }).click();
  await expect(page.locator('#pick')).toHaveValue('1');
  await page.locator('#bar').getByRole('link', { name: 'Play', exact: true }).click();
  await expect(page.locator('#start')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Play in the editor plays on the canvas and stops there', async ({ page, editor }) => {
  await makeVideo(page);
  await page.reload();
  await expect(page.locator('#canvas')).toBeVisible();
  const first = (await editor.state()).slides[0]!.elements.find((el: CanvasElement) => el.type === 'video');
  expect(first).toBeTruthy();
  await page.locator('#tl-play').click();
  await expect(page.locator('.vp-inline .vp-scene').first()).toBeVisible();
  await expect.poll(async () => (await editor.state()).activeSlide >= 1 && page.locator('#tl-play').getAttribute('title')).toContain('Stop');
  await page.locator('#vp-stage').click();
  await expect(page.locator('.vp-inline')).toHaveCount(0);
  await expect(page.locator('#vp-stage video')).toHaveCount(0);
});
