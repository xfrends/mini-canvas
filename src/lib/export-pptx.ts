/**
 * Export a design as a PowerPoint file (.pptx) that stays editable.
 *
 * Each canvas slide becomes one PowerPoint slide of the same proportions (1 canvas px = 1/96 inch,
 * so 1 px of text = 0.75 pt). Elements PowerPoint can draw itself become native objects:
 * text boxes, rectangles, ellipses, triangles, preset shapes, lines and arrows, tables and pictures.
 * Elements it cannot draw the same way (charts, flowchart/network nodes, connectors, the old
 * diagram type, speech bubbles, and anything PowerPoint would draw differently) are placed as a
 * transparent PNG rendered by the same renderer as the slide, at the same spot, so the slide looks
 * the same and the rest stays editable.
 */
import { fontSizeOf } from '../scripts/text-size.ts';
import { turnOf } from '../scripts/turn.ts';
import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { hasGradient, lineEndpoints } from '../scripts/render.ts';
import type { CanvasState } from './canvas.ts';
import { attachment } from './http.ts';
import { imageSize } from './images.ts';
import { measureTextRows, renderEffectsPng, renderElementPng, resolveColor } from './render-png.ts';
import { readUpload } from './uploads.ts';

type Slide = CanvasState['slides'][number];
type Element = Slide['elements'][number];
type PptxSlide = ReturnType<PptxGenJS['addSlide']>;

const PX_PER_INCH = 96;
const inch = (px: number) => px / PX_PER_INCH;
const pt = (px: number) => px * 0.75;

/** Fonts every PowerPoint (and LibreOffice, by substitution) has, for the canvas font families. */
const FONT_FACES: Record<Element['fontFamily'], string> = {
  sans: 'Arial',
  serif: 'Georgia',
  mono: 'Consolas',
};

/** PowerPoint color + transparency (0..100) for a CSS color drawn at `opacity`. */
function color(css: string, opacity = 1): { color: string; transparency: number } {
  const { hex, alpha } = resolveColor(css);
  return { color: hex, transparency: Math.round((1 - alpha * opacity) * 100) };
}

const box = (el: Pick<Element, 'x' | 'y' | 'width' | 'height'>) => ({
  x: inch(el.x),
  y: inch(el.y),
  w: inch(el.width),
  h: inch(el.height),
});

/** The full-canvas rect drawn first, which the canvas treats as the slide background. */
function backgroundOf(state: CanvasState, slide: Slide): Element | undefined {
  const first = slide.elements[0];
  const covers =
    first?.type === 'rect' && first.x <= 0 && first.y <= 0 && first.width >= state.width && first.height >= state.height;
  if (!covers || (first.opacity ?? 1) < 1 || (first.radius ?? 0) > 0) return undefined;
  return resolveColor(first.fill).alpha === 1 ? first : undefined;
}

// ---------- Native objects ----------

/** PowerPoint turns a box around its middle too, clockwise from 0 to 360. */
const turn = (el: Element): { rotate?: number } => (turnOf(el) ? { rotate: (turnOf(el) + 360) % 360 } : {});

async function addText(target: PptxSlide, el: Element): Promise<void> {
  if (!el.text?.trim()) return;
  const rows = el.text.split('\n');
  const rowHeight = el.height / rows.length;
  // On the canvas, a line wider than its box is squeezed to fit. PowerPoint cannot squeeze glyphs,
  // so the font is made smaller by the same factor instead, measured with the slide renderer.
  const widest = Math.max(0, ...(await measureTextRows(el)));
  const shrink = widest > el.width ? el.width / widest : 1;
  const { color: hex, transparency } = color(el.fill, el.opacity ?? 1);
  target.addText(el.uppercase ? el.text.toUpperCase() : el.text, {
    ...box(el),
    ...turn(el),
    fontFace: FONT_FACES[el.fontFamily] ?? FONT_FACES.sans,
    fontSize: Math.max(1, Math.round(pt(fontSizeOf(el) * shrink) * 10) / 10),
    lineSpacing: pt(rowHeight),
    ...(el.letterSpacing ? { charSpacing: Math.round(pt(el.letterSpacing * fontSizeOf(el) * shrink) * 100) / 100 } : {}),
    ...(el.borderWidth ? { outline: { color: color(el.borderColor || '#000000').color, size: pt(el.borderWidth) } } : {}),
    bold: el.bold !== false,
    italic: Boolean(el.italic),
    ...(el.underline ? { underline: { style: 'sng' as const } } : {}),
    ...(el.strike ? { strike: 'sngStrike' as const } : {}),
    color: hex,
    transparency,
    align: el.align ?? 'left',
    valign: 'middle',
    margin: 0,
    wrap: false, // lines break only where the canvas breaks them
  });
}

function addShape(target: PptxSlide, pptx: PptxGenJS, el: Element): void {
  const fill = color(el.fill, el.opacity ?? 1);
  const common = { ...box(el), ...turn(el), fill, line: el.borderWidth ? { ...color(el.borderColor || '#000000', el.opacity ?? 1), width: pt(el.borderWidth) } : { type: 'none' as const } };
  switch (el.type) {
    case 'rect': {
      const radius = Math.min(el.radius ?? 0, el.width / 2, el.height / 2);
      if (radius > 0) target.addShape(pptx.ShapeType.roundRect, { ...common, rectRadius: inch(radius) });
      else target.addShape(pptx.ShapeType.rect, common);
      return;
    }
    case 'circle':
      target.addShape(pptx.ShapeType.ellipse, common);
      return;
    case 'triangle':
      target.addShape(pptx.ShapeType.triangle, common);
      return;
    case 'polygon': {
      const shapes = {
        diamond: pptx.ShapeType.diamond,
        pentagon: pptx.ShapeType.pentagon,
        hexagon: pptx.ShapeType.hexagon,
        star: pptx.ShapeType.star5,
        heart: pptx.ShapeType.heart,
      } as const;
      target.addShape(shapes[el.shape as keyof typeof shapes] ?? pptx.ShapeType.diamond, common);
      return;
    }
  }
}

function addLine(target: PptxSlide, pptx: PptxGenJS, el: Element): void {
  const { x1, y1, x2, y2 } = lineEndpoints(el);
  const stroke = Math.max(0.5, el.strokeWidth || 1);
  const { color: hex, transparency } = color(el.fill, el.opacity ?? 1);
  const arrow = el.type === 'arrow';
  // A PowerPoint line runs from the top-left to the bottom-right of its box; flips set its direction.
  target.addShape(pptx.ShapeType.line, {
    x: inch(Math.min(x1, x2)),
    y: inch(Math.min(y1, y2)),
    w: inch(Math.abs(x2 - x1)),
    h: inch(Math.abs(y2 - y1)),
    flipH: x2 < x1,
    flipV: y2 < y1,
    line: {
      color: hex,
      transparency,
      width: pt(stroke),
      ...(el.dashed ? { dashType: 'dash' as const } : {}),
      ...(arrow ? { endArrowType: 'triangle' as const } : {}),
      ...(arrow && el.bothEnds ? { beginArrowType: 'triangle' as const } : {}),
    },
  });
}

function addTable(target: PptxSlide, el: Element): void {
  const rows = el.cells.length ? el.cells : [['']];
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const rowH = el.height / rows.length;
  const colW = el.width / cols;
  const pad = Math.min(rowH * 0.3, colW * 0.12);
  const ink = color(el.fill);
  const line = Math.max(1, Math.min(el.width, el.height) * 0.004);
  // Same look as the canvas: the header row has a faint wash of the table color and bold text.
  const header = { color: ink.color, transparency: 84 };
  target.addTable(
    rows.map((row, r) =>
      Array.from({ length: cols }, (_, c) => ({
        text: row[c] ?? '',
        options: { bold: r === 0, ...(r === 0 ? { fill: header } : {}) },
      })),
    ),
    {
      x: inch(el.x),
      y: inch(el.y),
      w: inch(el.width),
      colW: Array(cols).fill(inch(colW)),
      rowH: Array(rows.length).fill(inch(rowH)),
      fontFace: FONT_FACES[el.fontFamily] ?? FONT_FACES.sans,
      fontSize: Math.max(1, Math.round(pt(Math.min(rowH * 0.42, colW * 0.16)) * 10) / 10),
      color: ink.color,
      valign: 'middle',
      // Inches: pptxgenjs reads cell margins as points only when the top margin is 1 or more.
      margin: [0, inch(pad), 0, inch(pad)],
      border: { type: 'solid', pt: pt(line), color: ink.color },
      autoPage: false,
    },
  );
}

/** An uploaded PNG/JPEG placed as a picture, center-cropped to its box like on the canvas. */
async function addPicture(target: PptxSlide, el: Element): Promise<boolean> {
  const name = el.src.slice(el.src.lastIndexOf('/') + 1);
  if (!/\.(png|jpg)$/.test(name)) return false; // GIF/WebP: not every PowerPoint shows them
  const upload = await readUpload(name);
  const size = upload && imageSize(upload.bytes);
  if (!upload || !size) return false;
  target.addImage({
    data: `data:${upload.mime};base64,${upload.bytes.toString('base64')}`,
    ...turn(el),
    x: inch(el.x),
    y: inch(el.y),
    w: inch(size.width), // the picture's own size: the crop is worked out from it
    h: inch(size.height),
    sizing: { type: 'cover', w: inch(el.width), h: inch(el.height) },
    ...((el.opacity ?? 1) < 1 ? { transparency: Math.round((1 - el.opacity) * 100) } : {}),
  });
  return true;
}

/** Any element as a transparent picture, exactly as the canvas draws it. */
async function addRendered(target: PptxSlide, state: CanvasState, slide: Slide, el: Element): Promise<void> {
  const image = await renderElementPng(state, slide, el);
  if (!image) return;
  target.addImage({
    data: `data:image/png;base64,${image.png.toString('base64')}`,
    ...box(image),
  });
}

// ---------- Entry point ----------

/** The canvas types PowerPoint draws itself; everything else is placed as a picture. */
async function addElement(target: PptxSlide, pptx: PptxGenJS, state: CanvasState, slide: Slide, el: Element) {
  if (el.effect === 'ripple') return; // only there while it moves
  if (el.effect === 'corners') return addRendered(target, state, slide, el);
  if (el.effects) {
    // A picture under the element, which stays editable.
    const { png, ...place } = await renderEffectsPng(state, slide, el);
    target.addImage({ data: `data:image/png;base64,${png.toString('base64')}`, ...box(place) });
    return addElement(target, pptx, state, slide, { ...el, effects: undefined });
  }
  // pptxgenjs has no gradients, and no border or round corners for a cropped picture.
  if ((el.fillTo && el.type !== 'text' && hasGradient(el)) || (el.type === 'image' && (el.borderWidth || el.radius))) return addRendered(target, state, slide, el);
  switch (el.type) {
    case 'text':
      return addText(target, el);
    case 'rect':
    case 'circle':
    case 'triangle':
      return addShape(target, pptx, el);
    case 'polygon':
      return el.shape === 'callout' || el.shape === 'cursor' ? addRendered(target, state, slide, el) : addShape(target, pptx, el);
    case 'line':
    case 'arrow':
      return turnOf(el) ? addRendered(target, state, slide, el) : addLine(target, pptx, el);
    case 'table':
      // PowerPoint tables have no transparency of their own, and cannot be turned.
      return (el.opacity ?? 1) < 1 || turnOf(el) ? addRendered(target, state, slide, el) : addTable(target, el);
    case 'image':
      if (el.src && (await addPicture(target, el))) return;
      return addRendered(target, state, slide, el);
    default:
      // chart, node, connector, diagram
      return addRendered(target, state, slide, el);
  }
}

/** The whole design as a .pptx file. */
export async function renderPptx(state: CanvasState, title: string): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: 'CANVAS', width: inch(state.width), height: inch(state.height) });
  pptx.layout = 'CANVAS';
  pptx.title = title;
  pptx.company = 'Mini Canvas';

  for (const slide of state.slides) {
    const target = pptx.addSlide();
    // The canvas background rect becomes the slide background, so it is not in the way when editing.
    const background = backgroundOf(state, slide);
    target.background = { color: background ? resolveColor(background.fill).hex : 'FFFFFF' };
    for (const el of slide.elements) {
      if (el === background && !el.fillTo) continue;
      await addElement(target, pptx, state, slide, el);
    }
  }
  return largeArrowheads((await pptx.write({ outputType: 'nodebuffer' })) as Buffer);
}

/**
 * PowerPoint draws arrowheads at a size relative to the line width; its default ("medium") is
 * much smaller than the canvas arrowhead (about 4x the line width), and pptxgenjs has no option
 * for it yet, so the slide XML is set to "large" (5x) after the file is written.
 */
async function largeArrowheads(file: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(file);
  const slides = zip.file(/^ppt\/slides\/slide\d+\.xml$/);
  for (const slide of slides) {
    const xml = await slide.async('string');
    const sized = xml.replace(/<a:(headEnd|tailEnd) type="triangle"\/>/g, '<a:$1 type="triangle" w="lg" len="lg"/>');
    if (sized !== xml) zip.file(slide.name, sized);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** HTTP response with the design as a .pptx download, named after its title. */
export async function pptxResponse(state: CanvasState, title: string, id: string): Promise<Response> {
  const file = await renderPptx(state, title);
  return new Response(new Uint8Array(file), {
    headers: {
      'content-type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'cache-control': 'no-store',
      'content-disposition': attachment(title, `mini-canvas-${id}`, 'pptx'),
    },
  });
}
