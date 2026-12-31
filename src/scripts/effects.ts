/**
 * The Effects tiles. In the Elements menu: light, texture and dots for the whole slide, each a layer
 * of its own; a ripple from the selected element, and a cursor that clicks it. In Properties: a glow,
 * shadow and corner marks, which are part of the selected element. The server works them out
 * (lib/effects.ts), exactly as it does when the agent asks for one.
 *
 * Most are on or off, so their tile is a switch, and those that are on are listed below the tiles
 * with their strength, color and direction. A ripple and a click happen at a moment: where the
 * playhead is.
 */
import { getRenderedCanvas, isVideoDesign, onCanvasChange, postAction, type CanvasElement } from './canvas-view.ts';
import { flushPending, getSelected, onSelectionChange, selectElement } from './editor.ts';
import { getHeldSelection } from './video.ts';

const tiles = [...document.querySelectorAll<HTMLButtonElement>('[data-effect]')];
const hint = document.querySelector<HTMLElement>('#effects-hint')!;

const looks = document.querySelector<HTMLElement>('#effect-looks')!;
const ownSection = document.querySelector<HTMLElement>('#effects-section')!;
const ownLooks = document.querySelector<HTMLElement>('#element-looks')!;
const everywhereRow = document.querySelector<HTMLElement>('#effects-everywhere')!;
const everywhere = everywhereRow.querySelector<HTMLInputElement>('input')!;

/** Effects of the whole slide, and those that belong to an element and are on or off. */
const FRAME = ['backdrop', 'dots', 'vignette', 'grain'];
const OWNED = ['glow', 'shadow', 'corners'];
/** The color an effect has when none was chosen (lib/effects.ts); the others are black or gray. */
const COLOR: Record<string, string> = { backdrop: 'primary', dots: 'text', glow: 'accent', corners: 'accent' };
const COLORS = { primary: 'Primary', secondary: 'Secondary', accent: 'Accent', text: 'Text', background: 'Background' };
const FROM = { 'top-left': 'Top left', 'top-right': 'Top right', top: 'Top', bottom: 'Bottom', center: 'Center' };

const TITLES: Record<string, string> = {
  backdrop: 'A soft wash of light over the background',
  vignette: 'Darker edges, over everything',
  grain: 'A fine film texture, over everything',
  glow: 'A soft light behind the selected element',
  shadow: 'A soft shadow under the selected element',
  dots: 'A quiet grid of dots over the background',
  corners: 'Four corner marks around the selected element',
  ripple: 'A ring through the dots from the selected element, at the playhead',
  click: 'A cursor that goes to the selected element and clicks it at the playhead. Again on another element = its next click',
};

const activeSlide = () => {
  const state = getRenderedCanvas()?.state;
  return state?.slides[state.activeSlide - 1];
};

/**
 * The selected element, if an effect can belong to it (not to another effect, a line between two
 * items or a cursor). While the canvas shows the moment of the playhead nothing is selected: then
 * it is the one that was, so an element can be picked first and the moment after it.
 */
function target(): CanvasElement | null {
  const el = getSelected() ?? activeSlide()?.elements.find((o) => o.id === getHeldSelection());
  return el && !el.effect && el.type !== 'connector' && !(el.type === 'polygon' && el.shape === 'cursor') ? el : null;
}

type Look = NonNullable<CanvasElement['look']>;

/** How an effect looks that is on: on the slide, or on the selected element. null = it is off. */
function present(effect: string): Look | null {
  const el = target();
  const own = OWNED.includes(effect) ? el?.effects?.[effect as 'glow' | 'shadow' | 'corners'] : undefined;
  if (own) return own;
  // Older designs have the glow, shadow and corners of an element as layers.
  const layer = activeSlide()?.elements.find((o) => o.effect === effect && (FRAME.includes(effect) || (OWNED.includes(effect) && el && o.from === el.id)));
  return layer ? (layer.look ?? {}) : null;
}

const onEverySlide = (effect: string) => !everywhereRow.hidden && everywhere.checked && FRAME.includes(effect);

function choice(name: string, options: Record<string, string>, value: string | undefined, change: (value: string) => void): HTMLSelectElement {
  const select = document.createElement('select');
  select.setAttribute('aria-label', name);
  select.append(...Object.entries(options).map(([key, label]) => new Option(label, key)));
  select.value = value ?? ''; // made before this was kept with it: nothing is chosen
  select.addEventListener('change', () => change(select.value));
  return select;
}

/** One effect that is on, with what can be set on it. */
function lookRow(effect: string, look: Look, owner: string | undefined): HTMLElement {
  const known = look.strength !== undefined; // not for a layer made before this was kept with it
  const { strength: strong, color: tint, from: side } = look;
  const set = (change: Look) =>
    void postAction({ action: 'add_effect', effect, target: owner, everywhere: onEverySlide(effect) || undefined, strength: strong, color: tint, from: side, ...change });
  const row = document.createElement('div');
  row.className = 'effect-look';
  row.dataset.look = effect;
  const name = document.createElement('span');
  name.textContent = effect[0]!.toUpperCase() + effect.slice(1);
  const strength = document.createElement('input');
  Object.assign(strength, { type: 'range', min: '0', max: '1', step: '0.1' });
  strength.value = String(strong ?? 0.5);
  strength.title = 'How visible it is';
  strength.setAttribute('aria-label', `${name.textContent}: strength`);
  strength.addEventListener('change', () => set({ strength: Number(strength.value) }));
  row.append(name, strength);
  if (COLOR[effect]) row.append(choice(`${name.textContent}: color`, COLORS, known ? (tint ?? COLOR[effect]) : undefined, (color) => set({ color })));
  if (effect === 'backdrop') row.append(choice('Backdrop: comes from', FROM, known ? (side ?? 'top-left') : undefined, (from) => set({ from })));
  return row;
}

/** What a list shows now: its rows are only made anew when that changes, so a slider keeps its focus. */
const listed = new Map<HTMLElement, string>();
function syncLooks(list: HTMLElement, effects: string[], owner?: string): void {
  const on = effects.flatMap((effect) => {
    const look = present(effect);
    return look ? [{ effect, look }] : [];
  });
  const key = JSON.stringify([owner, on]);
  list.hidden = on.length === 0;
  if (key === listed.get(list)) return;
  listed.set(list, key);
  const focused = list.contains(document.activeElement) ? document.activeElement!.getAttribute('aria-label') : null;
  list.replaceChildren(...on.map(({ effect, look }) => lookRow(effect, look, owner)));
  if (focused) list.querySelector<HTMLElement>(`[aria-label="${focused}"]`)?.focus();
}

/** Second of the active scene the playhead is at (the timeline keeps the second of the video on the body). */
function playhead(): number {
  const state = getRenderedCanvas()?.state;
  if (!state) return 0;
  const start = state.slides.slice(0, state.activeSlide - 1).reduce((sum, s) => sum + s.duration, 0);
  const at = (Number(document.body.dataset.playhead) || 0) - start;
  return Math.round(Math.max(0, Math.min(at, activeSlide()!.duration - 0.05)) * 1000) / 1000;
}

function sync(): void {
  const el = target();
  const state = getRenderedCanvas()?.state;
  for (const tile of tiles) {
    const effect = tile.dataset.effect!;
    const needs = !FRAME.includes(effect) && !el;
    tile.disabled = needs;
    tile.title = needs ? `${TITLES[effect]}. Select an element first` : TITLES[effect]!;
    if (FRAME.includes(effect) || OWNED.includes(effect)) tile.setAttribute('aria-pressed', String(Boolean(present(effect))));
  }
  hint.textContent =
    'For the whole slide. Glow, shadow and corners of one element are in Properties, when it is selected.' +
    (state && isVideoDesign(state) ? ` Ripple and cursor click ${el ? 'go with the selected element, where the playhead is' : 'need a selected element'}.` : '');
  ownSection.hidden = !el;
  everywhereRow.hidden = (state?.slides.length ?? 1) < 2;
  syncLooks(looks, FRAME);
  syncLooks(ownLooks, OWNED, el?.id);
}

async function apply(effect: string): Promise<void> {
  await flushPending();
  const el = target();
  if (!FRAME.includes(effect) && !el) return;
  const on = present(effect) !== null;
  if (on && onEverySlide(effect)) {
    const ids = getRenderedCanvas()!.state.slides.flatMap((slide) => slide.elements.filter((o) => o.effect === effect).map((o) => o.id));
    await postAction({ action: 'delete_elements', ids });
  } else if (on) await postAction({ action: 'remove_effect', effect, target: FRAME.includes(effect) ? undefined : el!.id });
  else if (effect === 'click') await postAction({ action: 'add_click', target: el!.id, at: playhead() });
  else if (onEverySlide(effect)) await postAction({ action: 'add_effect', effect, everywhere: true });
  else await postAction({ action: 'add_effect', effect, target: FRAME.includes(effect) ? undefined : el!.id, at: effect === 'ripple' ? playhead() : undefined });
  // The change ended the playhead's picture: back to the element, ready for the next effect.
  if (el && !getSelected()) selectElement(el.id);
}

export function initEffects(): void {
  // One after another; a double click on a tile must not add two.
  const waiting = new Set<string>();
  let last: Promise<void> = Promise.resolve();
  for (const tile of tiles) {
    const effect = tile.dataset.effect!;
    tile.addEventListener('click', () => {
      if (waiting.has(effect)) return;
      waiting.add(effect);
      last = last
        .then(() => apply(effect))
        .catch(() => undefined)
        .finally(() => waiting.delete(effect));
    });
  }
  onSelectionChange(sync);
  onCanvasChange(sync);
  document.addEventListener('mini-canvas:preview-closed', sync);
  sync();
}
