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
import { type AnimationState, cameraAt, cameraTrack, animationAt, hasCamera, stateKey, travelFor, wordCount } from '../scripts/animation.ts';
import { FONT_STACKS, applyAnimation, cameraTransform, renderAnimated, renderElement, shadowBox, squeezeText } from '../scripts/render.ts';
import type { CanvasState } from './canvas.ts';
import { hasEmoji, readEmojiFont, splitEmoji, type EmojiFont, type EmojiPicture } from './emoji.ts';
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
  /** Pictures for the emoji, which resvg cannot draw itself (lib/emoji.ts); null without an emoji font. */
  emoji: EmojiFont | null;
  /** Font stack of the renderer (serif, mono) -> the same with the installed font it means here in front. */
  stacks: Map<string, string>;
}

/** Fonts with the letter widths of another one, which a browser takes in its place. */
const SAME_WIDTHS: Record<string, string> = { georgia: 'gelasio', 'times new roman': 'liberation serif', 'courier new': 'liberation mono' };

/** The installed font a browser on this computer picks from a font stack; '' if it can't be told. */
async function installedFont(stack: string): Promise<string> {
  for (const name of stack.split(',').map((part) => part.trim().replaceAll('"', ''))) {
    // A dash, colon or comma means something in a fontconfig pattern.
    const found = await fontconfig(name.replace(/[-:,]/g, '\\$&'), 'family');
    const wanted = name.toLowerCase();
    // Fontconfig always answers with something: only the font itself counts, or its stand-in.
    if (found && (wanted === 'serif' || wanted === 'monospace' || [wanted, SAME_WIDTHS[wanted]].includes(found.toLowerCase()))) return found;
  }
  return '';
}

/**
 * Generic families (sans-serif, serif, monospace) are mapped to the system's default fonts
 * so the result is as close as possible to the browser view. Note: the browser uses the desktop
 * UI font for `system-ui` (e.g. Ubuntu Sans); here fontconfig's default sans-serif font
 * is used, because variable fonts like that are not yet rendered bold correctly by resvg.
 *
 * resvg-js draws "serif" and "monospace" in the default (sans-serif) font whatever it is told, so
 * for those two the installed font is put in the SVG by name (nameFonts).
 */
let fontOptions: Promise<Fonts> | undefined;
function fonts(): Promise<Fonts> {
  fontOptions ??= (async () => {
    const [sans, serif, mono] = await Promise.all([fontconfig('sans-serif', 'family'), installedFont(FONT_STACKS.serif), installedFont(FONT_STACKS.mono)]);
    const used = ['sans-serif', ...[serif, mono].filter(Boolean).map((name) => name.replace(/[-:,]/g, '\\$&'))];
    const styles = ['', ':bold', ':italic', ':bold:italic'];
    const files = await Promise.all(used.flatMap((name) => styles.map((style) => fontconfig(name + style, 'file'))));
    const emojiFile = await fontconfig('Noto Color Emoji', 'file');
    const families = {
      ...(sans ? { sansSerifFamily: sans, defaultFontFamily: sans } : {}),
    };
    const stacks = new Map<string, string>();
    if (serif) stacks.set(FONT_STACKS.serif, `"${serif}", ${FONT_STACKS.serif}`);
    if (mono) stacks.set(FONT_STACKS.mono, `"${mono}", ${FONT_STACKS.mono}`);
    const fontFiles = [...new Set(files.filter(Boolean))];
    return {
      render: { loadSystemFonts: true, ...families },
      // Without fontconfig, measuring uses system fonts too (slower but still correct).
      measure: fontFiles.length > 0 ? { loadSystemFonts: false, fontFiles, ...families } : { loadSystemFonts: true },
      emoji: emojiFile ? await readEmojiFont(emojiFile) : null,
      stacks,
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

/** Name the installed serif and monospace fonts in the SVG, before anything is measured or drawn. */
function nameFonts(root: Element, fonts: Fonts): void {
  for (const node of root.querySelectorAll('[font-family]')) {
    const named = fonts.stacks.get(node.getAttribute('font-family')!);
    if (named) node.setAttribute('font-family', named);
  }
}

/** An emoji picture and the piece of text it stands in, which an animation may fade or shift. */
interface PlacedEmoji {
  image: Element;
  /** The <tspan>s from the start of the line up to the emoji: the shifts of all of them add up. */
  before: Element[];
  y: number;
}

/**
 * Counterpart of fitTexts() in the browser: text wider than its allotted width is compressed.
 * Width is measured with resvg (the same font engine as the rasterization): each text
 * is rendered alone with its ancestors' font attributes, then its bounding box is taken.
 *
 * Emoji are put in as pictures on the way (see placeEmoji). Call the function it returns after
 * applyAnimation, so that they follow the words and letters they stand between.
 */
function fitTexts(root: Element, fonts: Fonts): () => void {
  nameFonts(root, fonts);
  const placed: PlacedEmoji[] = [];
  for (const text of root.querySelectorAll('text')) {
    const line = placeEmoji(text, root, fonts, placed);
    const max = Number(text.getAttribute('data-max-width'));
    if (!(max > 0) || !text.textContent?.trim()) continue;
    if (line) {
      // The text and its pictures are narrowed together, around the point the text is anchored to.
      if (line.width > max) line.group.setAttribute('transform', `${line.group.getAttribute('transform') ?? ''} translate(${line.anchor} 0) scale(${max / line.width} 1) translate(${-line.anchor} 0)`.trim());
      continue;
    }
    const width = naturalWidth(text, root, fonts.measure);
    if (width === null) continue; // text that can't be measured is left as is
    if (width > max) squeezeText(text as unknown as Parameters<typeof squeezeText>[0], width, max);
  }
  return () => {
    for (const { image, before, y } of placed) {
      const shift = before.reduce((sum, span) => sum + (Number(span.getAttribute('dy')) || 0), 0);
      image.setAttribute('y', (y + shift).toFixed(2));
      const seen = before.at(-1)?.getAttribute('fill-opacity');
      if (seen) image.setAttribute('opacity', seen);
      else image.removeAttribute('opacity');
    }
  };
}

const NBSP = '\u00A0';

/**
 * Put pictures where a <text> has emoji: each emoji becomes a gap as wide as its picture, and the
 * text goes into a group together with the pictures. Returns null for a text without emoji (or
 * without a font for them), which is left alone.
 */
function placeEmoji(text: Element, root: Element, fonts: Fonts, placed: PlacedEmoji[]): { group: Element; width: number; anchor: number } | null {
  if (!fonts.emoji || !hasEmoji(text.textContent ?? '')) return null;
  const inherited = (name: string): string | null => {
    for (let node: Element | null = text; node && node !== root; node = node.parentElement) if (node.hasAttribute(name)) return node.getAttribute(name);
    return null;
  };
  const size = Number(inherited('font-size')) || 16;
  // The default font files do not have every script; then the widths come from all fonts.
  const font = NEEDS_SYSTEM_FONTS.test(splitEmoji(text.textContent!).filter((run) => !run.emoji).map((run) => run.text).join('')) ? fonts.render : fonts.measure;

  // Measured on a copy without the spans.
  const probe = (content: string) => {
    const copy = text.cloneNode(false) as Element;
    for (const name of ['transform', 'dx', 'dy', 'textLength']) copy.removeAttribute(name);
    copy.setAttribute('x', '0');
    copy.setAttribute('y', '0');
    copy.setAttribute('text-anchor', 'start');
    copy.textContent = content;
    return textBox(copy, text, root, font, true);
  };
  const letter = probe('H');
  if (!letter) return null;
  const known = new Map<string, number>();
  // What a second copy adds, between bars: so spaces at the ends count, and the bars (drawn in
  // the font the content falls back to) do not.
  const advance = (content: string): number => {
    let width = known.get(content);
    if (width === undefined) known.set(content, (width = (probe(`|${content}|${content}|`)?.right ?? 0) - (probe(`|${content}||`)?.right ?? 0)));
    return width;
  };

  const space = advance(NBSP);
  const baseline = (Number(text.getAttribute('y')) || 0) + letter.bottom;
  const spans: Element[] = [];
  const found: { picture: EmojiPicture; at: number; before: Element[] }[] = [];
  let at = 0;
  // Spaces at the ends are not drawn, and several in a row count as one.
  let gapBefore = true;
  const pieces = text.children.length > 0 ? [...text.children] : [text];
  for (const piece of pieces) {
    if (piece !== text) spans.push(piece);
    const runs = splitEmoji(piece.textContent ?? '');
    piece.textContent = '';
    for (const run of runs) {
      const pictures = run.emoji ? fonts.emoji.pictures(run.text) : null;
      if (pictures) {
        const span = serverDocument.createElementNS(SVG_NS, 'tspan') as unknown as Element;
        const wide = pictures.reduce((sum, picture) => sum + picture.advance * size, 0);
        let x = at;
        for (const picture of pictures) {
          found.push({ picture, at: x, before: [...spans] });
          x += picture.advance * size;
        }
        span.textContent = NBSP;
        span.setAttribute('letter-spacing', (wide - space).toFixed(3));
        piece.append(span);
        at += wide;
        gapBefore = false;
      } else {
        let content = run.text.replace(/\s+/g, ' ');
        if (gapBefore) content = content.replace(/^ /, '');
        if (!content) continue;
        gapBefore = content.endsWith(' ');
        // Not in a <tspan> of its own: resvg centers the line of a <tspan> in a <tspan> differently.
        piece.append(content);
        at += advance(content);
      }
    }
  }
  if (gapBefore) at -= space;

  // resvg leaves out the spacing after the last letter, so the line is anchored here.
  const anchor = Number(text.getAttribute('x')) || 0;
  const align = inherited('text-anchor');
  const start = anchor - at * (align === 'middle' ? 0.5 : align === 'end' ? 1 : 0);
  text.setAttribute('x', start.toFixed(3));
  text.setAttribute('text-anchor', 'start');

  const group = serverDocument.createElementNS(SVG_NS, 'g') as unknown as Element;
  const turned = text.getAttribute('transform');
  if (turned) group.setAttribute('transform', turned);
  text.removeAttribute('transform');
  text.replaceWith(group);
  group.append(text);
  for (const { picture, at: x, before } of found) {
    const image = serverDocument.createElementNS(SVG_NS, 'image') as unknown as Element;
    const y = baseline - picture.top * size;
    for (const [name, value] of Object.entries({ x: start + x + picture.left * size, y, width: picture.width * size, height: picture.height * size })) image.setAttribute(name, value.toFixed(2));
    image.setAttribute('preserveAspectRatio', 'none');
    image.setAttribute('href', picture.href);
    group.append(image);
    placed.push({ image, before, y });
  }
  return { group, width: at, anchor };
}

/** Width of a line as it is drawn, emoji included; null if it can't be measured. */
function lineWidth(text: Element, root: Element, fonts: Fonts): number | null {
  return placeEmoji(text, root, fonts, [])?.width ?? naturalWidth(text, root, fonts.measure);
}

/** Width of one <text> at its natural size (not compressed); null if it can't be measured. */
function naturalWidth(text: Element, root: Element, font: ResvgRenderOptions['font']): number | null {
  const probe = text.cloneNode(true) as Element;
  probe.removeAttribute('textLength');
  const box = textBox(probe, text, root, font);
  return box && box.right - box.left;
}

/** What `probe` covers when drawn alone in the place of `text` (`undecorated`: without its underline); null if it can't be measured. */
function textBox(probe: Element, text: Element, root: Element, font: ResvgRenderOptions['font'], undecorated = false): { left: number; right: number; bottom: number } | null {
  // The ancestor chain (without other content) carries font-family, font-size, font-weight, etc.
  for (let parent = text.parentElement; parent && parent !== root; parent = parent.parentElement) {
    const wrapper = parent.cloneNode(false) as Element;
    wrapper.removeAttribute('transform');
    wrapper.removeAttribute('clip-path');
    // A shadow or gradient is not in the chain, and an outline does not count.
    for (const name of ['filter', 'fill', 'stroke']) wrapper.removeAttribute(name);
    if (undecorated) wrapper.removeAttribute('text-decoration'); // an underline reaches lower than the letters
    wrapper.append(probe);
    probe = wrapper;
  }
  const svg = `<svg xmlns="${SVG_NS}" width="10" height="10">${probe.outerHTML}</svg>`;
  try {
    const box = new Resvg(svg, { font }).getBBox();
    return box ? { left: box.x, right: box.x + box.width, bottom: box.y + box.height } : { left: 0, right: 0, bottom: 0 };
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
  const available = await fonts();
  nameFonts(root, available);
  return [...root.querySelectorAll('text')].map((text) =>
    text.textContent?.trim() ? (lineWidth(text, root, available) ?? 0) : 0,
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
  fitTexts(root, font);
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
 * PNG of one slide as the video shows it `t` seconds into its scene: every element where its
 * entrance, exit and keyframes have it at that moment, seen through the slide's camera (pinned
 * elements over it). A video clip is shown as its poster frame; subtitles are not drawn.
 * For the agent harness: `check_slide` uses it to show a moment of the motion.
 */
export async function renderSlideAtPng(state: CanvasState, slide: Slide, t: number, maxSide?: number): Promise<Buffer> {
  const root = serverDocument.createElementNS(SVG_NS, 'svg') as unknown as Element;
  root.setAttribute('xmlns', SVG_NS);
  root.setAttribute('width', String(state.width));
  root.setAttribute('height', String(state.height));
  root.setAttribute('viewBox', `0 0 ${state.width} ${state.height}`);
  const bg = serverDocument.createElementNS(SVG_NS, 'rect') as unknown as Element;
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', backgroundFill(state, slide));
  const view = serverDocument.createElementNS(SVG_NS, 'g') as unknown as Element;
  const over = serverDocument.createElementNS(SVG_NS, 'g') as unknown as Element;
  root.append(bg, view, over);

  type RenderEl = Parameters<typeof renderElement>[0];
  const siblings = slide.elements as unknown as RenderEl[];
  const track = hasCamera(slide.camera) ? cameraTrack(slide.camera) : null;
  const parts = slide.elements.map((el) => {
    const wrapper = renderAnimated(el as unknown as RenderEl, siblings) as unknown as Element;
    (track && el.pinned ? over : view).append(wrapper);
    return { el: el as unknown as RenderEl, wrapper, words: el.type === 'text' ? wordCount(el.text) : 0 };
  });
  await inlineImages(root);
  const font = await fonts();
  const followEmoji = fitTexts(root, font);
  const travel = travelFor(state);
  for (const part of parts) applyAnimation(part.wrapper, part.el, animationAt(part.el, t, travel, part.words));
  followEmoji();
  const seen = track ? cameraTransform(cameraAt(track, t), state.width, state.height) : '';
  if (seen) view.setAttribute('transform', seen);

  const longer = Math.max(state.width, state.height);
  const fitTo: ResvgRenderOptions['fitTo'] =
    maxSide && maxSide < longer ? (state.width >= state.height ? { mode: 'width', value: maxSide } : { mode: 'height', value: maxSide }) : { mode: 'original' };
  return new Resvg(root.outerHTML, { font: font.render, fitTo }).render().asPng();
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
  fitTexts(root, font);

  const bbox = new Resvg(root.outerHTML, { font: font.render }).getBBox();
  if (!bbox || !(bbox.width > 0) || !(bbox.height > 0)) return null;
  // A little room for strokes and antialiasing, kept inside the canvas.
  const pad = 2 + (el.strokeWidth ?? 0) / 2 + (el.borderWidth ?? 0);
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

/** The shadow filter of the element drawn in `root`, without the element itself over it. */
function shadowAlone(root: Element): void {
  root.querySelector('[data-shadow]')?.parentElement?.querySelector('filter > feMerge')?.remove();
}

/**
 * Only the glow, shadow and corner marks of an element, as a transparent PNG with its box: what goes
 * under an element that another program draws itself (lib/export-pptx.ts).
 */
export async function renderEffectsPng(state: CanvasState, slide: Slide, el: Slide['elements'][number], scale = 2): Promise<{ png: Buffer; x: number; y: number; width: number; height: number }> {
  const root = serverDocument.createElementNS(SVG_NS, 'svg') as unknown as Element;
  root.setAttribute('xmlns', SVG_NS);
  const own = el as unknown as Parameters<typeof renderElement>[0];
  root.append(renderElement(own, slide.elements as unknown as (typeof own)[]) as unknown as Element);
  await inlineImages(root);
  const font = await fonts();
  fitTexts(root, font);
  shadowAlone(root);
  if (!el.effects?.shadow) for (const node of root.querySelectorAll('[data-halo] ~ *')) node.remove();

  const { x: left, y: top, width: wide, height: high } = shadowBox(own);
  const light = Math.max(Math.min(el.effects?.glow?.reach ?? 0, Math.max(el.width, el.height) * 0.8), (el.effects?.corners?.gap ?? 0) * 2);
  const x = Math.max(0, Math.floor(left - light));
  const y = Math.max(0, Math.floor(top - light));
  const width = Math.min(state.width, Math.ceil(left + wide + light)) - x;
  const height = Math.min(state.height, Math.ceil(top + high + light)) - y;
  root.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  return { png: new Resvg(root.outerHTML, { font: font.render, fitTo: { mode: 'width', value: Math.round(width * scale) } }).render().asPng(), x, y, width, height };
}

/**
 * Blurring a shadow anew takes longer than drawing the rest of a frame, so for the video it is drawn
 * once and put under its element as a picture. That does not do while the shadow changes with the element
 * (a text that comes in by words or letters, a shape on its way from the scene before): the function
 * returned for each element says which of the two a frame needs.
 */
function drawShadowsOnce(elements: { el: Parameters<typeof renderElement>[0]; wrapper: Element }[], font: ResvgRenderOptions['font']): ((state: AnimationState) => void)[] {
  return elements.map(({ el, wrapper }) => {
    const casting = wrapper.querySelector('[data-shadow]');
    if (!casting) return () => undefined;
    const { x, y, width, height } = shadowBox(el);
    const alone = serverDocument.createElementNS(SVG_NS, 'svg') as unknown as Element;
    for (const [name, value] of Object.entries({ xmlns: SVG_NS, viewBox: `${x} ${y} ${width} ${height}`, width, height })) alone.setAttribute(name, String(value));
    const copy = serverDocument.createElementNS(SVG_NS, 'g') as unknown as Element;
    const filter = casting.parentElement!.querySelector('filter')!;
    copy.append(filter.cloneNode(true), casting.cloneNode(true));
    alone.append(copy);
    shadowAlone(alone);
    const png = new Resvg(alone.outerHTML, { font, fitTo: { mode: 'width', value: Math.max(1, Math.round(width / 2)) } }).render().asPng();
    const image = serverDocument.createElementNS(SVG_NS, 'image') as unknown as Element;
    // It has no edges, so the fastest way to enlarge it looks no different.
    for (const [name, value] of Object.entries({ x, y, width, height, preserveAspectRatio: 'none', 'image-rendering': 'optimizeSpeed', href: `data:image/png;base64,${png.toString('base64')}` })) image.setAttribute(name, String(value));
    casting.before(image);
    const live = casting.getAttribute('filter')!;
    return (state) => {
      const changing = state.words !== Infinity || state.letters < 1 || state.lettersOut > 0 || state.morph !== null;
      if (changing) {
        casting.setAttribute('filter', live);
        image.setAttribute('display', 'none');
      } else {
        casting.removeAttribute('filter');
        image.removeAttribute('display');
      }
    };
  });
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

/**
 * Some of a slide's elements as one transparent PNG the size of the canvas: a still layer for
 * the video export (lib/export-video.ts), which stacks such layers with the video clips between
 * them. `slide` gives connectors the elements they link.
 */
export async function renderLayerPng(state: CanvasState, slide: Slide, elements: Slide['elements']): Promise<Buffer> {
  const root = serverDocument.createElementNS(SVG_NS, 'svg') as unknown as Element;
  root.setAttribute('xmlns', SVG_NS);
  root.setAttribute('width', String(state.width));
  root.setAttribute('height', String(state.height));
  root.setAttribute('viewBox', `0 0 ${state.width} ${state.height}`);
  const siblings = slide.elements as unknown as Parameters<typeof renderElement>[1] & object;
  for (const el of elements) {
    root.append(renderElement(el as unknown as Parameters<typeof renderElement>[0], siblings) as unknown as Element);
  }
  await inlineImages(root);
  const font = await fonts();
  fitTexts(root, font);
  return new Resvg(root.outerHTML, { font: font.render, fitTo: { mode: 'original' } }).render().asPng();
}

/** The color behind a slide's elements, as the PNG export paints it ("RRGGBB"). */
export function slideBackgroundHex(state: CanvasState, slide: Slide): string {
  return resolveColor(backgroundFill(state, slide)).hex;
}

/** Text that the default font files may not cover (anything beyond Latin, Greek and Cyrillic, e.g. CJK, Arabic, emoji). */
const NEEDS_SYSTEM_FONTS = /[^\u0000-\u052F\u1E00-\u20CF\u2100-\u214F\u2190-\u21FF\u2200-\u22FF]/;

/**
 * Draws the animated elements of a slide frame by frame, for the video export. The SVG is built
 * once; for each frame only the animation attributes change before it is rasterized. A frame that
 * looks the same as the one before is not drawn again.
 *
 * `frame(t)` returns the picture `t` seconds into the scene as raw RGBA pixels the size of the
 * canvas, alpha premultiplied (what resvg produces; ffmpeg is told so).
 *
 * With `camera`, the elements are seen through the slide's camera (zoomed and moved as one).
 */
export async function createMotionRenderer(
  state: CanvasState,
  slide: Slide,
  elements: Slide['elements'],
  camera = false,
): Promise<{ frame(t: number): Buffer }> {
  const root = serverDocument.createElementNS(SVG_NS, 'svg') as unknown as Element;
  root.setAttribute('xmlns', SVG_NS);
  root.setAttribute('width', String(state.width));
  root.setAttribute('height', String(state.height));
  root.setAttribute('viewBox', `0 0 ${state.width} ${state.height}`);
  type RenderEl = Parameters<typeof renderElement>[0];
  const siblings = slide.elements as unknown as RenderEl[];
  const view = serverDocument.createElementNS(SVG_NS, 'g') as unknown as Element;
  root.append(view);
  const track = camera ? cameraTrack(slide.camera ?? []) : null;
  const parts = elements.map((el) => {
    const wrapper = renderAnimated(el as unknown as RenderEl, siblings) as unknown as Element;
    view.append(wrapper);
    return { el: el as unknown as RenderEl, wrapper, words: el.type === 'text' ? wordCount(el.text) : 0 };
  });
  await inlineImages(root);
  const available = await fonts();
  // Text is fitted once, at rest: squeezing does not depend on the animation.
  const followEmoji = fitTexts(root, available);
  // Loading every system font costs ~0.1s per frame, so it is done only for scripts that need it.
  // Emoji are pictures by now, so they are not in the text any more.
  const needsAll = [...root.querySelectorAll('text')].some((text) => NEEDS_SYSTEM_FONTS.test(text.textContent ?? ''));
  const font = needsAll ? available.render : available.measure;
  const castShadows = drawShadowsOnce(parts, font);
  const travel = travelFor(state);

  let lastKey = '';
  let last: Buffer | null = null;
  return {
    frame(t: number): Buffer {
      const states = parts.map((part) => animationAt(part.el, t, travel, part.words));
      const seen = track ? cameraTransform(cameraAt(track, t), state.width, state.height) : '';
      const key = states.map(stateKey).join('|') + '@' + seen;
      if (last && key === lastKey) return last;
      parts.forEach((part, i) => {
        applyAnimation(part.wrapper, part.el, states[i]!);
        castShadows[i]!(states[i]!);
      });
      followEmoji();
      if (seen) view.setAttribute('transform', seen);
      else view.removeAttribute('transform');
      last = new Resvg(root.outerHTML, { font, fitTo: { mode: 'original' } }).render().pixels;
      lastKey = key;
      return last;
    },
  };
}

/**
 * Measures text for the subtitles (scripts/captions.ts): the width in px of `text` in the sans
 * typeface at `size` px. Widths are measured once per text at one size and scaled.
 */
export async function createTextMeasure(): Promise<(text: string, size: number, bold: boolean, family?: 'sans' | 'serif' | 'mono') => number> {
  const available = await fonts();
  const known = new Map<string, number>();
  const REFERENCE = 100;
  return (text, size, bold, family = 'sans') => {
    const key = `${family}${bold ? 'b' : 'r'}${text}`;
    let width = known.get(key);
    if (width === undefined) {
      const el = { type: 'text', x: 0, y: 0, width: 100000, height: REFERENCE / 0.8, text, bold, fontFamily: family, fill: '#000', align: 'left', animIn: 'none' };
      const root = serverDocument.createElementNS(SVG_NS, 'svg') as unknown as Element;
      root.append(renderElement(el as unknown as Parameters<typeof renderElement>[0]) as unknown as Element);
      nameFonts(root, available);
      const node = root.querySelector('text');
      width = (node && lineWidth(node, root, available)) || text.length * REFERENCE * 0.56;
      known.set(key, width);
    }
    return (width * size) / REFERENCE;
  };
}
