/**
 * The Style part of Properties: a second color the fill runs to, a border (for a text: an outline),
 * and the space between the letters and lines of a text.
 */
import { getState, type CanvasElement } from './canvas-view.ts';
import { commitSelected, editSelected, getSelected, onEditorSync } from './editor.ts';
import { hasBorder, hasGradient } from './render.ts';
import { fontSizeOf, heightFor, lineCount } from './text-size.ts';

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.querySelector<T>(`#style-${id}`)!;
const section = $<HTMLElement>('section');
const [gradient, to, angle] = [$('gradient'), $('to'), $<HTMLSelectElement>('angle')];
const [border, borderColor] = [$('border'), $('border-color')];
const [letters, lines] = [$('letters'), $('lines')];
const field = (input: HTMLElement) => input.closest<HTMLElement>('[data-field]')!;

const shortSide = () => Math.min(getState()?.width ?? 1080, getState()?.height ?? 1080);

function sync(el: CanvasElement | null): void {
  const [fills, edges] = [Boolean(el && hasGradient(el)), Boolean(el && hasBorder(el))];
  section.hidden = !fills && !edges;
  if (!el || section.hidden) return;
  const show = (input: HTMLInputElement | HTMLSelectElement, value: string) => {
    if (document.activeElement !== input || input.type === 'checkbox') input.value = value;
  };
  field(gradient).hidden = !fills;
  gradient.checked = Boolean(el.fillTo);
  for (const part of [to, angle]) field(part).hidden = !fills || !el.fillTo;
  show(to, /^#[0-9a-f]{6}$/i.test(el.fillTo ?? '') ? el.fillTo! : '#000000');
  show(angle, String(el.fillAngle ?? 90));

  const text = el.type === 'text';
  field(border).hidden = !edges;
  field(borderColor).hidden = !edges || !el.borderWidth;
  field(border).querySelector('span')!.textContent = text ? 'Outline' : 'Border';
  border.max = String(Math.max(8, Math.round(shortSide() * (text ? 0.02 : 0.04))));
  show(border, String(el.borderWidth ?? 0));
  show(borderColor, /^#[0-9a-f]{6}$/i.test(el.borderColor ?? '') ? el.borderColor! : '#000000');

  field(letters).hidden = !text;
  field(lines).hidden = !text || lineCount(el) < 2;
  show(letters, String(Math.round((el.letterSpacing ?? 0) * 100)));
  show(lines, String(el.lineSpacing ?? 1));
  for (const input of [border, letters, lines]) field(input).querySelector('output')!.textContent = input === lines ? `${input.value}×` : input === letters ? `${input.value}%` : `${input.value} px`;
}

/** A design color that differs from the ones given. */
function another(...not: (string | undefined)[]): string {
  const colors = getState()?.designSystem?.colors;
  const known = colors ? [colors.accent, colors.primary, colors.secondary, colors.text] : ['#f59e0b', '#111827'];
  return known.find((color) => /^#[0-9a-f]{6}$/i.test(color) && !not.some((other) => other?.toLowerCase() === color.toLowerCase())) ?? '#111827';
}

export function initStyle(): void {
  onEditorSync(sync);
  gradient.addEventListener('change', () => {
    const el = getSelected();
    if (el) void commitSelected({ fillTo: gradient.checked ? another(el.fill) : '' });
  });
  to.addEventListener('input', () => editSelected({ fillTo: to.value }));
  angle.addEventListener('change', () => void commitSelected({ fillAngle: Number(angle.value) }));

  border.addEventListener('input', () => {
    const el = getSelected();
    if (!el) return;
    editSelected({ borderWidth: Number(border.value), ...(el.borderColor ? {} : { borderColor: another(el.type === 'image' ? undefined : el.fill, el.fillTo) }) });
    sync(getSelected());
  });
  borderColor.addEventListener('input', () => editSelected({ borderColor: borderColor.value }));

  letters.addEventListener('input', () => {
    editSelected({ letterSpacing: Number(letters.value) / 100 });
    sync(getSelected());
  });
  lines.addEventListener('input', () => {
    const el = getSelected();
    const state = getState();
    if (!el || !state) return;
    // The letters keep their size: the box grows with the distance.
    const lineSpacing = Number(lines.value);
    const height = Math.min(state.height, Math.round(heightFor({ ...el, lineSpacing }, fontSizeOf(el)) * 100) / 100);
    editSelected({ lineSpacing, height, ...(el.rotation ? {} : { y: Math.max(0, Math.min(el.y, state.height - height)) }) });
    sync(getSelected());
  });
}
