/**
 * What the browser tests share: a Mini Canvas server of their own, and a design to work on.
 *
 * Every worker starts the server built by `npm run test:ui` on a free port, in an empty temporary
 * folder. So it has its own data, does not read .env, and leaves a server that is running alone.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test as base, expect, type Locator, type Page } from '@playwright/test';
import type { CanvasElement, CanvasState } from '../../src/lib/canvas.ts';

const SERVER = path.resolve('node_modules/.cache/ui-test/server/entry.mjs');

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

type Point = [x: number, y: number];

/** The editor with an open design. */
export class Editor {
  /** Use a finger instead of the mouse (needs a page with a touch screen). */
  touch = false;

  constructor(readonly page: Page) {}

  press(target: Locator): Promise<void> {
    return this.touch ? target.tap() : target.click();
  }

  /** The design as the server has it. */
  async state(): Promise<CanvasState> {
    const res = await this.page.request.get('/api/canvas');
    expect(res.ok()).toBe(true);
    return (await res.json()) as CanvasState;
  }

  async elements(): Promise<CanvasElement[]> {
    const { slides, activeSlide } = await this.state();
    return slides[activeSlide - 1]!.elements;
  }

  /** Open a tab of the menu on the left. */
  async tab(name: string): Promise<void> {
    const button = this.page.locator(`.rail-btn[data-tab="${name}"]`);
    if ((await button.getAttribute('aria-pressed')) !== 'true') await this.press(button);
  }

  /** Press a tile that adds an element, and wait until the element is there. */
  async add(tile: Locator): Promise<CanvasElement> {
    const before = (await this.elements()).map((el) => el.id);
    await this.press(tile);
    await expect.poll(async () => (await this.elements()).length).toBe(before.length + 1);
    const added = (await this.elements()).find((el) => !before.includes(el.id))!;
    await expect(this.page.locator(`.layer[data-id="${added.id}"]`)).toHaveAttribute('aria-current', 'true');
    return added;
  }

  /** Where a point of the canvas (in canvas pixels) is on the screen. */
  async onScreen([x, y]: Point): Promise<Point> {
    const { width } = await this.state();
    const box = (await this.page.locator('#canvas').boundingBox())!;
    return [box.x + (x * box.width) / width, box.y + (y * box.width) / width];
  }

  /** Drag between two points of the canvas (in canvas pixels). */
  async drag(from: Point, to: Point): Promise<void> {
    const [start, end] = [await this.onScreen(from), await this.onScreen(to)];
    if (this.touch) return this.fingers([[start, end]]);
    await this.page.mouse.move(...start);
    await this.page.mouse.down();
    await this.page.mouse.move(...end, { steps: 8 });
    await this.page.mouse.up();
  }

  /** Put down one or more fingers, slide each from its first point to its second (on the screen), hold, and lift them. */
  async fingers(paths: [from: Point, to: Point][], holdMs = 0): Promise<void> {
    const cdp = await this.page.context().newCDPSession(this.page);
    const at = (share: number) => paths.map(([from, to], id) => ({ id, x: from[0] + (to[0] - from[0]) * share, y: from[1] + (to[1] - from[1]) * share }));
    const moves = paths.some(([from, to]) => from[0] !== to[0] || from[1] !== to[1]);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
    if (moves) for (let step = 1; step <= 8; step++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(step / 8) });
    if (holdMs > 0) await this.page.waitForTimeout(holdMs);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  }

  /** Put the playhead at a share (0..1) of the scene. */
  async seek(share: number): Promise<void> {
    const ruler = this.page.locator('.tl-ruler');
    const { width, height } = (await ruler.boundingBox())!;
    const position = { x: width * share, y: height / 2 };
    await (this.touch ? ruler.tap({ position }) : ruler.click({ position }));
  }
}

const STYLE = `# Test style
- Background: #F3F5F8
- Text: #0F1419
- Primary: #2F6BFF
- Secondary: #5B6775
- Accent: #FFB020
`;

type Kind = 'thumbnail' | 'youtube';

/** Make a project and ask for a design in it, the way a user does. The server may still be making it afterwards. */
export async function askForDesign(page: Page, kind: Kind): Promise<void> {
  await page.goto('/');
  await page.locator('[data-do="new-project"]:visible').first().click();
  await page.locator('#name-input').fill('Browser test');
  await page.locator('#name-save').click();
  await page.getByRole('link', { name: 'New design' }).first().click();

  const kinds = page.locator('#kind-dialog');
  await kinds.locator(`input[value="${kind}"]`).check();
  await kinds.getByRole('button', { name: 'Next' }).click();
  await page.locator('[data-source="md"]').click();
  await page.locator('#ds-file').setInputFiles({ name: 'style.md', mimeType: 'text/markdown', buffer: Buffer.from(STYLE) });
  await page.locator('#ds-submit').click();
  await expect(page.locator('#ds-dialog')).toBeHidden();
}

/** Work on a new design. Errors in the page fail the test. */
async function newDesign(page: Page, kind: Kind, use: (editor: Editor) => Promise<void>): Promise<void> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await askForDesign(page, kind);
  // The design is made on the server; when it is there, the editor opens the chat to write in.
  await expect(page.locator('#input')).toBeFocused();
  await expect(page.locator('body')).toHaveAttribute('data-mode', kind === 'youtube' ? 'video' : 'slides');

  await use(new Editor(page));
  expect(errors, 'errors in the page').toEqual([]);
}

export const test = base.extend<{ editor: Editor; film: Editor }, { server: string }>({
  server: [
    async ({}, use) => {
      const dir = mkdtempSync(path.join(tmpdir(), 'mini-canvas-ui-'));
      const port = await freePort();
      const server = spawn(process.execPath, [SERVER], {
        cwd: dir,
        env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), CANVAS_DATA_DIR: path.join(dir, 'data'), CANVAS_LOGIN_USER: '', CANVAS_LOGIN_PASSWORD: '', CANVAS_ALLOWED_HOSTS: '' },
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      const url = `http://127.0.0.1:${port}`;
      try {
        await expect.poll(() => fetch(url).then((res) => res.status, () => 0), { timeout: 20_000 }).toBe(200);
        await use(url);
      } finally {
        const closed = new Promise((resolve) => server.once('exit', resolve));
        if (server.exitCode === null && server.kill()) await closed;
        rmSync(dir, { recursive: true, force: true });
      }
    },
    { scope: 'worker' },
  ],
  baseURL: ({ server }, use) => use(server),

  /** An empty slide design. */
  editor: ({ page }, use) => newDesign(page, 'thumbnail', use),
  /** An empty video of 1920 x 1080. */
  film: ({ page }, use) => newDesign(page, 'youtube', use),
});

export { expect };
