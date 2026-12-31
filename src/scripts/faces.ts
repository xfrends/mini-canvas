/** The font files that come with the app (fonts/), and telling the browser about them. For the editor and for shared videos. */
import { FONT_STACKS, fitTexts, type CanvasElement } from './render.ts';

const FILES = import.meta.glob<string>('../../fonts/*.ttf', { query: '?url&no-inline', import: 'default', eager: true });

export interface Face {
  family: string;
  weight: '400' | '700';
  style: 'normal' | 'italic';
  url: string;
}

/** "LiberationSerif-BoldItalic.ttf" -> Liberation Serif, bold, italic. */
export const FACES = Object.entries(FILES).map(([file, url]): Face => {
  const [family, look] = file.slice(file.lastIndexOf('/') + 1, -'.ttf'.length).split('-') as [string, string];
  return { family: family.replace(/(?<=[a-z])(?=[A-Z])/g, ' '), weight: look.startsWith('Bold') ? '700' : '400', style: look.endsWith('Italic') ? 'italic' : 'normal', url };
});

export const familyOf = (stack: string) => stack.split(',')[0]!.replaceAll('"', '').trim();

/** Tell the browser about the fonts (it fetches one when it is used), and fit texts again when one arrives. */
export function addFonts(): void {
  for (const { family, weight, style, url } of FACES) document.fonts.add(new FontFace(family, `url("${url}")`, { weight, style }));
  document.fonts.addEventListener('loadingdone', () => fitTexts(document));
}

/** Fetch these typefaces now, regular and bold. */
export async function loadFonts(names: CanvasElement['fontFamily'][]): Promise<void> {
  await Promise.allSettled(names.flatMap((name) => [400, 700].map((weight) => document.fonts.load(`${weight} 16px "${familyOf(FONT_STACKS[name])}"`))));
}
