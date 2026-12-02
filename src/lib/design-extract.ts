/**
 * Guesses a design system from a website: fetches its HTML and CSS, then
 * counts the most frequently used colors and typefaces.
 *
 * This is a heuristic, not a perfect analysis — the result is shown in the form so
 * the user can review and correct it before saving.
 */
import { DEFAULT_COLORS, type DesignSystem } from './design-system.ts';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_STYLESHEETS = 6;
const TIMEOUT_MS = 10_000;

export class ExtractError extends Error {}

async function fetchText(url: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // Generic identity; no user data is sent.
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; MiniCanvas)', accept: 'text/html,text/css,*/*' },
    });
  } catch {
    throw new ExtractError('The website could not be reached.');
  }
  if (!res.ok) throw new ExtractError(`The website responded with ${res.status}.`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return new TextDecoder().decode(bytes.slice(0, MAX_BYTES));
}

// ---------- Colors ----------

type Rgb = [number, number, number];

const toHex = ([r, g, b]: Rgb) => '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('');

function parseHex(hex: string): Rgb | null {
  let h = hex.slice(1);
  if (h.length === 3 || h.length === 4) h = [...h.slice(0, 3)].map((c) => c + c).join('');
  if (h.length !== 6 && h.length !== 8) return null;
  const n = parseInt(h.slice(0, 6), 16);
  return Number.isNaN(n) ? null : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** All colors (#hex and rgb()) in the CSS text, as #rrggbb. */
function colorsIn(css: string): string[] {
  const found: string[] = [];
  for (const m of css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
    const rgb = parseHex(m[0]);
    if (rgb) found.push(toHex(rgb));
  }
  for (const m of css.matchAll(/rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/g)) {
    const rgb = [m[1], m[2], m[3]].map(Number) as Rgb;
    if (rgb.every((n) => n <= 255)) found.push(toHex(rgb));
  }
  return found;
}

function saturation([r, g, b]: Rgb): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}
const luminance = ([r, g, b]: Rgb) => (0.299 * r + 0.587 * g + 0.114 * b) / 255;
const distance = (a: Rgb, b: Rgb) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The first color in a `prop` declaration inside a rule for `selector` (e.g. body). */
function declaredColor(css: string, selector: string, prop: RegExp): string | null {
  const rule = new RegExp(`(?:^|[},\\s])${selector}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'gi');
  for (const m of css.matchAll(rule)) {
    for (const decl of m[1]!.split(';')) {
      const [name, ...rest] = decl.split(':');
      if (name && prop.test(name.trim())) {
        const first = colorsIn(rest.join(':'))[0];
        if (first) return first;
      }
    }
  }
  return null;
}

/** Value of a CSS variable whose name contains one of the keywords (e.g. --primary). */
function variableColor(css: string, keywords: string[]): string | null {
  for (const key of keywords) {
    const m = css.match(new RegExp(`--[\\w-]*${key}[\\w-]*\\s*:\\s*([^;}]+)`, 'i'));
    const first = m ? colorsIn(m[1]!)[0] : undefined;
    if (first) return first;
  }
  return null;
}

// ---------- Fonts ----------

function fontCategory(css: string): { family: DesignSystem['fontFamily']; names: string[] } {
  const counts = new Map<string, number>();
  for (const m of css.matchAll(/font-family\s*:\s*([^;}]+)/gi)) {
    const first = m[1]!.split(',')[0]!.trim().replace(/^['"]|['"]$/g, '');
    if (!first || first.startsWith('var(') || /^(inherit|initial|unset)$/i.test(first)) continue;
    counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  const names = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const top = (names[0] ?? '').toLowerCase();
  const family = /mono|courier|consolas|menlo|code/.test(top)
    ? 'mono'
    : /(^|[^-])serif|georgia|times|garamond|playfair|merriweather|lora|baskerville/.test(top) && !/sans/.test(top)
      ? 'serif'
      : 'sans';
  return { family, names: names.slice(0, 3) };
}

// ---------- Entry point ----------

const meta = (html: string, name: string) =>
  html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i'))?.[1] ??
  html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:name|property)=["']${name}["']`, 'i'))?.[1] ??
  '';

const decodeEntities = (text: string) =>
  text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

export async function extractDesignSystem(rawUrl: string): Promise<DesignSystem & { detectedColors: number }> {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
  } catch {
    throw new ExtractError('The website address is not valid.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ExtractError('Only http/https addresses.');

  const html = await fetchText(url.href);

  // CSS = <style> on the page + a few linked stylesheets + style attributes.
  let css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n');
  css += '\n' + [...html.matchAll(/\sstyle=["']([^"']*)["']/gi)].map((m) => `x{${m[1]}}`).join('\n');
  const links = [...html.matchAll(/<link[^>]+>/gi)]
    .map((m) => m[0])
    .filter((tag) => /rel=["']?[^"'>]*stylesheet/i.test(tag))
    .map((tag) => tag.match(/href=["']([^"']+)["']/i)?.[1])
    .filter((href): href is string => Boolean(href))
    .slice(0, MAX_STYLESHEETS);
  const sheets = await Promise.all(
    links.map((href) => fetchText(new URL(href, url).href).catch(() => '')), // stylesheet failed -> skipped
  );
  css += '\n' + sheets.join('\n');

  // Sort colors by how often they appear.
  const counts = new Map<string, number>();
  for (const c of colorsIn(css)) counts.set(c, (counts.get(c) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);

  const background =
    declaredColor(css, '(?:html|body|:root)', /^background(-color)?$/i) ??
    variableColor(css, ['background', 'bg']) ??
    DEFAULT_COLORS.background;
  const bgRgb = parseHex(background)!;
  const text =
    declaredColor(css, '(?:html|body)', /^color$/i) ??
    variableColor(css, ['foreground', 'text']) ??
    (luminance(bgRgb) < 0.5 ? '#f8fafc' : '#111827');

  // Brand colors = the most frequent "colorful" (non-gray) colors that differ enough from each other.
  const themeColor = colorsIn(meta(html, 'theme-color'))[0];
  const brand: string[] = [];
  const consider = (c: string | null | undefined) => {
    const rgb = c ? parseHex(c) : null;
    if (!c || !rgb || saturation(rgb) < 0.25 || luminance(rgb) > 0.95) return;
    if (brand.every((b) => distance(parseHex(b)!, rgb) > 60)) brand.push(c);
  };
  consider(variableColor(css, ['primary', 'brand']));
  consider(variableColor(css, ['secondary']));
  consider(variableColor(css, ['accent']));
  consider(themeColor);
  for (const c of ranked) {
    if (brand.length >= 3) break;
    consider(c);
  }

  const fonts = fontCategory(css);
  const title = decodeEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '');
  const description = decodeEntities(meta(html, 'description') || meta(html, 'og:description'));

  const notes = [
    `Taken from ${url.href}`,
    title && `Site title: ${title}`,
    description && `Description: ${description}`,
    fonts.names.length > 0 && `Detected fonts: ${fonts.names.join(', ')}`,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    name: (decodeEntities(meta(html, 'og:site_name')) || title || url.hostname).slice(0, 80),
    source: url.href.slice(0, 300),
    colors: {
      background,
      text,
      primary: brand[0] ?? DEFAULT_COLORS.primary,
      secondary: brand[1] ?? DEFAULT_COLORS.secondary,
      accent: brand[2] ?? brand[0] ?? DEFAULT_COLORS.accent,
    },
    fontFamily: fonts.family,
    notes,
    detectedColors: brand.length,
  };
}
