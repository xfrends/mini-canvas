/**
 * Touch gestures of the editor, for tablets and phones (a mouse is not affected):
 * - two fingers on the canvas zoom and move it (canvas-view.ts keeps the view);
 * - pressing and holding does what a right-click does. The menu opens when the finger is lifted,
 *   because lifting it would close a menu that was already open.
 */
import { panView, resetView, zoomView } from './canvas-view.ts';
import { cancelDrag, getSelectedIds, selectAll } from './editor.ts';

const HOLD_MS = 500;
/** A finger that moves further than this (px) is dragging, not holding. */
const HOLD_SLOP = 10;
/** The click of a lifted finger has come and gone by then. */
const AFTER_CLICK_MS = 60;

const stage = document.querySelector<HTMLElement>('#stage')!;
const fit = document.querySelector<HTMLButtonElement>('#zoom-fit')!;

function initPinch(): void {
  const fingers = new Map<string, { x: number; y: number }>();
  const key = (event: PointerEvent) => String(event.pointerId);
  let pinching = false;
  /** What was selected before the first finger came down: that finger selects what is under it. */
  let selectedBefore: string[] = [];
  const pair = () => {
    const [a, b] = [...fingers.values()] as [{ x: number; y: number }, { x: number; y: number }];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  };

  // Capturing: once two fingers are down, the editor below must not see them as drags.
  stage.addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType !== 'touch') return;
      fingers.set(key(event), { x: event.clientX, y: event.clientY });
      if (fingers.size < 2) {
        selectedBefore = getSelectedIds();
        return;
      }
      event.stopPropagation();
      if (!pinching) {
        cancelDrag();
        // Zooming selects nothing: the quick action bar would cover what is next to the element.
        if (getSelectedIds().join() !== selectedBefore.join()) selectAll(selectedBefore);
      }
      pinching = true;
    },
    true,
  );
  window.addEventListener(
    'pointermove',
    (event) => {
      if (!fingers.has(key(event))) return;
      const before = fingers.size === 2 ? pair() : null;
      fingers.set(key(event), { x: event.clientX, y: event.clientY });
      if (!pinching) return;
      event.stopPropagation();
      if (!before) return;
      const after = pair();
      panView(after.x - before.x, after.y - before.y);
      zoomView(after.gap / before.gap, after.x, after.y);
    },
    true,
  );
  const lift = (event: PointerEvent) => {
    if (!fingers.delete(key(event)) || !pinching) return;
    event.stopPropagation();
    if (fingers.size === 0) pinching = false; // a finger left behind does not start dragging
  };
  window.addEventListener('pointerup', lift, true);
  window.addEventListener('pointercancel', lift, true);
  fit.addEventListener('click', resetView);
}

/** What has a right-click menu. */
const HAS_MENU = '#canvas, .layer, .tl-lane, .tl-name, .slide-item, .tl-scene';

function initHold(): void {
  let press: { id: number; x: number; y: number; timer: number; held: boolean } | null = null;
  let touchedAt = 0;
  let blockClickUntil = 0;
  const drop = () => {
    if (press) clearTimeout(press.timer);
    press = null;
  };

  window.addEventListener(
    'pointerdown',
    (event) => {
      drop();
      if (event.pointerType !== 'touch') return;
      touchedAt = performance.now();
      if (!event.isPrimary || !(event.target as Element).closest?.(HAS_MENU)) return;
      const current = { id: event.pointerId, x: event.clientX, y: event.clientY, held: false, timer: 0 };
      current.timer = window.setTimeout(() => {
        current.held = true;
        navigator.vibrate?.(10);
      }, HOLD_MS);
      press = current;
    },
    true,
  );
  window.addEventListener(
    'pointermove',
    (event) => {
      if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > HOLD_SLOP) drop();
    },
    true,
  );
  window.addEventListener('pointercancel', drop, true);
  window.addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerType === 'touch') touchedAt = performance.now(); // a mouse may right-click right away
      const done = press;
      drop();
      if (!done?.held || done.id !== event.pointerId) return;
      blockClickUntil = performance.now() + 400;
      // After the row has been drawn again (lifting the finger also selects it): look it up anew.
      // And after the click that follows a lifted finger: it would close the menu again.
      setTimeout(() => {
        document
          .elementFromPoint(done.x, done.y)
          ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: done.x, clientY: done.y }));
      }, AFTER_CLICK_MS);
    },
    true,
  );
  window.addEventListener(
    'click',
    (event) => {
      if (!event.isTrusted || performance.now() > blockClickUntil) return;
      blockClickUntil = 0;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
  // Android sends its own right-click while the finger is still down: ours comes instead.
  // It also starts dragging a row; layers and files are moved with their buttons there.
  const byTouch = () => press !== null || performance.now() - touchedAt < 100;
  window.addEventListener(
    'contextmenu',
    (event) => {
      if (!event.isTrusted || !byTouch() || !(event.target as Element).closest?.(HAS_MENU)) return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
  window.addEventListener(
    'dragstart',
    (event) => {
      if (!press) return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
}

export function initTouch(): void {
  initPinch();
  initHold();
}
