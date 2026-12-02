/**
 * Images the agent (or an API client) can bring onto the canvas without a manual upload:
 *
 * - importImage(url)   download an image from the web into data/uploads/
 * - searchStock(query) find stock photos (Pexels and/or Unsplash, whichever has an API key)
 * - drawSvg(svg)       turn SVG markup into a PNG in data/uploads/
 *
 * All three end in the same place as a user upload, so the result is used like any other
 * uploaded image: an `image` element with the returned `src`.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { DOMParser } from 'linkedom';
import { rasterizeSvg } from './render-png.ts';
import { MAX_UPLOAD_BYTES, saveUpload, uploadSrc } from './uploads.ts';
import './env.ts';

/** A failure the caller should see as is; `status` is the HTTP status for the API routes. */
export class ImageError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export interface SavedImage {
  /** Use as `src` of an `image` element. */
  src: string;
  width: number;
  height: number;
}

const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;
const MAX_SVG_CHARS = 200_000;

// ---------- Image size from the file header ----------

/** Pixel size of a PNG, JPEG, GIF or WebP; null if it can't be read. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
  try {
    if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') return { width: view.getUint32(16), height: view.getUint32(20) };
    if (ascii(0, 3) === 'GIF') return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
      const kind = ascii(12, 16);
      if (kind === 'VP8X') {
        const read24 = (at: number) => bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);
        return { width: read24(24) + 1, height: read24(27) + 1 };
      }
      if (kind === 'VP8 ') return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
      if (kind === 'VP8L') {
        const bits = view.getUint32(21, true);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      return null;
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      // JPEG: walk the segments to the first start-of-frame marker.
      let at = 2;
      while (at + 9 < bytes.length) {
        if (bytes[at] !== 0xff) return null;
        const marker = bytes[at + 1]!;
        const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isFrame) return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
        at += 2 + view.getUint16(at + 2);
      }
    }
  } catch {
    /* truncated file */
  }
  return null;
}

async function store(bytes: Uint8Array): Promise<SavedImage> {
  if (bytes.length > MAX_UPLOAD_BYTES) throw new ImageError('The image is larger than 10 MB.', 413);
  const size = imageSize(bytes);
  const name = size && size.width > 0 && size.height > 0 ? await saveUpload(bytes) : null;
  if (!name || !size) throw new ImageError('Not a usable image. Supported: PNG, JPEG, GIF, WebP and SVG.', 415);
  return { src: uploadSrc(name), ...size };
}

// ---------- Fetching from the web ----------

/** True for addresses that are not on the public internet (loopback, private ranges, link-local, ...). */
function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number) as [number, number];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  const v6 = address.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPrivateAddress(v6.slice(7));
  return v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith('ff');
}

/**
 * Only public http(s) addresses may be fetched: the server sits inside a private network, and
 * a URL chosen by an agent or a web page must not be able to reach other machines there.
 */
async function assertPublic(url: URL): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ImageError('Only http(s) addresses can be fetched.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((entry) => entry.address);
  } catch {
    throw new ImageError(`The host ${url.hostname} could not be found.`, 502);
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new ImageError('That address points to a private or local network and cannot be fetched.', 403);
  }
}

/** GET a public URL, following redirects by hand so every hop is checked; the body is capped at `maxBytes`. */
async function fetchPublic(
  address: string,
  options: { headers?: Record<string, string>; maxBytes: number },
): Promise<{ bytes: Uint8Array; type: string }> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new ImageError('Not a valid URL.');
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublic(url);
    let res: Response;
    try {
      res = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        // Generic identity; no user data is sent.
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; MiniCanvas)', accept: 'image/*,*/*;q=0.5', ...options.headers },
      });
    } catch {
      throw new ImageError(`${url.hostname} could not be reached.`, 502);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url);
      continue;
    }
    if (!res.ok) throw new ImageError(`${url.hostname} responded with ${res.status}.`, 502);
    if (Number(res.headers.get('content-length') ?? 0) > options.maxBytes) {
      throw new ImageError('The file is larger than 10 MB.', 413);
    }
    // Read in chunks so an oversized body is cut off instead of filling memory.
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.length;
      if (total > options.maxBytes) throw new ImageError('The file is larger than 10 MB.', 413);
      chunks.push(chunk);
    }
    return { bytes: Buffer.concat(chunks), type: res.headers.get('content-type') ?? '' };
  }
  throw new ImageError('Too many redirects.', 502);
}

/** Download an image from the web into the uploads folder. SVG files are converted to PNG. */
export async function importImage(address: string): Promise<SavedImage> {
  const { bytes, type } = await fetchPublic(address, { maxBytes: MAX_UPLOAD_BYTES });
  const head = new TextDecoder().decode(bytes.slice(0, 600)).trimStart().toLowerCase();
  if (type.includes('svg') || head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return drawSvg(new TextDecoder().decode(bytes));
  }
  if (type.includes('text/html')) {
    throw new ImageError('That address is a web page, not an image. Use the direct address of the image file.', 415);
  }
  return store(bytes);
}

// ---------- SVG -> PNG ----------

const DROPPED = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed', 'audio', 'video', 'link', 'meta']);
const SAFE_DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,/i;

/**
 * Reduce SVG markup to plain drawing: no scripts, no embedded HTML, and nothing that points
 * outside the file (only in-document "#id" references and inline raster data are kept).
 */
function cleanSvg(markup: string): string {
  if (markup.length > MAX_SVG_CHARS) throw new ImageError(`The SVG is too long (maximum ${MAX_SVG_CHARS} characters).`, 413);
  const document = new DOMParser().parseFromString(markup, 'image/svg+xml');
  const root = document.documentElement;
  if (!root || root.tagName.toLowerCase() !== 'svg') throw new ImageError('The markup must be a single <svg> element.');

  for (const el of [root, ...root.querySelectorAll('*')]) {
    const tag = el.tagName.toLowerCase();
    if (DROPPED.has(tag)) {
      el.remove();
      continue;
    }
    for (const { name, value } of [...el.attributes]) {
      const attr = name.toLowerCase();
      if (attr.startsWith('on')) el.removeAttribute(name);
      else if (attr === 'href' || attr === 'xlink:href') {
        const inside = value.trim().startsWith('#') || (tag === 'image' && SAFE_DATA_IMAGE.test(value.trim()));
        if (!inside) el.removeAttribute(name);
      } else if (/url\(\s*['"]?(?!#)/i.test(value)) el.removeAttribute(name); // url(...) to anything but #id
    }
    if (tag === 'image' && !el.hasAttribute('href') && !el.hasAttribute('xlink:href')) el.remove();
    if (tag === 'style' && /@import|url\(\s*['"]?(?!#)/i.test(el.textContent ?? '')) el.remove();
  }
  if (!root.getAttribute('xmlns')) root.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  if (!root.getAttribute('viewBox') && !(root.getAttribute('width') && root.getAttribute('height'))) {
    throw new ImageError('The <svg> needs a viewBox (or width and height) so its size is known.');
  }
  return root.toString();
}

/**
 * Draw SVG markup into a PNG in the uploads folder. `width` is the PNG width in px (the height
 * follows the SVG's aspect ratio); draw it at least as wide as it will appear on the canvas.
 */
export async function drawSvg(markup: string, width = 1200): Promise<SavedImage> {
  const svg = cleanSvg(markup);
  let png: Buffer;
  try {
    png = await rasterizeSvg(svg, Math.min(2400, Math.max(16, Math.round(width))));
  } catch (err) {
    throw new ImageError(`The SVG could not be drawn: ${err instanceof Error ? err.message : String(err)}`);
  }
  return store(png);
}

// ---------- Stock photos ----------

export type Orientation = 'landscape' | 'portrait' | 'square';

export interface StockPhoto {
  /** Pass this to importImage / import_image. */
  url: string;
  width: number;
  height: number;
  description: string;
  /** Who to credit, e.g. "Photo by Jane Doe on Pexels". */
  credit: string;
  /** The photo's page on the provider's site. */
  page: string;
  provider: 'pexels' | 'unsplash';
}

const keys = () => ({
  pexels: process.env.PEXELS_API_KEY?.trim() || '',
  unsplash: process.env.UNSPLASH_ACCESS_KEY?.trim() || '',
});

/** Which stock providers are configured. */
export const stockProviders = () =>
  (Object.entries(keys()) as [StockPhoto['provider'], string][]).filter(([, key]) => key).map(([name]) => name);

async function getJson(url: string, headers: Record<string, string>, provider: string): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new ImageError(`${provider} could not be reached.`, 502);
  }
  if (res.status === 401 || res.status === 403) throw new ImageError(`${provider} rejected the API key.`, 502);
  if (res.status === 429) throw new ImageError(`${provider}'s request limit has been reached. Try again later.`, 502);
  if (!res.ok) throw new ImageError(`${provider} responded with ${res.status}.`, 502);
  return res.json();
}

async function searchPexels(key: string, query: string, orientation: Orientation | undefined, count: number): Promise<StockPhoto[]> {
  const params = new URLSearchParams({ query, per_page: String(count), ...(orientation ? { orientation } : {}) });
  const body = await getJson(`https://api.pexels.com/v1/search?${params}`, { authorization: key }, 'Pexels');
  return (body.photos ?? []).map((photo: any) => ({
    url: String(photo.src?.large2x ?? photo.src?.large ?? photo.src?.original),
    width: Number(photo.width),
    height: Number(photo.height),
    description: String(photo.alt ?? ''),
    credit: `Photo by ${photo.photographer} on Pexels`,
    page: String(photo.url),
    provider: 'pexels' as const,
  }));
}

async function searchUnsplash(key: string, query: string, orientation: Orientation | undefined, count: number): Promise<StockPhoto[]> {
  const params = new URLSearchParams({
    query,
    per_page: String(count),
    ...(orientation ? { orientation: orientation === 'square' ? 'squarish' : orientation } : {}),
  });
  const body = await getJson(
    `https://api.unsplash.com/search/photos?${params}`,
    { authorization: `Client-ID ${key}`, 'accept-version': 'v1' },
    'Unsplash',
  );
  return (body.results ?? []).map((photo: any) => ({
    url: String(photo.urls?.regular ?? photo.urls?.full),
    width: Number(photo.width),
    height: Number(photo.height),
    description: String(photo.alt_description ?? photo.description ?? ''),
    credit: `Photo by ${photo.user?.name} on Unsplash`,
    page: String(photo.links?.html ?? ''),
    provider: 'unsplash' as const,
  }));
}

/**
 * Search stock photos on every configured provider. Needs PEXELS_API_KEY and/or
 * UNSPLASH_ACCESS_KEY (free keys from pexels.com/api and unsplash.com/developers).
 */
export async function searchStock(query: string, options: { orientation?: Orientation; count?: number } = {}): Promise<StockPhoto[]> {
  const { pexels, unsplash } = keys();
  if (!pexels && !unsplash) {
    throw new ImageError(
      'Stock photo search is not set up on this server (no PEXELS_API_KEY or UNSPLASH_ACCESS_KEY). ' +
        'An image can still be imported from a direct URL, or drawn as SVG.',
      501,
    );
  }
  const count = Math.min(15, Math.max(1, Math.round(options.count ?? 6)));
  const searches = [
    pexels ? searchPexels(pexels, query, options.orientation, count) : null,
    unsplash ? searchUnsplash(unsplash, query, options.orientation, count) : null,
  ].filter((search): search is Promise<StockPhoto[]> => search !== null);
  const settled = await Promise.allSettled(searches);
  const photos = settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
  const failure = settled.find((result) => result.status === 'rejected');
  // One provider failing is fine as long as another answered.
  if (photos.length === 0 && failure?.status === 'rejected') throw failure.reason;
  return photos.filter((photo) => /^https:\/\//.test(photo.url)).slice(0, count);
}
