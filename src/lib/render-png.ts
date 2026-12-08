/**
 * Renders slides to SVG/PNG on the server (no browser), for the download API.
 *
 * Uses the same renderer as the browser view (src/scripts/render.ts);
 * that renderer creates nodes via `document`, so a mock document
 * (linkedom) is provided here. The resulting SVG is rasterized with resvg.
 */
import { execFile } from 'node:child_process';
import { Resvg, type ResvgRenderOptions } from '@resvg/resvg-js';
import { parseHTML } from 'linkedom';
import { renderElement } from '../scripts/render.ts';
import type { CanvasState } from './canvas.ts';
import { readUpload } from './uploads.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

const { document: serverDocument } = parseHTML('<!doctype html><html><body></body></html>');
// The renderer accesses the global `document`; the server has none yet, so it is installed once here.
(globalThis as { document?: unknown }).document ??= serverDocument;

type Slide = CanvasState['slides'][number];

// ---------- Fonts ----------

/** Ask fontconfig (if present) for one font property for a pattern; an empty string on failure. */
function fontconfig(pattern: string, property: 'family' | 'file'): Promise<string> {
  return new Promise((resolve) => {
    execFile('fc-match', ['-f', `%{${property}}`, pattern], { timeout: 5000 }, (err, stdout) => {
      resolve(err ? '' : stdout.split(',')[0]!.trim());
    });
  });
}

interface Fonts {
  /** For the final rasterization: all system fonts are loaded (any script is handled). */
  render: ResvgRenderOptions['font'];
  /**
   * For measuring text width: only the default font files (regular/bold/italic), because
   * measuring is done per text and loading all system fonts each time is too slow.
   */
  measure: ResvgRenderOptions['font'];
}

/**
 * Generic families (sans-serif, serif, monospace) are mapped to the system's default fonts
 * so the result is as close as possible to the browser view. Note: the browser uses the desktop
 * UI font for `system-ui` (e.g. Ubuntu Sans); here fontconfig's default sans-serif font
 * is used, because variable fonts like that are not yet rendered bold correctly by resvg.
 */
let fontOptions: Promise<Fonts> | undefined;
function fonts(): Promise<Fonts> {
  fontOptions ??= (async () => {
    const generics = ['sans-serif', 'serif', 'monospace'];
    const [sans, serif, mono] = await Promise.all(generics.map((g) => fontconfig(g, 'family')));
    const styles = ['', ':bold', ':italic', ':bold:italic'];
    const files = await Promise.all(generics.flatMap((g) => styles.map((style) => fontconfig(g + style, 'file'))));
    const families = {
      ...(sans ? { sansSerifFamily: sans, defaultFontFamily: sans } : {}),
      ...(serif ? { serifFamily: serif } : {}),
      ...(mono ? { monospaceFamily: mono } : {}),
    };
    const fontFiles = [...new Set(files.filter(Boolean))];
    return {
      render: { loadSystemFonts: true, ...families },
      // Without fontconfig, measuring uses system fonts too (slower but still correct).
      measure: fontFiles.length > 0 ? { loadSystemFonts: false, fontFiles, ...families } : { loadSystemFonts: true },
    };
  })();
  return fontOptions;
}

// ---------- Building the SVG ----------

/** Canvas fill color: the fill of the first rect covering the whole canvas (the slide background), or white. */
function backgroundFill(state: CanvasState, slide: Slide): string {
  const bg = slide.elements.find(
    (e) => e.type === 'rect' && e.x <= 0 && e.y <= 0 && e.width >= state.width && e.height >= state.height,
  );
  return bg?.fill ?? '#ffffff';
}

/** Uploaded images are embedded as data URLs: rasterization doesn't load files from outside the SVG. */
async function inlineImages(root: Element): Promise<void> {
  for (const image of root.querySelectorAll('image')) {
    const src = image.getAttribute('href') ?? '';
    if (src.startsWith('data:')) continue;
    const upload = await readUpload(src.slice(src.lastIndexOf('/') + 1));
    if (upload) image.setAttribute('href', `data:${upload.mime};base64,${upload.bytes.toString('base64')}`);
    else image.remove(); // the file no longer exists
  }
}

/**
 * Counterpart of fitTexts() in the browser: text wider than its allotted width is compressed.
 * Width is measured with resvg (the same font engine as the rasterization): each text
 * is rendered alone with its ancestors' font attributes, then its bounding box is taken.
 */
function fitTexts(root: Element, font: ResvgRenderOptions['font']): void {
  for (const text of root.querySelectorAll('text[data-max-width]')) {
    const max = Number(text.getAttribute('data-max-width'));
    if (!(max > 0) || !text.textContent?.trim()) continue;
    const width = naturalWidth(text, root, font);
    if (width === null) continue; // text that can't be measured is left as is
    if (width > max) {
      text.setAttribute('textLength', String(max));
      text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
  }
}

/** Width of one <text> at its natural size (not compressed); null if it can't be measured. */
function naturalWidth(text: Element, root: Element, font: ResvgRenderOptions['font']): number | null {
  // The ancestor chain (without other content) carries font-family, font-size, font-weight, etc.
  let probe: Element = text.cloneNode(true) as Element;
  probe.removeAttribute('textLength');
  for (let parent = text.parentElement; parent && parent !== root; parent = parent.parentElement) {
    const wrapper = parent.cloneNode(false) as Element;
    wrapper.removeAttribute('transform');
    wrapper.removeAttribute('clip-path');
    wrapper.append(probe);
    probe = wrapper;
  }
  const svg = `<svg xmlns="${SVG_NS}" width="10" height="10">${probe.outerHTML}</svg>`;
  try {
    return new Resvg(svg, { font }).getBBox()?.width ?? 0;
  } catch {
    return null;
  }
}

/**
 * Natural width (px) of each line of a text element, as the renderer would draw it before any
 * compression. Used by the agent harness (lib/lint.ts) to catch text that does not fit its box.
 * The fonts are the server's, so treat the numbers as close estimates of the browser view.
 */
export async function measureTextRows(el: Slide['elements'][number]): Promise<number[]> {
  const root = serverDocument.createElementNS(SVG_NS, 'svg') as unknown as Element;
  root.append(renderElement(el as unknown as Parameters<typeof renderElement>[0]) as unknown as Element);
  const font = (await fonts()).measure;
  return [...root.querySelectorAll('text')].map((text) =>
    text.textContent?.trim() ? (naturalWidth(text, root, font) ?? 0) : 0,
  );
}

/** Standalone SVG for one slide, the size of the canvas. */
export async function renderSlideSvg(state: CanvasState, slide: Slide): Promise<string> {
  const root = serverDocument.createElementNS(SVG_NS, 'svg') as unknown as Element;
  root.setAttribute('xmlns', SVG_NS);
  root.setAttribute('width', String(state.width));
  root.setAttribute('height', String(state.height));
  root.setAttribute('viewBox', `0 0 ${state.width} ${state.height}`);

  const bg = serverDocument.createElementNS(SVG_NS, 'rect') as unknown as Element;
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', backgroundFill(state, slide));
  root.append(bg);

  // Element types from the server schema and from the browser renderer have the same shape.
  const elements = slide.elements as unknown as Parameters<typeof renderElement>[1] & object;
  for (const el of elements!) root.append(renderElement(el, elements) as unknown as Element);

  await inlineImages(root);
  const font = await fonts();
  fitTexts(root, font.measure);
  return root.outerHTML;
}

/** PNG of one slide: the size of the canvas, or scaled down to `maxSide` px on its longer side. */
export async function renderSlidePng(state: CanvasState, slide: Slide, maxSide?: number): Promise<Buffer> {
  const svg = await renderSlideSvg(state, slide);
  const longer = Math.max(state.width, state.height);
  const fitTo: ResvgRenderOptions['fitTo'] =
    maxSide && maxSide < longer
      ? state.width >= state.height
        ? { mode: 'width', value: maxSide }
        : { mode: 'height', value: maxSide }
      : { mode: 'original' };
  return new Resvg(svg, { font: (await fonts()).render, fitTo }).render().asPng();
}

/**
 * Rasterize standalone SVG markup to a PNG `width` px wide (height by its aspect ratio), with
 * the same fonts as slide rendering. The markup must already be sanitized (see lib/images.ts).
 */
export async function rasterizeSvg(svg: string, width: number): Promise<Buffer> {
  return new Resvg(svg, { font: (await fonts()).render, fitTo: { mode: 'width', value: width } }).render().asPng();
}

/**
 * One element alone, as a transparent PNG cropped to what it draws, for exports that keep
 * the other elements editable (lib/export-pptx.ts). `slide` gives a connector the elements it
 * links. The box is in canvas px; null if the element draws nothing.
 */
export async function renderElementPng(
  state: CanvasState,
  slide: Slide,
  el: Slide['elements'][number],
  scale = 2,
): Promise<{ png: Buffer; x: number; y: number; width: number; height: number } | null> {
  const root = serverDocument.createElementNS(SVG_NS, 'svg') as unknown as Element;
  root.setAttribute('xmlns', SVG_NS);
  root.setAttribute('width', String(state.width));
  root.setAttribute('height', String(state.height));
  root.setAttribute('viewBox', `0 0 ${state.width} ${state.height}`);
  const elements = slide.elements as unknown as Parameters<typeof renderElement>[1] & object;
  root.append(renderElement(el as unknown as Parameters<typeof renderElement>[0], elements) as unknown as Element);
  await inlineImages(root);
  const font = await fonts();
  fitTexts(root, font.measure);

  const bbox = new Resvg(root.outerHTML, { font: font.render }).getBBox();
  if (!bbox || !(bbox.width > 0) || !(bbox.height > 0)) return null;
  // A little room for strokes and antialiasing, kept inside the canvas.
  const pad = 2 + (el.strokeWidth ?? 0) / 2;
  const x = Math.max(0, Math.floor(bbox.x - pad));
  const y = Math.max(0, Math.floor(bbox.y - pad));
  const width = Math.min(state.width, Math.ceil(bbox.x + bbox.width + pad)) - x;
  const height = Math.min(state.height, Math.ceil(bbox.y + bbox.height + pad)) - y;
  if (width <= 0 || height <= 0) return null;

  root.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  const png = new Resvg(root.outerHTML, { font: font.render, fitTo: { mode: 'width', value: Math.round(width * scale) } })
    .render()
    .asPng();
  return { png, x, y, width, height };
}

const colorCache = new Map<string, { hex: string; alpha: number }>();

/**
 * A CSS color as the renderer reads it: "RRGGBB" plus alpha 0..1. Resolved by drawing one pixel
 * with resvg, so named colors, rgb() and #rgba all come out exactly as on the slide.
 * A color resvg does not understand falls back to black, as on the slide.
 */
export function resolveColor(color: string): { hex: string; alpha: number } {
  const cached = colorCache.get(color);
  if (cached) return cached;
  const fill = color.replace(/[<>&"]/g, ''); // stays inside the attribute
  const svg = `<svg xmlns="${SVG_NS}" width="1" height="1"><rect width="1" height="1" fill="${fill}"/></svg>`;
  let result = { hex: '000000', alpha: 1 };
  try {
    const [r, g, b, a] = new Resvg(svg).render().pixels;
    // resvg returns premultiplied RGBA; undo it to get the color itself.
    const un = (c: number) => (a ? Math.min(255, Math.round((c * 255) / a)) : 0);
    const hex = [un(r!), un(g!), un(b!)].map((c) => c.toString(16).padStart(2, '0')).join('');
    result = { hex: hex.toUpperCase(), alpha: a! / 255 };
  } catch {
    /* keep black */
  }
  colorCache.set(color, result);
  return result;
}
