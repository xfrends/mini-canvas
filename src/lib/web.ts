/**
 * Reading the web for the agent that works through an API (lib/llm-agent.ts). The agent CLIs bring
 * tools of their own for this.
 *
 * - readWebPage(url)   a public page as plain text, with the addresses of its links and pictures
 * - searchWeb(query)   search results from Tavily, for a service without a web search of its own
 */
import { parseHTML } from 'linkedom';
import { ImageError, fetchPublic } from './images.ts';

const MAX_PAGE_BYTES = 10 * 1024 * 1024; // what fetchPublic's message says
const MAX_PAGE_CHARS = 30_000;
const TIMEOUT_MS = 20_000;
const TAVILY = 'https://api.tavily.com/search';

const SKIPPED = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IFRAME', 'HEAD', 'SELECT', 'DIALOG']);
const BLOCKS = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'NAV', 'ASIDE', 'UL', 'OL', 'LI', 'TABLE', 'TR', 'BLOCKQUOTE', 'PRE', 'FIGURE', 'FIGCAPTION', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BR', 'HR', 'DT', 'DD', 'FORM']);

/** The web address `value` stands for on the page `base`; '' for anything else (#part, data:, javascript:). */
function addressOf(value: string | null, base: string): string {
  if (!value || value.startsWith('#')) return '';
  try {
    const url = new URL(value, base);
    return /^https?:$/.test(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

/** The text of a page, as Markdown: headings, list items, links and pictures. */
export function pageText(html: string, base: string): string {
  const { document } = parseHTML(html);
  const write = (node: Node): string => {
    if (node.nodeType === 3) return (node.textContent ?? '').replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    if (SKIPPED.has(tag) || el.hasAttribute('hidden')) return '';
    if (tag === 'IMG') {
      const src = addressOf(el.getAttribute('src') || el.getAttribute('data-src'), base);
      return src ? ` ![${(el.getAttribute('alt') ?? '').replace(/\s+/g, ' ').trim()}](${src}) ` : '';
    }
    const inner = [...el.childNodes].map((child) => write(child as Node)).join('');
    if (tag === 'A') {
      const href = addressOf(el.getAttribute('href'), base);
      return href && inner.trim() ? `[${inner.trim()}](${href})` : inner;
    }
    if (/^H[1-6]$/.test(tag)) return inner.trim() ? `\n\n${'#'.repeat(Number(tag[1]))} ${inner.trim()}\n` : '';
    if (tag === 'LI') return `\n- ${inner.trim()}`;
    if (tag === 'TD' || tag === 'TH') return `${inner.trim()} | `;
    return BLOCKS.has(tag) ? `\n${inner}\n` : inner;
  };
  const title = document.querySelector('title')?.textContent?.trim() ?? '';
  const about = document.querySelector('meta[name=description]')?.getAttribute('content')?.trim() ?? '';
  const picture = addressOf(document.querySelector('meta[property="og:image"]')?.getAttribute('content') ?? null, base);
  const body = write((document.body ?? document.documentElement) as unknown as Node)
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return [title && `Title: ${title}`, about && `Description: ${about}`, picture && `Main picture: ${picture}`, body].filter(Boolean).join('\n\n');
}

export async function readWebPage(address: string): Promise<string> {
  const { bytes, type } = await fetchPublic(address, { maxBytes: MAX_PAGE_BYTES, headers: { accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5' } });
  if (type && !/text\/|html|xml|json/i.test(type)) {
    throw new ImageError(`That address is not a web page (${type.split(';')[0]}).${type.startsWith('image/') ? ' Use import_image for a picture.' : ''}`, 415);
  }
  let decoder = new TextDecoder();
  try {
    decoder = new TextDecoder(type.match(/charset=["']?([\w-]+)/i)?.[1] ?? 'utf-8');
  } catch {
    /* an unknown charset -> read as UTF-8 */
  }
  const raw = decoder.decode(bytes);
  const text = /html|xml/i.test(type) || /^\s*<(!doctype|html)/i.test(raw) ? pageText(raw, address) : raw.trim();
  if (!text) throw new ImageError('The page has no text to read (it may be drawn by a script). Ask the user to paste the text.', 422);
  return text.length > MAX_PAGE_CHARS ? `${text.slice(0, MAX_PAGE_CHARS)}\n\n[The rest of the page was left out.]` : text;
}

export async function searchWeb(query: string, key: string): Promise<{ title: string; url: string; text: string }[]> {
  let res: Response;
  try {
    res = await fetch(TAVILY, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, max_results: 6 }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ImageError('The web search service could not be reached.', 502);
  }
  if (res.status === 401) throw new ImageError('The web search service refused the key set in Settings.', 502);
  if (res.status === 432 || res.status === 433) throw new ImageError('The allowance of the web search service is used up.', 502);
  if (!res.ok) throw new ImageError(`The web search service responded with ${res.status}.`, 502);
  const { results = [] } = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[] };
  return results.map(({ title, url, content }) => ({ title: String(title ?? ''), url: String(url ?? ''), text: String(content ?? '').slice(0, 1200) }));
}
