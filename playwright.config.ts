/**
 * Tests of the editor in a real browser (npm run test:ui). On GitHub they use Playwright's own
 * Chromium; elsewhere the Chrome, Chromium or Brave that is installed, so there is nothing to
 * download. UI_BROWSER=<path> picks another one.
 */
import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const INSTALLED = ['google-chrome', 'chromium', 'chromium-browser', 'brave-browser'].map((name) => `/usr/bin/${name}`);
const executablePath = process.env.UI_BROWSER ?? (process.env.CI ? undefined : INSTALLED.find((file) => existsSync(file)));

export default defineConfig({
  testDir: 'test/ui',
  outputDir: 'test-results',
  fullyParallel: true,
  workers: 3,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    viewport: { width: 1600, height: 1000 },
    launchOptions: { executablePath },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
});
