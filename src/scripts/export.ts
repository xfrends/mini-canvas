/**
 * Download the canvas as PNG, entirely in the browser:
 * slide SVG -> <img> -> <canvas> -> PNG file.
 *
 * Both live in the "Share" button's popover:
 * - "Download this slide (PNG)"  : the slide currently shown, one PNG file
 * - "Download all slides (ZIP)"  : all carousel slides in one archive (slide-01.png, ...)
 * - "Download as PowerPoint (PPTX)": built on the server (lib/export-pptx.ts), all slides, editable
 *
 * Which of them the menu offers depends on the canvas size (see DOWNLOADS): a video size only
 * downloads the video (MP4, video.ts), IG Feed PNG and ZIP, a slide PNG, ZIP and PPTX.
 *
 * File size = the current canvas size. For another size, convert the canvas
 * first with the Convert button.
 */
import { getRenderedCanvas, onCanvasChange, type CanvasState, type Slide } from './canvas-view.ts';
import { createZip } from './zip.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

const button = document.querySelector<HTMLButtonElement>('#download')!;
const allButton = document.querySelector<HTMLButtonElement>('#download-all')!;
const pptxButton = document.querySelector<HTMLButtonElement>('#download-pptx')!;
const videoButton = document.querySelector<HTMLButtonElement>('#download-video')!;
const shareButton = document.querySelector<HTMLButtonElement>('#share')!;

type Download = 'png' | 'zip' | 'pptx' | 'video';
/** The downloads each canvas size offers in the Share menu. */
const DOWNLOADS: Record<CanvasState['preset'], Download[]> = {
  youtube: ['video'],
  'ig-reels': ['video'],
  'ig-feed': ['png', 'zip'],
  thumbnail: ['png', 'zip', 'pptx'],
};
const menu = document.querySelector<HTMLElement>('#pop-share')!;

interface Target {
  name: string;
  width: number;
  height: number;
}

/** Downloads always use the current canvas size (change the size with the Convert button). */
function currentTarget(current: CanvasState): Target {
  return { name: current.preset, width: current.width, height: current.height };
}

/**
 * Fill color for the leftover area: the fill of the first rect that covers the whole
 * canvas (the slide background); if there is none, white.
 */
function backgroundFill(state: CanvasState, slide: Slide): string {
  const bg = slide.elements.find(
    (e) => e.type === 'rect' && e.x <= 0 && e.y <= 0 && e.width >= state.width && e.height >= state.height,
  );
  return bg?.fill ?? '#ffffff';
}

/** Build a standalone target-sized SVG that holds one slide's content (contain + centered). */
async function buildExportSvg(
  state: CanvasState,
  slide: Slide,
  source: SVGSVGElement,
  target: Target,
): Promise<string> {
  const scale = Math.min(target.width / state.width, target.height / state.height);
  const w = state.width * scale;
  const h = state.height * scale;

  const root = document.createElementNS(SVG_NS, 'svg');
  root.setAttribute('xmlns', SVG_NS);
  root.setAttribute('width', String(target.width));
  root.setAttribute('height', String(target.height));
  root.setAttribute('viewBox', `0 0 ${target.width} ${target.height}`);

  const bg = document.createElementNS(SVG_NS, 'rect');
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', backgroundFill(state, slide));
  root.append(bg);

  // Nested SVG: viewBox = the original size, so element coordinates don't need to be
  // recomputed; overflow hidden clips elements that spill outside the original canvas.
  const inner = document.createElementNS(SVG_NS, 'svg');
  inner.setAttribute('x', String((target.width - w) / 2));
  inner.setAttribute('y', String((target.height - h) / 2));
  inner.setAttribute('width', String(w));
  inner.setAttribute('height', String(h));
  inner.setAttribute('viewBox', `0 0 ${state.width} ${state.height}`);
  inner.setAttribute('overflow', 'hidden');
  // Clone from the already-rendered SVG so the text width adjustments (textLength) carry over.
  for (const child of source.children) inner.append(child.cloneNode(true));
  root.append(inner);

  await inlineImages(root);
  return new XMLSerializer().serializeToString(root);
}

/**
 * An SVG drawn through <img> may not load external files, so uploaded
 * images are embedded directly in the SVG as data URLs.
 */
const dataUrlCache = new Map<string, Promise<string>>();
function toDataUrl(src: string): Promise<string> {
  let cached = dataUrlCache.get(src);
  if (!cached) {
    cached = fetch(src)
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load the uploaded image.');
        return res.blob();
      })
      .then(
        (blob) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = () => reject(new Error('Failed to read the uploaded image.'));
            reader.readAsDataURL(blob);
          }),
      );
    dataUrlCache.set(src, cached);
  }
  return cached;
}

async function inlineImages(root: SVGSVGElement): Promise<void> {
  await Promise.all(
    [...root.querySelectorAll('image')].map(async (image) => {
      const src = image.getAttribute('href');
      if (src && !src.startsWith('data:')) image.setAttribute('href', await toDataUrl(src));
    }),
  );
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to render the image.'));
    img.src = url;
  });
}

async function renderPng(svgText: string, target: Target): Promise<Blob> {
  const svgUrl = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = await loadImage(svgUrl);
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    canvas.getContext('2d')!.drawImage(img, 0, 0, target.width, target.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Failed to create the PNG.'))), 'image/png'),
    );
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}

/** Render one slide (1-based number) to a target-sized PNG. */
async function slideToPng(number: number, target: Target): Promise<Blob> {
  const rendered = getRenderedCanvas();
  const slide = rendered?.state.slides[number - 1];
  const source = rendered?.slideSvgs[number - 1];
  if (!rendered || !slide || !source) throw new Error(`Slide ${number} is not ready yet.`);
  return renderPng(await buildExportSvg(rendered.state, slide, source, target), target);
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Run a download action with the button disabled and errors shown. */
async function run(task: (state: CanvasState, target: Target) => Promise<void>): Promise<void> {
  const rendered = getRenderedCanvas();
  if (!rendered) return;
  shareButton.disabled = true;
  try {
    await task(rendered.state, currentTarget(rendered.state));
  } catch (err) {
    window.alert(err instanceof Error ? err.message : String(err));
  } finally {
    shareButton.disabled = false;
  }
}

/** Download the slide currently shown. */
const downloadCurrent = () =>
  run(async (state, target) => {
    const base = `mini-canvas-${target.name}-${target.width}x${target.height}`;
    const suffix = state.slides.length > 1 ? `-slide-${pad(state.activeSlide)}` : '';
    saveBlob(await slideToPng(state.activeSlide, target), `${base}${suffix}.png`);
  });

/** Download all carousel slides as one ZIP. */
const downloadAll = () =>
  run(async (state, target) => {
    const entries = [];
    for (let n = 1; n <= state.slides.length; n++) {
      const png = await slideToPng(n, target);
      entries.push({ name: `slide-${pad(n)}.png`, data: new Uint8Array(await png.arrayBuffer()) });
    }
    saveBlob(createZip(entries), `mini-canvas-carousel-${target.name}-${target.width}x${target.height}.zip`);
  });

/** File name from Content-Disposition (the UTF-8 title if given), or a fallback. */
function fileNameOf(res: Response, fallback: string): string {
  const header = res.headers.get('content-disposition') ?? '';
  const utf8 = header.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (utf8) {
    try {
      return decodeURIComponent(utf8);
    } catch {
      /* fall through */
    }
  }
  return header.match(/filename="([^"]+)"/i)?.[1] ?? fallback;
}

/** Download the active design as an editable PowerPoint file, built by the server. */
const downloadPptx = () =>
  run(async (_state, target) => {
    const res = await fetch('/api/export.pptx', { cache: 'no-store' });
    if (!res.ok) {
      const detail = await res.json().then((b: { error?: string }) => b.error).catch(() => null);
      throw new Error(`Could not create the PowerPoint file. ${detail ?? `Server responded with ${res.status}.`}`);
    }
    saveBlob(await res.blob(), fileNameOf(res, `mini-canvas-${target.name}-${target.width}x${target.height}.pptx`));
  });

export function initExport(): void {
  // Close the popover first, then download.
  button.addEventListener('click', () => {
    menu.hidePopover();
    void downloadCurrent();
  });
  allButton.addEventListener('click', () => {
    menu.hidePopover();
    void downloadAll();
  });
  pptxButton.addEventListener('click', () => {
    menu.hidePopover();
    void downloadPptx();
  });
  // Only the downloads that suit the canvas size.
  onCanvasChange((state) => {
    const offered = new Set(DOWNLOADS[state.preset] ?? ['png', 'zip', 'pptx', 'video']);
    button.hidden = !offered.has('png');
    allButton.hidden = !offered.has('zip');
    pptxButton.hidden = !offered.has('pptx');
    videoButton.hidden = !offered.has('video');
  });
}
