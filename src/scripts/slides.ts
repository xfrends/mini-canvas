/**
 * The order of the slides: in the strip under the canvas, and as scenes in the timeline.
 *
 * - drag a slide sideways (mouse or pen) to another place; a line shows where it will go
 * - right-click (or hold with a finger) for Duplicate, Move left, Move right and Delete
 *
 * Both lists are drawn anew all the time (canvas-view.ts, timeline.ts), so the listeners sit on
 * the lists themselves; an item says which slide it is in `data-slide`.
 */
import { getState, holdUpdates, isVideoDesign, postAction } from './canvas-view.ts';
import { openMenuAt } from './context-menu.ts';

/** The pointer has to travel this far (px) before a press becomes a drag. */
const DRAG_PX = 5;
/** This close (px) to an end of the list, it scrolls. */
const EDGE_PX = 32;

const itemsOf = (list: HTMLElement): HTMLElement[] => [...list.querySelectorAll<HTMLElement>('[data-slide]')];

function openMenu(event: MouseEvent, slide: number): void {
  const state = getState();
  if (!state) return;
  event.preventDefault();
  const count = state.slides.length;
  const word = isVideoDesign(state) ? 'scene' : 'slide';
  const move = (to: number) => () => void postAction({ action: 'move_slide', slide, to });
  openMenuAt(event.clientX, event.clientY, [
    [{ label: `Duplicate ${word}`, run: () => void postAction({ action: 'duplicate_slide', slide }) }],
    [
      { label: 'Move left', disabled: slide === 1, run: move(slide - 1) },
      { label: 'Move right', disabled: slide === count, run: move(slide + 1) },
    ],
    [
      {
        label: `Delete ${word}`,
        disabled: count === 1,
        run: () => {
          if (window.confirm(`Delete ${word} ${slide} and everything in it?`)) void postAction({ action: 'delete_slide', slide });
        },
      },
    ],
  ]);
}

function startDrag(list: HTMLElement, item: HTMLElement, down: PointerEvent): void {
  const slide = Number(item.dataset.slide);
  const scrolledAt = list.scrollLeft;
  const line = document.createElement('div');
  line.className = 'drop-line';
  let x = down.clientX;
  let moving = false;
  let frame = 0;
  let to = slide;

  /** Follow the pointer: also called while the list scrolls under a pointer that is still. */
  const follow = () => {
    const box = list.getBoundingClientRect();
    if (x < box.left + EDGE_PX) list.scrollLeft -= 8;
    else if (x > box.right - EDGE_PX) list.scrollLeft += 8;
    item.style.transform = `translateX(${x - down.clientX + list.scrollLeft - scrolledAt}px)`;

    const others = itemsOf(list).filter((other) => other !== item);
    const boxes = others.map((other) => other.getBoundingClientRect());
    const passed = boxes.filter((b) => x > b.left + b.width / 2).length;
    to = passed + 1;
    const [before, after] = [boxes[passed - 1], boxes[passed]];
    const near = after ?? before;
    line.hidden = to === slide || !near;
    if (near) {
      // Next to the slide it goes before (or after, at the end); not where the dragged one left a gap.
      const at = after ? after.left - 5 : before!.right + 3;
      Object.assign(line.style, { left: `${at}px`, top: `${near.top}px`, height: `${near.height}px` });
    }
    frame = requestAnimationFrame(follow);
  };

  const onMove = (event: PointerEvent) => {
    if (event.pointerId !== down.pointerId) return;
    x = event.clientX;
    if (moving || Math.abs(x - down.clientX) < DRAG_PX) return;
    moving = true;
    holdUpdates(true); // the list must not be drawn anew under the pointer
    list.classList.add('reordering');
    item.classList.add('moving');
    line.style.position = 'fixed'; // the lists clip what sticks out
    document.body.append(line);
    follow();
  };
  const end = (drop: boolean) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    if (!moving) return;
    cancelAnimationFrame(frame);
    line.remove();
    list.classList.remove('reordering');
    item.classList.remove('moving');
    item.style.transform = '';
    holdUpdates(false);
    // Letting go also clicks what is under the pointer: that would open a slide.
    const swallow = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    if (drop && to !== slide) void postAction({ action: 'move_slide', slide, to });
  };
  const onUp = (event: PointerEvent) => event.pointerId === down.pointerId && end(true);
  const onCancel = () => end(false);
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !moving) return;
    event.stopPropagation();
    end(false);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey, true);
}

export function initSlides(): void {
  for (const list of document.querySelectorAll<HTMLElement>('#slides, #tl-scenes')) {
    list.addEventListener('pointerdown', (event) => {
      const target = event.target as Element;
      const item = target.closest<HTMLElement>('[data-slide]');
      // With a finger the list scrolls; there the menu moves a slide.
      if (!item || event.button !== 0 || event.pointerType === 'touch') return;
      if (target.closest('.slide-copy, .slide-delete, .tl-scene-copy, .tl-scene-delete, .tl-edge')) return;
      if (itemsOf(list).length > 1) startDrag(list, item, event);
    });
    list.addEventListener('contextmenu', (event) => {
      const item = (event.target as Element).closest<HTMLElement>('[data-slide]');
      if (item) openMenu(event, Number(item.dataset.slide));
    });
  }
}
