/**
 * Pictures for what a canvas element cannot be: shapes the canvas does not have, gradients of many
 * colors, and photos that are cropped, stretched, mirrored or cut to a shape. Everything is saved with
 * the uploads, the same picture only once.
 */
import { createHash } from 'node:crypto';
import { imageSize } from '../images.ts';
import { rasterizeSvg } from '../render-png.ts';
import { saveUpload, uploadSrc } from '../uploads.ts';
import type { Color, Fill } from './color.ts';
import type { Outline } from './geometry.ts';
import { attr, kid, nameOf, kids, num, type Node, type Package } from './package.ts';

/** Photos above this are made smaller: they would slow down every drawing of the slide. */
const LARGE_BYTES = 3 * 1024 * 1024;
const LARGE_SIDE = 3000;
const MAX_SIDE = 2400;

const paint = ({ hex, alpha }: Color, name = 'fill') => `${name}="${hex}"${alpha < 1 ? ` ${name}-opacity="${alpha}"` : ''}`;

export class Painter {
  private saved = new Map<string, Promise<string | null>>();
  /** The `src` of every picture made, to put them in the design's library. */
  readonly sources = new Set<string>();

  constructor(private pkg: Package) {}

  private save(bytes: Uint8Array): Promise<string | null> {
    const key = createHash('sha1').update(bytes).digest('hex');
    let src = this.saved.get(key);
    if (!src) {
      src = saveUpload(bytes).then((name) => {
        if (name) this.sources.add(uploadSrc(name));
        return name && uploadSrc(name);
      });
      this.saved.set(key, src);
    }
    return src;
  }

  /** An outline with its fill and line, `pad` px larger than its box on every side. */
  async shape(outline: Outline, width: number, height: number, look: { fill?: Fill; line?: { color: Color; width: number; dash: boolean; head?: boolean; tail?: boolean } | null; flipH: boolean; flipV: boolean }, pad: number): Promise<string | null> {
    const { fill, line } = look;
    const [w, h] = [width + pad * 2, height + pad * 2];
    let defs = '';
    let color = 'fill="none"';
    if (!outline.open && fill?.kind === 'solid') color = paint(fill.color);
    if (!outline.open && fill?.kind === 'gradient') {
      defs = gradient(fill, width, height);
      color = 'fill="url(#g)"';
    }
    const marker = (at: 'start' | 'end') => (line?.[at === 'start' ? 'head' : 'tail'] ? ` marker-${at}="url(#m)"` : '');
    if (marker('start') || marker('end')) defs += `<marker id="m" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" ${paint(line!.color)}/></marker>`;
    const stroke = line ? `${paint(line.color, 'stroke')} stroke-width="${line.width}" stroke-linejoin="round"${line.dash ? ` stroke-dasharray="${line.width * 3} ${line.width * 2.5}"` : ''}${marker('start')}${marker('end')}` : '';
    const flip = `translate(${pad + (look.flipH ? width : 0)} ${pad + (look.flipV ? height : 0)}) scale(${look.flipH ? -1 : 1} ${look.flipV ? -1 : 1})`;
    return this.draw(`<defs>${defs}</defs><g transform="${flip}"><path d="${outline.d}" fill-rule="nonzero" ${color} ${stroke}/></g>`, w, h);
  }

  private async draw(content: string, w: number, h: number, widest = MAX_SIDE): Promise<string | null> {
    // Twice the size it has on the slide, so that it stays sharp on a large screen.
    const width = Math.max(1, Math.min(widest, MAX_SIDE, (MAX_SIDE * w) / Math.max(w, h), w * 2));
    try {
      return await this.save(await rasterizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${content}</svg>`, Math.ceil(width)));
    } catch {
      return null;
    }
  }

  /**
   * The picture an a:blipFill of `part` shows, for a box of width x height px: the file itself where
   * the canvas shows it the same way, otherwise drawn as it is seen. Null if it cannot be read
   * (a Windows drawing, EMF or WMF).
   */
  async picture(part: string, blipFill: Node, width: number, height: number, cut: { outline?: Outline | null; flipH?: boolean; flipV?: boolean } = {}): Promise<{ src: string; opacity: number } | null> {
    const blip = kid(blipFill, 'blip');
    const target = (await this.pkg.rels(part)).get(attr(blip, 'r:embed') ?? '')?.target;
    const bytes = target ? await this.pkg.bytes(target) : null;
    if (!bytes) return null;
    const size = imageSize(bytes);
    const mime = size && (bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : bytes[0] === 0x47 ? 'image/gif' : 'image/webp');
    if (!size || !mime || !size.width || !size.height) return null;
    const amount = kids(blip).find((n) => nameOf(n) === 'alphaModFix');
    const opacity = Math.min(1, (num(amount, 'amt') ?? 100_000) / 100_000);

    const crop = kid(blipFill, 'srcRect');
    const side = (name: string) => Math.min(0.99, (num(crop, name) ?? 0) / 100_000);
    const [l, t, r, b] = [side('l'), side('t'), side('r'), side('b')];
    const [seenW, seenH] = [Math.max(0.01, 1 - l - r), Math.max(0.01, 1 - t - b)];
    const stretched = Math.abs((size.width * seenW) / (size.height * seenH) / (width / height) - 1) > 0.02;
    const cropped = [l, t, r, b].some((v) => Math.abs(v) > 0.001);
    const large = bytes.length > LARGE_BYTES || Math.max(size.width, size.height) > LARGE_SIDE;
    if (!cut.outline && !cut.flipH && !cut.flipV && !stretched && !cropped && !large) {
      const src = await this.save(bytes);
      return src ? { src, opacity } : null;
    }
    const [w, h] = [width / seenW, height / seenH];
    const flip = cut.flipH || cut.flipV ? ` transform="translate(${cut.flipH ? width : 0} ${cut.flipV ? height : 0}) scale(${cut.flipH ? -1 : 1} ${cut.flipV ? -1 : 1})"` : '';
    const clip = cut.outline ? `<defs><clipPath id="c"><path d="${cut.outline.d}"/></clipPath></defs>` : '';
    const image = `<image x="${-l * w}" y="${-t * h}" width="${w}" height="${h}" preserveAspectRatio="none" href="data:${mime};base64,${Buffer.from(bytes).toString('base64')}"/>`;
    const src = await this.draw(`${clip}<g${flip}${cut.outline ? ' clip-path="url(#c)"' : ''}>${image}</g>`, width, height, Math.max(64, size.width * seenW));
    return src ? { src, opacity } : null;
  }
}

function gradient(fill: Extract<Fill, { kind: 'gradient' }>, w: number, h: number): string {
  const stops = fill.stops.map(({ at, color }) => `<stop offset="${at}" stop-color="${color.hex}" stop-opacity="${color.alpha}"/>`).join('');
  if (fill.radial) return `<radialGradient id="g" gradientUnits="userSpaceOnUse" cx="${w / 2}" cy="${h / 2}" r="${Math.hypot(w, h) / 2}">${stops}</radialGradient>`;
  const angle = (fill.angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const half = (w * Math.abs(cos) + h * Math.abs(sin)) / 2;
  return `<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="${w / 2 - cos * half}" y1="${h / 2 - sin * half}" x2="${w / 2 + cos * half}" y2="${h / 2 + sin * half}">${stops}</linearGradient>`;
}

