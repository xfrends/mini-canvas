/** The editor in the browser: the things people do most, from a new project to a downloaded video. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { askForDesign, Editor, expect, test } from './app.ts';

test('a new design gets text and shapes', async ({ editor }) => {
  const { page } = editor;
  await editor.tab('text');
  const title = await editor.add(page.locator('[data-add="text"][data-preset="h1"]'));
  await page.locator('#edit-text').fill('Halo dunia');
  await expect.poll(async () => (await editor.elements()).find((el) => el.id === title.id)?.text).toBe('Halo dunia');
  await expect(page.locator('#canvas')).toContainText('Halo dunia');

  await editor.tab('elements');
  const circle = await editor.add(page.locator('[data-add="circle"]'));
  expect(circle.type).toBe('circle');

  await page.reload();
  await expect(page.locator('.layer'), 'still there after a reload').toHaveCount((await editor.elements()).length);
  await expect(page.locator('#canvas')).toContainText('Halo dunia');
});

test('a tab opened while the design is still being made stays open', async ({ page }) => {
  let finish = () => {};
  const held = new Promise<void>((resolve) => (finish = resolve));
  await page.route('**/api/designs', async (route) => {
    if (route.request().method() === 'POST') await held;
    await route.continue();
  });
  await askForDesign(page, 'thumbnail');
  await new Editor(page).tab('elements');
  finish();
  await expect(page.locator('#ds-button-name'), 'the new design is there').toHaveText('Test style');
  await page.waitForTimeout(300);
  await expect(page.locator('.pane[data-pane="elements"]')).toBeVisible();
});

test('dragging moves and resizes, undo and redo step through it', async ({ editor }) => {
  const { page } = editor;
  await editor.tab('elements');
  const { id, x, y, width, height } = await editor.add(page.locator('[data-add="rect"]:not([data-preset])'));
  const box = async () => {
    const el = (await editor.elements()).find((e) => e.id === id)!;
    return [el.x, el.y, el.width, el.height];
  };
  const near = (wanted: number[]) => expect.poll(async () => Math.max(...(await box()).map((v, i) => Math.abs(v - wanted[i]!)))).toBeLessThanOrEqual(4);

  // Changes less than 0.3 s apart are one undo step (HISTORY_BURST_MS in canvas.ts): go no faster than a person.
  const pause = () => page.waitForTimeout(400);
  await pause();
  await editor.drag([x + width / 2, y + height / 2], [x + width / 2 - 90, y + height / 2 + 60]);
  const moved = [x - 90, y + 60, width, height];
  await near(moved);
  await pause();
  await editor.drag([moved[0]! + width, moved[1]! + height], [moved[0]! + width - 70, moved[1]! + height - 50]);
  const resized = [moved[0]!, moved[1]!, width - 70, height - 50];
  await near(resized);

  await page.locator('#undo').click();
  await near(moved);
  await page.keyboard.press('Control+z');
  await near([x, y, width, height]);
  await page.locator('#redo').click();
  await near(moved);
});

test('the Effects buttons', async ({ film }) => {
  const { page } = film;
  await film.tab('elements');
  const effect = (name: string) => page.locator(`[data-effect="${name}"]`);
  const kinds = async () => (await film.elements()).map((el) => el.effect || (el.shape === 'cursor' ? 'cursor' : '')).filter(Boolean).sort();
  await expect(effect('ripple'), 'needs a selected element').toBeDisabled();
  await expect(effect('corners')).toBeHidden();
  await effect('dots').click();
  await expect.poll(kinds).toEqual(['dots']);

  const card = await film.add(page.locator('[data-add="rect"][data-preset="rounded"]'));
  await effect('corners').click();
  await expect.poll(async () => (await film.elements()).find((el) => el.id === card.id)!.effects?.corners?.color).toBe('accent');
  expect(await kinds(), 'not a layer of its own').toEqual(['dots']);
  await expect(effect('corners')).toHaveAttribute('aria-pressed', 'true');
  await effect('corners').click();
  await expect.poll(async () => (await film.elements()).find((el) => el.id === card.id)!.effects, 'pressed again = removed').toBeUndefined();

  await film.seek(0.5);
  await expect(effect('ripple'), 'the element stays chosen when the playhead moves').toBeEnabled();
  await effect('ripple').click();
  await expect.poll(kinds).toEqual(['dots', 'ripple']);
  const ripple = (await film.elements()).find((el) => el.effect === 'ripple')!;
  expect(ripple.from).toBe(card.id);
  expect(Math.abs(ripple.animStart - 2), 'at the playhead').toBeLessThan(0.1);

  await film.seek(0.75);
  await effect('click').click();
  await expect.poll(kinds).toContain('cursor');
});

test('light and texture: on, adjusted, on every slide, and off', async ({ editor }) => {
  const { page } = editor;
  await page.locator('.slide-add').click();
  await expect(page.locator('.slide-item')).toHaveCount(2);
  await editor.tab('elements');
  const tile = (name: string) => page.locator(`[data-effect="${name}"]`);
  const layers = async (slide: number) => (await editor.state()).slides[slide - 1]!.elements.filter((el) => el.effect);
  const kinds = async (slide: number) => (await layers(slide)).map((el) => el.effect);

  await tile('backdrop').click();
  await expect.poll(() => kinds(2)).toEqual(['backdrop']);
  expect(await kinds(1), 'only the open slide').toEqual([]);
  await page.getByLabel('Backdrop: color').selectOption('accent');
  await expect.poll(async () => (await layers(2))[0]!.look?.color).toBe('accent');
  await page.getByLabel('Backdrop: strength').focus();
  await page.keyboard.press('End');
  await expect.poll(async () => (await layers(2))[0]!.look, 'the color stays').toEqual({ strength: 1, color: 'accent' });

  await page.locator('#effects-everywhere input').check();
  await tile('grain').click();
  await expect.poll(() => kinds(1)).toEqual(['grain']);
  await expect.poll(() => kinds(2)).toEqual(['backdrop', 'grain']);
  await page.waitForTimeout(400); // saves close together are one undo step
  await tile('grain').click();
  await expect.poll(async () => [...(await kinds(1)), ...(await kinds(2))]).toEqual(['backdrop']);
  await page.locator('#undo').click();
  await expect.poll(async () => [...(await kinds(1)), ...(await kinds(2))], 'one undo').toEqual(['grain', 'backdrop', 'grain']);
});

test('a shadow and glow are part of the element', async ({ editor }) => {
  const { page } = editor;
  const tile = (name: string) => page.locator(`[data-effect="${name}"]`);
  await editor.tab('elements');
  const card = await editor.add(page.locator('[data-add="rect"][data-preset="rounded"]'));
  const layers = await page.locator('.layer').count();
  await tile('shadow').click();
  await tile('glow').click();
  const own = async () => (await editor.elements()).find((el) => el.id === card.id)!.effects;
  await expect.poll(async () => Object.keys((await own()) ?? {}).sort()).toEqual(['glow', 'shadow']);
  await expect(page.locator('.layer'), 'no new layers').toHaveCount(layers);
  await page.getByLabel('Glow: color').selectOption('primary');
  await expect.poll(async () => (await own())!.glow!.color).toBe('primary');

  // Drawn for the size the card has now, also while it is being pulled.
  const width = async () => Number(await page.locator('#canvas filter').first().getAttribute('width'));
  const before = await width();
  await editor.drag([card.x + card.width, card.y + card.height / 2], [card.x + card.width + 100, card.y + card.height / 2]);
  await expect.poll(async () => (await width()) - before).toBeGreaterThan(80);

  await page.waitForTimeout(400);
  await tile('shadow').click();
  await expect.poll(async () => Object.keys((await own())!)).toEqual(['glow']);
  await expect(tile('shadow')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#undo').click();
  await expect(tile('shadow')).toHaveAttribute('aria-pressed', 'true');

  // A text can have one too.
  await editor.tab('text');
  const title = await editor.add(page.locator('[data-add="text"][data-preset="h1"]'));
  await expect(tile('shadow'), 'the new element has none').toHaveAttribute('aria-pressed', 'false');
  await tile('shadow').click();
  await expect.poll(async () => (await editor.elements()).find((el) => el.id === title.id)!.effects?.shadow?.strength).toBe(0.5);
});

test('the playhead moves, and the video plays and stops', async ({ film }) => {
  const { page } = film;
  await film.tab('text');
  await film.add(page.locator('[data-add="text"][data-preset="h1"]'));
  const time = page.locator('#tl-time');
  const play = page.locator('#tl-play');
  const atStart = await time.textContent();
  await film.seek(0.25);
  await expect(time).not.toHaveText(atStart!);

  const before = await time.textContent();
  await play.click();
  await expect(play).toHaveAttribute('title', /Stop/);
  await expect(time).not.toHaveText(before!);
  await play.click();
  await expect(play).toHaveAttribute('title', /Play/);
  const stopped = await time.textContent();
  await page.waitForTimeout(400);
  await expect(time).toHaveText(stopped!);
});

test('Motion music is made, heard and put on the video', async ({ film }) => {
  const { page } = film;
  await film.tab('text');
  await film.add(page.locator('[data-add="text"][data-preset="h1"]'));
  await film.tab('sound');
  await page.locator('#music-generate').click();
  await expect(page.locator('input[name="music-mood"][value="motion"]'), 'the first choice').toBeChecked();
  await page.locator('#music-gen-make').click();
  await expect(page.locator('#music-gen-error'), 'nothing moves yet').toContainText('Nothing moves');
  await page.locator('#music-gen').getByRole('button', { name: 'Close' }).click();
  await page.locator('#anim-in').selectOption('letters');
  await expect.poll(async () => (await film.elements()).at(-1)!.animIn).toBe('letters');

  await page.locator('#music-generate').click();
  await page.locator('#music-gen-make').click();
  const use = page.locator('#music-gen-use');
  await expect(use).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.locator('#music-gen-audio').evaluate((audio: HTMLAudioElement) => audio.duration)).toBeCloseTo(4, 0);
  await use.click();
  await expect.poll(async () => (await film.state()).music.length, { timeout: 30_000 }).toBe(1);
  expect((await film.state()).music[0]!.duration).toBeCloseTo(4, 0);
});

test('a slide is downloaded as PNG and PowerPoint', async ({ editor }) => {
  const { page } = editor;
  await editor.tab('elements');
  await editor.add(page.locator('[data-add="circle"]'));
  const download = async (button: string) => {
    if (!(await page.locator('#pop-share').isVisible())) await page.locator('#share').click();
    const [file] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }), page.locator(button).click()]);
    return { name: file.suggestedFilename(), content: readFileSync(await file.path()) };
  };

  const png = await download('#download');
  expect(png.name).toMatch(/\.png$/);
  expect([png.content.readUInt32BE(16), png.content.readUInt32BE(20)]).toEqual([1200, 675]);
  const pptx = await download('#download-pptx');
  expect(pptx.name).toMatch(/\.pptx$/);
  expect(pptx.content.subarray(0, 2).toString(), 'a zip file, as PowerPoint files are').toBe('PK');
});

test('a video is downloaded as MP4', async ({ film }) => {
  const { page } = film;
  await film.tab('elements');
  await film.add(page.locator('[data-add="circle"]'));
  await film.tab('video');
  const [mp4] = await Promise.all([page.waitForEvent('download', { timeout: 40_000 }), page.locator('#video-export').click()]);
  expect(mp4.suggestedFilename()).toMatch(/\.mp4$/);
  const length = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', await mp4.path()], { encoding: 'utf8' });
  expect(Number(length)).toBeCloseTo(4, 0);
});
