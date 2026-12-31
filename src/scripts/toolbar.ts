/**
 * Contextual floating toolbar: its contents change to match the selected layer.
 * - text          : font, size, color, bold/italic/underline/strikethrough, uppercase, alignment
 * - rectangle     : color, rounded corners
 * - picture       : rounded corners
 * - line / arrow  : color, thickness, direction
 * - connector     : color, thickness, arrowhead
 * - other shapes, table, chart : color
 * - all           : transparency, position (align to the canvas)
 * - several       : line them up with each other, equal spacing
 *
 * Each control is tagged data-for="<type list>"; those that don't match are hidden.
 * Saving still goes through editor.ts.
 */
import { fontSizeOf, heightFor } from './text-size.ts';
import { turnedBox } from './turn.ts';
import { getState, type CanvasElement } from './canvas-view.ts';
import type { Arrangement } from './arrange.ts';
import { arrangeSelected, commitSelected, editSelected, getSelected, getSelectedIds, isGroup, onEditorSync, toggleGroup } from './editor.ts';

const toolbar = document.querySelector<HTMLElement>('.toolbar')!;
const context = document.querySelector<HTMLElement>('#tb-context')!;
const many = document.querySelector<HTMLElement>('#tb-many')!;
const count = document.querySelector<HTMLElement>('#tb-count')!;
const groupBtn = document.querySelector<HTMLButtonElement>('#tb-group')!;
const arrangeButtons = [...many.querySelectorAll<HTMLButtonElement>('[data-arrange]')];
const fontSelect = document.querySelector<HTMLSelectElement>('#tb-font')!;
const sizeInput = document.querySelector<HTMLInputElement>('#tb-size')!;
const sizeDec = document.querySelector<HTMLButtonElement>('#tb-size-dec')!;
const sizeInc = document.querySelector<HTMLButtonElement>('#tb-size-inc')!;
const fillInput = document.querySelector<HTMLInputElement>('#tb-fill')!;
const swatch = document.querySelector<HTMLElement>('#tb-swatch')!;
const alignBtn = document.querySelector<HTMLButtonElement>('#tb-align')!;
const radiusInput = document.querySelector<HTMLInputElement>('#tb-radius')!;
const radiusOut = document.querySelector<HTMLOutputElement>('#tb-radius-out')!;
const opacityInput = document.querySelector<HTMLInputElement>('#tb-opacity')!;
const opacityOut = document.querySelector<HTMLOutputElement>('#tb-opacity-out')!;
const strokeInput = document.querySelector<HTMLInputElement>('#tb-stroke')!;
const strokeOut = document.querySelector<HTMLOutputElement>('#tb-stroke-out')!;
const directionBtn = document.querySelector<HTMLButtonElement>('#tb-direction')!;
const arrowBtn = document.querySelector<HTMLButtonElement>('#tb-arrow')!;
const dashBtn = document.querySelector<HTMLButtonElement>('#tb-dash')!;
const bothBtn = document.querySelector<HTMLButtonElement>('#tb-both')!;
/** Controls that only apply to certain types (data-for attribute = type list). */
const typed = [...context.querySelectorAll<HTMLElement>('[data-for]')];

const DIRECTIONS: CanvasElement['direction'][] = [
  'right',
  'down-right',
  'down',
  'down-left',
  'left',
  'up-left',
  'up',
  'up-right',
];

type ToggleKey = 'bold' | 'italic' | 'underline' | 'strike' | 'uppercase';
const toggles = [...document.querySelectorAll<HTMLButtonElement>('[data-toggle]')];

const ALIGN_ORDER: CanvasElement['align'][] = ['left', 'center', 'right'];
const ALIGN_LABEL: Record<CanvasElement['align'], string> = {
  left: 'Align left',
  center: 'Align center',
  right: 'Align right',
};
const MIN_FONT = 4;


/** Convert any CSS color to #rrggbb for <input type="color">. */
const probe = document.createElement('canvas').getContext('2d');
function toHex(color: string): string {
  if (!probe) return '#000000';
  probe.fillStyle = '#000000';
  probe.fillStyle = color;
  const value = probe.fillStyle;
  if (value.startsWith('#')) return value.slice(0, 7);
  const parts = value.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0];
  return '#' + parts.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('');
}

// ---------- Show the selected element's values ----------

function sync(el: CanvasElement | null): void {
  context.hidden = !el;
  const selected = getSelectedIds().length;
  many.hidden = selected < 2;
  const grouped = isGroup();
  count.textContent = grouped ? `Group of ${selected}` : `${selected} selected`;
  groupBtn.setAttribute('aria-pressed', String(grouped));
  groupBtn.title = grouped ? 'Ungroup (Ctrl+Shift+G)' : 'Group: move, resize and turn them as one (Ctrl+G)';
  groupBtn.setAttribute('aria-label', grouped ? 'Ungroup' : 'Group');
  for (const button of arrangeButtons) button.disabled = selected < 3 && button.dataset.arrange!.startsWith('spread');
  if (!el) {
    delete toolbar.dataset.type;
    return;
  }
  toolbar.dataset.type = el.type;
  // Hide controls that aren't relevant for this element type.
  for (const control of typed) control.hidden = !control.dataset.for!.split(' ').includes(el.type);

  const idle = (input: HTMLElement) => document.activeElement !== input;
  swatch.style.background = el.fill;
  if (idle(fillInput)) fillInput.value = toHex(el.fill);

  if (el.type === 'text') {
    fontSelect.value = el.fontFamily;
    if (idle(sizeInput)) sizeInput.value = String(Math.round(fontSizeOf(el)));
    for (const button of toggles) {
      button.setAttribute('aria-pressed', String(Boolean(el[button.dataset.toggle as ToggleKey])));
    }
    alignBtn.dataset.align = el.align;
    alignBtn.title = `Text alignment: ${ALIGN_LABEL[el.align]}`;
  }

  if (el.type === 'rect' || el.type === 'image') {
    // The largest radius that still makes sense = half the shortest side.
    radiusInput.max = String(Math.max(1, Math.floor(Math.min(el.width, el.height) / 2)));
    if (idle(radiusInput)) radiusInput.value = String(Math.round(el.radius));
    radiusOut.value = `${Math.round(el.radius)} px`;
  }

  if (el.type === 'connector') arrowBtn.setAttribute('aria-pressed', String(el.arrow));
  dashBtn.setAttribute('aria-pressed', String(Boolean(el.dashed)));
  bothBtn.setAttribute('aria-pressed', String(Boolean(el.bothEnds)));

  if (el.type === 'line' || el.type === 'arrow' || el.type === 'connector') {
    if (idle(strokeInput)) strokeInput.value = String(Math.round(el.strokeWidth));
    strokeOut.value = `${Math.round(el.strokeWidth)} px`;
    directionBtn.dataset.dir = el.direction;
  }

  // The slider shows transparency (0 = solid), the inverse of opacity.
  const transparency = Math.round((1 - el.opacity) * 100);
  if (idle(opacityInput)) opacityInput.value = String(transparency);
  opacityOut.value = `${transparency}%`;
}

// ---------- Actions ----------

/**
 * Font size follows the box height, so changing the size = changing the height.
 * The box grows downward; if it hits the canvas's bottom edge, it is shifted up.
 */
async function setFontSize(size: number): Promise<void> {
  const el = getSelected();
  const state = getState();
  if (!el || !state || el.type !== 'text' || !Number.isFinite(size)) return;
  const maxSize = fontSizeOf({ ...el, height: state.height });
  const next = Math.min(Math.max(size, MIN_FONT), maxSize);
  const height = Math.round(heightFor(el, next) * 100) / 100;
  const y = Math.max(0, Math.min(el.y, state.height - height));
  await commitSelected({ height, y });
  // Show the value that was actually used (possibly clamped), even if the field still has focus.
  const saved = getSelected();
  if (saved) sizeInput.value = String(Math.round(fontSizeOf(saved)));
}

function stepFontSize(direction: 1 | -1): void {
  const el = getSelected();
  if (!el) return;
  const current = Math.round(fontSizeOf(el));
  // Bigger steps for large type so it doesn't take many clicks.
  const step = current >= 96 ? 8 : current >= 32 ? 4 : current >= 16 ? 2 : 1;
  void setFontSize(current + direction * step);
}

/** Align the element to the canvas edge/center. */
function place(where: string): void {
  const el = getSelected();
  const state = getState();
  if (!el || !state) return;
  // As it is seen: a turned element is lined up by the box around it.
  const seen = turnedBox(el);
  const patch: Partial<CanvasElement> = {};
  if (where === 'left') patch.x = el.x - seen.x;
  if (where === 'center') patch.x = Math.round((state.width - el.width) / 2);
  if (where === 'right') patch.x = el.x - seen.x + state.width - seen.width;
  if (where === 'top') patch.y = el.y - seen.y;
  if (where === 'middle') patch.y = Math.round((state.height - el.height) / 2);
  if (where === 'bottom') patch.y = el.y - seen.y + state.height - seen.height;
  void commitSelected(patch);
}

/** Native browser popovers appear mid-screen; move them below their trigger button. */
function anchorPopovers(): void {
  for (const trigger of document.querySelectorAll<HTMLButtonElement>('[popovertarget]')) {
    const pop = document.getElementById(trigger.getAttribute('popovertarget') ?? '');
    pop?.addEventListener('toggle', (event) => {
      if ((event as ToggleEvent).newState !== 'open') return;
      const anchor = trigger.getBoundingClientRect();
      const width = pop.offsetWidth;
      const left = Math.min(Math.max(8, anchor.left + anchor.width / 2 - width / 2), window.innerWidth - width - 8);
      pop.style.left = `${left}px`;
      pop.style.top = `${anchor.bottom + 8}px`;
    });
  }
}

export function initToolbar(): void {
  onEditorSync(sync);
  anchorPopovers();

  fontSelect.addEventListener('change', () => {
    void commitSelected({ fontFamily: fontSelect.value as CanvasElement['fontFamily'] });
  });
  sizeDec.addEventListener('click', () => stepFontSize(-1));
  sizeInc.addEventListener('click', () => stepFontSize(1));
  sizeInput.addEventListener('change', () => void setFontSize(Number(sizeInput.value)));

  fillInput.addEventListener('input', () => {
    swatch.style.background = fillInput.value;
    editSelected({ fill: fillInput.value });
  });

  for (const button of toggles) {
    button.addEventListener('click', () => {
      const key = button.dataset.toggle as ToggleKey;
      const el = getSelected();
      if (el) void commitSelected({ [key]: !el[key] });
    });
  }

  // A single alignment button that cycles: left -> center -> right.
  alignBtn.addEventListener('click', () => {
    const el = getSelected();
    if (!el) return;
    const next = ALIGN_ORDER[(ALIGN_ORDER.indexOf(el.align) + 1) % ALIGN_ORDER.length]!;
    void commitSelected({ align: next });
  });

  strokeInput.addEventListener('input', () => {
    strokeOut.value = `${strokeInput.value} px`;
    editSelected({ strokeWidth: Number(strokeInput.value) });
  });
  // A single direction button that cycles clockwise (8 directions).
  directionBtn.addEventListener('click', () => {
    const el = getSelected();
    if (!el) return;
    const next = DIRECTIONS[(DIRECTIONS.indexOf(el.direction) + 1) % DIRECTIONS.length]!;
    void commitSelected({ direction: next });
  });

  dashBtn.addEventListener('click', () => {
    const el = getSelected();
    if (el) void commitSelected({ dashed: !el.dashed });
  });
  bothBtn.addEventListener('click', () => {
    const el = getSelected();
    if (el) void commitSelected({ bothEnds: !el.bothEnds });
  });
  arrowBtn.addEventListener('click', () => {
    const el = getSelected();
    if (el?.type === 'connector') void commitSelected({ arrow: !el.arrow });
  });

  radiusInput.addEventListener('input', () => {
    radiusOut.value = `${radiusInput.value} px`;
    editSelected({ radius: Number(radiusInput.value) });
  });
  opacityInput.addEventListener('input', () => {
    opacityOut.value = `${opacityInput.value}%`;
    editSelected({ opacity: 1 - Number(opacityInput.value) / 100 });
  });

  groupBtn.addEventListener('click', () => void toggleGroup());
  for (const button of arrangeButtons) {
    button.addEventListener('click', () => void arrangeSelected(button.dataset.arrange as Arrangement));
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-place]')) {
    button.addEventListener('click', () => place(button.dataset.place!));
  }
}
