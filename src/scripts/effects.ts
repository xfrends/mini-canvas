/**
 * The Effects tiles in the Elements menu: the dots background, corner marks around an element, a
 * ripple from it, and a cursor that clicks it. The server draws them (lib/effects.ts), exactly as
 * it does when the agent asks for one.
 *
 * Dots and corners are on or off, so their tile is a switch. A ripple and a click happen at a
 * moment: where the playhead is.
 */
import { getRenderedCanvas, isVideoDesign, onCanvasChange, postAction, type CanvasElement } from './canvas-view.ts';
import { flushPending, getSelected, onSelectionChange, selectElement } from './editor.ts';
import { getHeldSelection } from './video.ts';

const tiles = [...document.querySelectorAll<HTMLButtonElement>('[data-effect]')];
const hint = document.querySelector<HTMLElement>('#effects-hint')!;

const TITLES: Record<string, string> = {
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

/** What the tile would switch off: the effect as it is on the slide now. */
const present = (effect: string) =>
  activeSlide()?.elements.find((el) => (effect === 'dots' && el.effect === 'dots') || (effect === 'corners' && el.effect === 'corners' && el.from === target()?.id));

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
    const needs = effect !== 'dots' && !el;
    tile.disabled = needs;
    tile.title = needs ? `${TITLES[effect]}. Select an element first` : TITLES[effect]!;
    if (effect === 'dots' || effect === 'corners') tile.setAttribute('aria-pressed', String(Boolean(present(effect))));
  }
  hint.textContent = !el
    ? 'Select an element on the canvas to use the other effects.'
    : state && isVideoDesign(state)
      ? 'Added to the selected element. Ripple and Cursor click happen where the playhead is.'
      : 'Corners go around the selected element.';
}

async function apply(effect: string): Promise<void> {
  await flushPending();
  const el = target();
  if (effect !== 'dots' && !el) return;
  const on = present(effect);
  if (on) await postAction({ action: 'delete_element', id: on.id });
  else if (effect === 'click') await postAction({ action: 'add_click', target: el!.id, at: playhead() });
  else await postAction({ action: 'add_effect', effect, target: effect === 'dots' ? undefined : el!.id, at: effect === 'ripple' ? playhead() : undefined });
  // The change ended the playhead's picture: back to the element, ready for the next effect.
  if (el && !getSelected()) selectElement(el.id);
}

export function initEffects(): void {
  let busy = false; // a double click must not add two
  for (const tile of tiles) {
    tile.addEventListener('click', () => {
      if (busy) return;
      busy = true;
      void apply(tile.dataset.effect!).finally(() => (busy = false));
    });
  }
  onSelectionChange(sync);
  onCanvasChange(sync);
  document.addEventListener('mini-canvas:preview-closed', sync);
  sync();
}
