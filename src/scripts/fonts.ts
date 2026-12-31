/**
 * The fonts of the canvas. They come with the app (fonts/) and the server draws with the same files,
 * so a design has the same letters on every computer and phone, and in every download.
 */
import { onCanvasChange } from './canvas-view.ts';
import { FONT_STACKS, fitTexts } from './render.ts';

const FILES = import.meta.glob<string>('../../fonts/*.ttf', { query: '?url&no-inline', import: 'default', eager: true });

interface Face {
  family: string;
  weight: '400' | '700';
  style: 'normal' | 'italic';
  url: string;
}

/** "LiberationSerif-BoldItalic.ttf" -> Liberation Serif, bold, italic. */
const FACES = Object.entries(FILES).map(([file, url]): Face => {
  const [family, look] = file.slice(file.lastIndexOf('/') + 1, -'.ttf'.length).split('-') as [string, string];
  return { family: family.replace(/(?<=[a-z])(?=[A-Z])/g, ' '), weight: look.startsWith('Bold') ? '700' : '400', style: look.endsWith('Italic') ? 'italic' : 'normal', url };
});

const familyOf = (stack: string) => stack.split(',')[0]!.replaceAll('"', '').trim();

/** Tell the browser about the fonts (it fetches one when it is used), and fit texts again when one arrives. */
export function initFonts(): void {
  for (const { family, weight, style, url } of FACES) document.fonts.add(new FontFace(family, `url("${url}")`, { weight, style }));
  document.fonts.addEventListener('loadingdone', () => fitTexts(document));
  // The subtitles of the preview are measured before they are drawn, so their font must be there already.
  onCanvasChange((state) => {
    if (!state.captions) return;
    for (const weight of [400, 700]) void document.fonts.load(`${weight} 16px "${familyOf(FONT_STACKS[state.captions.font ?? 'sans'])}"`);
  });
}

const dataUrls = new Map<string, Promise<string>>();
function dataUrl(url: string): Promise<string> {
  let found = dataUrls.get(url);
  if (!found) {
    found = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load a font.');
        return res.blob();
      })
      .then(
        (blob) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = () => reject(new Error('Failed to read a font.'));
            reader.readAsDataURL(blob);
          }),
      );
    found.catch(() => dataUrls.delete(url)); // tried again next time
    dataUrls.set(url, found);
  }
  return found;
}

/** The fonts the texts in `root` use, as CSS that holds the fonts themselves: an SVG drawn as a picture cannot load any. */
export async function embeddedFonts(root: Element): Promise<string> {
  const used = new Set<Face>();
  for (const text of root.querySelectorAll('text')) {
    const inherited = (name: string) => text.closest(`[${name}]`)?.getAttribute(name) ?? '';
    const family = familyOf(inherited('font-family'));
    const weight = Number(inherited('font-weight') || 400) >= 600 ? '700' : '400';
    const style = inherited('font-style') === 'italic' ? 'italic' : 'normal';
    const face = FACES.find((f) => f.family === family && f.weight === weight && f.style === style);
    if (face) used.add(face);
  }
  const rules = await Promise.all([...used].map(async ({ family, weight, style, url }) => `@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};src:url("${await dataUrl(url)}")}`));
  return rules.join('');
}
