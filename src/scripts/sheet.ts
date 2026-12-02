/**
 * Phones only: the side panel (Chat, Elements, Text, Designs) is a drawer that slides up over
 * the canvas. It opens at 70% of the screen height; dragging the grip at its top edge changes
 * the height, and dragging it almost all the way down closes it. The height is remembered per
 * browser. On wider screens this module does nothing (the panel is a column; see resize.ts).
 */
import { isMobile, showTab } from './sidebar.ts';

const STORAGE_KEY = 'mini-canvas:sheetHeight';
const DEFAULT = 0.7;
/** Lowest the drawer stays open at, as a share of the screen height; released below CLOSE_AT it closes. */
const MIN = 0.25;
const CLOSE_AT = 0.15;
/** Space kept for the top bar when the drawer is pulled all the way up (px). */
const TOP_GAP = 56;
const KEY_STEP = 0.05;

const root = document.documentElement;
const side = document.querySelector<HTMLElement>('#side')!;
const grip = document.querySelector<HTMLElement>('#sheet-grip')!;
const rail = document.querySelector<HTMLElement>('.rail')!;

/** Height of the visible area: smaller than the window while the on-screen keyboard is up. */
const viewHeight = () => window.visualViewport?.height ?? window.innerHeight;

function clamp(share: number): number {
  const max = Math.max(MIN, (viewHeight() - TOP_GAP - bottomInset()) / window.innerHeight);
  return Math.min(max, Math.max(MIN, share));
}

/** What the drawer sits on: the tab bar, or the on-screen keyboard when that is taller. */
function bottomInset(): number {
  const viewport = window.visualViewport;
  const keyboard = viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
  return Math.max(rail.offsetHeight, keyboard);
}

let share = DEFAULT;

function apply(next: number): void {
  share = clamp(next);
  root.style.setProperty('--sheet-h', `${Math.round(share * window.innerHeight)}px`);
  grip.setAttribute('aria-valuenow', String(Math.round(share * 100)));
}

/** Keep the drawer above the tab bar / keyboard and inside the visible area. */
function layout(): void {
  root.style.setProperty('--sheet-bottom', `${bottomInset()}px`);
  apply(share);
}

function save(): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(share));
  } catch {
    /* localStorage unavailable -> the height is not remembered */
  }
}

export function initSheet(): void {
  try {
    const stored = Number(localStorage.getItem(STORAGE_KEY));
    if (stored >= MIN && stored <= 1) share = stored;
  } catch {
    /* ignore */
  }
  layout();
  window.addEventListener('resize', layout);
  window.visualViewport?.addEventListener('resize', layout);
  window.visualViewport?.addEventListener('scroll', layout);

  // Drag the grip: the drawer's top edge follows the finger.
  let dragging = false;
  let raw = share; // unclamped, to tell "dragged down to close" from "at the minimum"
  grip.addEventListener('pointerdown', (event) => {
    if (!isMobile() || (event.pointerType === 'mouse' && event.button !== 0)) return;
    dragging = true;
    grip.setPointerCapture(event.pointerId);
    side.classList.add('dragging'); // no height transition while following the finger
    event.preventDefault();
  });
  grip.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    raw = (window.innerHeight - bottomInset() - event.clientY) / window.innerHeight;
    apply(raw);
  });
  const finish = () => {
    if (!dragging) return;
    dragging = false;
    side.classList.remove('dragging');
    if (raw < CLOSE_AT) {
      // Pulled to the bottom: close, and open at the default height next time.
      apply(DEFAULT);
      showTab(null);
    }
    raw = share;
    save();
  };
  grip.addEventListener('pointerup', finish);
  grip.addEventListener('pointercancel', finish);

  grip.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    apply(share + (event.key === 'ArrowUp' ? KEY_STEP : -KEY_STEP));
    save();
  });
  grip.addEventListener('dblclick', () => {
    apply(DEFAULT);
    save();
  });
}
