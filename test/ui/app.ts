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

/** The editor with an open design. */
export class Editor {
  constructor(readonly page: Page) {}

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
    if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  }

  /** Press a tile that adds an element, and wait until the element is there. */
  async add(tile: Locator): Promise<CanvasElement> {
    const before = (await this.elements()).map((el) => el.id);
    await tile.click();
    await expect.poll(async () => (await this.elements()).length).toBe(before.length + 1);
    const added = (await this.elements()).find((el) => !before.includes(el.id))!;
    await expect(this.page.locator(`.layer[data-id="${added.id}"]`)).toHaveAttribute('aria-current', 'true');
    return added;
  }

  /** Drag with the mouse between two points of the canvas (in canvas pixels). */
  async drag(from: [number, number], to: [number, number]): Promise<void> {
    const { width } = await this.state();
    const box = (await this.page.locator('#canvas').boundingBox())!;
    const point = ([x, y]: [number, number]) => [box.x + (x * box.width) / width, box.y + (y * box.width) / width] as const;
    await this.page.mouse.move(...point(from));
    await this.page.mouse.down();
    await this.page.mouse.move(...point(to), { steps: 8 });
    await this.page.mouse.up();
  }

  /** Put the playhead at a share (0..1) of the scene. */
  async seek(share: number): Promise<void> {
    const ruler = this.page.locator('.tl-ruler');
    const { width, height } = (await ruler.boundingBox())!;
    await ruler.click({ position: { x: width * share, y: height / 2 } });
  }
}

const STYLE = `# Test style
- Background: #F3F5F8
- Text: #0F1419
- Primary: #2F6BFF
- Secondary: #5B6775
- Accent: #FFB020
`;

/** Make a project and a design in it the way a user does, and work on it. Errors in the page fail the test. */
async function newDesign(page: Page, kind: 'thumbnail' | 'youtube', use: (editor: Editor) => Promise<void>): Promise<void> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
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
