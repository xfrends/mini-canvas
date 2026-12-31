/** The editor on a phone, by touch. The Android app shows this same page. */
import { devices } from '@playwright/test';
import { expect, test, type Editor } from './app.ts';

// Its screen, touch and browser name; the browser itself stays the one of playwright.config.ts.
const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
test.use(phone);

const byTouch = (editor: Editor) => {
  editor.touch = true;
  return editor.page;
};
const boxOf = async (editor: Editor, id: string) => {
  const { x, y, width, height } = (await editor.elements()).find((el) => el.id === id)!;
  return [x, y, width, height];
};
/** Wait until an element is where it should be, give or take the width of a finger's jitter. */
const expectBox = (editor: Editor, id: string, wanted: number[]) =>
  expect.poll(async () => Math.max(...(await boxOf(editor, id)).map((v, i) => Math.abs(v - wanted[i]!)))).toBeLessThanOrEqual(8);

/** Add a rectangle, and close the drawer that covers the canvas. */
async function addRect(editor: Editor) {
  const { page } = editor;
  await editor.tab('elements');
  const el = await editor.add(page.locator('[data-add="rect"]:not([data-preset])'));
  await page.locator('#side-close').tap();
  await expect(page.locator('#side')).toBeHidden();
  return el;
}

test('every menu fits the screen, one at a time', async ({ film }) => {
  const page = byTouch(film);
  const side = page.locator('#side');
  const { width, height } = page.viewportSize()!;
  for (const name of ['templates', 'elements', 'uploads', 'text', 'video', 'sound', 'designs', 'chat']) {
    await film.tab(name);
    await expect(page.locator(`.pane[data-pane="${name}"]`)).toBeVisible();
    const box = (await side.boundingBox())!;
    expect(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height, `${name} is inside the screen`).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${name}: nothing sticks out`).toBeLessThanOrEqual(width);
  }

  await page.locator('#layers-toggle').tap();
  await expect(page.locator('#layers')).toBeVisible();
  await expect(side, 'Properties takes the place of the menu').toBeHidden();
  await film.tab('text');
  await expect(page.locator('#layers')).toBeHidden();
});

test('the drawer follows the finger, and closes when pulled down', async ({ editor }) => {
  const page = byTouch(editor);
  await editor.tab('elements');
  const side = page.locator('#side');
  const top = async () => (await side.boundingBox())!.y;
  const pull = async (dy: number) => {
    const grip = (await page.locator('#sheet-grip').boundingBox())!;
    const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
    await editor.fingers([[[x, y], [x, y + dy]]]);
  };
  const before = await top();
  await pull(150);
  await expect.poll(async () => Math.abs((await top()) - before - 150)).toBeLessThan(15);
  await pull(500);
  await expect(side).toBeHidden();
});

test('a finger moves and resizes an element', async ({ editor }) => {
  byTouch(editor);
  const { id, x, y, width, height } = await addRect(editor);
  await editor.drag([x + width / 2, y + height / 2], [x + width / 2 - 120, y + height / 2 + 90]);
  await expectBox(editor, id, [x - 120, y + 90, width, height]);
  await editor.drag([x - 120 + width, y + 90 + height], [x + width, y + height + 60]);
  await expectBox(editor, id, [x - 120, y + 90, width + 120, height - 30]);
});

test('two fingers zoom the view, not the element', async ({ editor }) => {
  const page = byTouch(editor);
  const { id, x, y, width, height } = await addRect(editor);
  const shown = async () => (await page.locator('#canvas').boundingBox())!.width;
  const before = await shown();
  const [cx, cy] = await editor.onScreen([x + width / 2, y + height / 2]);
  await editor.fingers([[[cx - 30, cy], [cx - 90, cy]], [[cx + 30, cy], [cx + 90, cy]]]);
  await expect.poll(shown).toBeGreaterThan(before * 2);
  await expectBox(editor, id, [x, y, width, height]);

  await page.locator('#zoom-fit').tap();
  await expect.poll(async () => Math.abs((await shown()) - before)).toBeLessThan(2);
});

test('press and hold opens the menu of an element', async ({ editor }) => {
  const page = byTouch(editor);
  const { x, y, width, height } = await addRect(editor);
  const count = (await editor.elements()).length;
  const middle = await editor.onScreen([x + width / 2, y + height / 2]);
  await editor.fingers([[middle, middle]], 650);
  const menu = page.locator('#ctx-menu');
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  const screen = page.viewportSize()!;
  expect(box.x >= 0 && box.x + box.width <= screen.width && box.y >= 0 && box.y + box.height <= screen.height, 'inside the screen').toBe(true);
  await menu.getByRole('menuitem', { name: 'Duplicate' }).tap();
  await expect.poll(async () => (await editor.elements()).length).toBe(count + 1);
});

test('the timeline works by touch', async ({ film }) => {
  const page = byTouch(film);
  await addRect(film);
  const [time, play] = [page.locator('#tl-time'), page.locator('#tl-play')];
  const atStart = await time.textContent();
  await film.seek(0.5);
  await expect(time).not.toHaveText(atStart!);
  await play.tap();
  await expect(play).toHaveAttribute('title', /Stop/);
  await play.tap();
  await expect(play).toHaveAttribute('title', /Play/);
});

test.describe('inside the Android app', () => {
  interface Message {
    type: string;
    name: string;
    mime: string;
    data: string;
    last: boolean;
  }
  type AppWindow = Window & { ReactNativeWebView: { postMessage(message: string): void }; sent: Message[] };

  // The app gives the page this object to talk to it (mobile/src/Editor.tsx on the android branch).
  test.beforeEach(({ page }) =>
    page.addInitScript(() => {
      const app = window as unknown as AppWindow;
      app.sent = [];
      app.ReactNativeWebView = { postMessage: (message) => void app.sent.push(JSON.parse(message)) };
    }),
  );

  test('a download is handed to the app in parts', async ({ editor }) => {
    const page = byTouch(editor);
    await addRect(editor);
    await page.locator('#share').tap();
    await page.locator('#download').tap();
    const files = () => page.evaluate(() => (window as unknown as AppWindow).sent.filter((message) => message.type === 'file'));
    await expect.poll(async () => (await files()).at(-1)?.last, { timeout: 15_000 }).toBe(true);
    const parts = await files();
    expect(parts[0]!.name).toMatch(/\.png$/);
    const picture = Buffer.from(parts.map((part) => part.data).join(''), 'base64');
    expect([picture.readUInt32BE(16), picture.readUInt32BE(20)]).toEqual([1200, 675]);
  });

  test('Back closes the open menu first', async ({ editor }) => {
    const page = byTouch(editor);
    await editor.tab('elements');
    /** True: the page used it. False: nothing was open, the app leaves the editor. */
    const back = () => page.evaluate(() => !document.dispatchEvent(new CustomEvent('mini-canvas:back', { cancelable: true })));
    expect(await back()).toBe(true);
    await expect(page.locator('#side')).toBeHidden();
    expect(await back()).toBe(false);
  });
});
