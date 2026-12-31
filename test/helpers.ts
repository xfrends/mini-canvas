/**
 * Shared by the tests (npm test). Every test file runs in a process of its own and gets a data
 * folder of its own in the system's temp folder, so the tests never touch data/.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { canvasSchema, elementInputSchema, readCanvas, resetCanvas, type CanvasElement, type CanvasState, type ElementInput } from '../src/lib/canvas.ts';
import { useDesign } from '../src/lib/context.ts';

const DESIGN = 'stest0001';

/** Use an empty data folder, removed when the tests of this file are done. */
export function useTempData(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'mini-canvas-test-'));
  process.env.CANVAS_DATA_DIR = dir;
  useDesign(() => DESIGN);
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

type Partly = Partial<ElementInput> & Pick<ElementInput, 'type'>;
let made = 0;

/** An element with the defaults filled in. */
export const element = (values: Partly & { id?: string }): CanvasElement => ({
  id: values.id ?? `el${++made}`,
  ...elementInputSchema.parse({ x: 100, y: 100, width: 400, height: 100, fill: '#111111', ...values }),
});

export const text = (content: string, values: Partial<ElementInput> & { id?: string } = {}): CanvasElement => element({ type: 'text', text: content, ...values });

/** A canvas of 1920 x 1080 with these slides. */
export const canvasOf = (...slides: { elements: CanvasElement[]; [field: string]: unknown }[]): CanvasState =>
  canvasSchema.parse({ preset: 'youtube', width: 1920, height: 1080, activeSlide: 1, slides: slides.map((slide, i) => ({ id: `s${i + 1}`, ...slide })) });

/** Make `state` the canvas the library works on. */
export const openCanvas = (state: CanvasState): Promise<void> => resetCanvas(DESIGN, state);

export async function find(id: string): Promise<CanvasElement> {
  const el = (await readCanvas()).slides.flatMap((slide) => slide.elements).find((e) => e.id === id);
  if (!el) throw new Error(`No element ${id}`);
  return el;
}

/** Why a test that needs these fonts cannot run here; false if it can. In CI a missing font is a failure, not a skip. */
export function missingFonts(...families: string[]): string | false {
  const lacking = families.filter((family) => {
    try {
      return !execFileSync('fc-match', ['-f', '%{family}', family.replaceAll('-', '\\-')], { encoding: 'utf8' }).includes(family);
    } catch {
      return true;
    }
  });
  if (lacking.length === 0) return false;
  if (process.env.CI) throw new Error(`Install these fonts: ${lacking.join(', ')}`);
  return `needs ${lacking.join(', ')}`;
}
