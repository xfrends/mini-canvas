/**
 * The right-click menu of an element: on the canvas, on its row in the Layers panel and on its
 * row in the timeline (which adds "Add keyframe here"). Right-clicking an empty part of the
 * canvas offers Paste. Everything in it is also reachable elsewhere (keys, the quick bar, the
 * Layers panel); the menu puts it where the pointer already is.
 */
import { getState } from './canvas-view.ts';
import {
  commitSelected,
  copySelected,
  deleteSelected,
  duplicateSelected,
  editText,
  elementAtEvent,
  getSelected,
  getSelectedIds,
  hasClipboard,
  isGroup,
  pasteClipboard,
  pickElement,
  reorderSelected,
  restackSelected,
  selectElement,
  takesPicture,
  toggleGroup,
  toggleLock,
} from './editor.ts';

export interface MenuItem {
  label: string;
  /** The key that does the same, shown at the right. */
  keys?: string;
  disabled?: boolean;
  run: () => void;
}

const menu = document.querySelector<HTMLElement>('#ctx-menu')!;
const svg = document.querySelector<SVGSVGElement>('#canvas')!;

/** Show `groups` (separated by lines) at the pointer. */
function open(event: MouseEvent, groups: MenuItem[][]): void {
  event.preventDefault();
  openMenuAt(event.clientX, event.clientY, groups);
}

/** Show `groups` (separated by lines) with the menu's top-left corner at (x, y) of the window. */
export function openMenuAt(x: number, y: number, groups: MenuItem[][]): void {
  if (menu.matches(':popover-open')) menu.hidePopover();
  const nodes: HTMLElement[] = [];
  for (const group of groups.filter((g) => g.length > 0)) {
    if (nodes.length > 0) {
      const line = document.createElement('hr');
      line.className = 'pop-sep';
      nodes.push(line);
    }
    for (const item of group) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'menu-item ctx-item';
      button.setAttribute('role', 'menuitem');
      button.disabled = Boolean(item.disabled);
      const label = document.createElement('span');
      label.textContent = item.label;
      button.append(label);
      if (item.keys) {
        const keys = document.createElement('kbd');
        keys.textContent = item.keys;
        button.append(keys);
      }
      button.addEventListener('click', () => {
        menu.hidePopover();
        item.run();
      });
      nodes.push(button);
    }
  }
  menu.replaceChildren(...nodes);
  menu.showPopover();
  // Keep the whole menu on screen.
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - height - 4))}px`;
}

const paste = (): MenuItem => ({ label: 'Paste', keys: 'Ctrl+V', disabled: !hasClipboard(), run: () => void pasteClipboard() });

/** The menu of several selected elements: what can be done with all of them at once. */
function openGroupMenu(event: MouseEvent): void {
  const ids = getSelectedIds();
  const state = getState();
  const picked = state?.slides[state.activeSlide - 1]?.elements.filter((e) => ids.includes(e.id)) ?? [];
  const locked = picked.filter((e) => e.type !== 'connector').every((e) => e.locked);
  open(event, [
    [
      { label: 'Copy', keys: 'Ctrl+C', run: () => void copySelected() },
      paste(),
      { label: 'Duplicate', keys: 'Ctrl+D', run: () => void duplicateSelected() },
      { label: 'Delete', keys: 'Del', disabled: picked.every((e) => e.locked), run: () => void deleteSelected() },
    ],
    [
      isGroup() ? { label: 'Ungroup', keys: 'Ctrl+Shift+G', run: () => void toggleGroup() } : { label: 'Group', keys: 'Ctrl+G', run: () => void toggleGroup() },
      { label: locked ? 'Unlock' : 'Lock in place', run: () => void toggleLock() },
    ],
  ]);
}

/** Select element `id` and show its menu; `extra` items go with the video ones. */
export function openElementMenu(event: MouseEvent, id: string, extra: MenuItem[] = []): void {
  if (getSelectedIds().length > 1 && getSelectedIds().includes(id)) return openGroupMenu(event);
  selectElement(id);
  const el = getSelected();
  const state = getState();
  if (!el || !state) return;
  const list = state.slides[state.activeSlide - 1]?.elements ?? [];
  const index = list.findIndex((e) => e.id === id);
  const connector = el.type === 'connector';
  const locked = Boolean(el.locked);

  const video: MenuItem[] = [];
  if (document.body.dataset.mode === 'video' && !connector) video.push(...extra);
  if (document.body.dataset.mode === 'video' && !connector && el.type !== 'video') {
    video.push({
      label: el.pinned ? 'Let the camera move it' : 'Pin: keep still when the camera moves',
      run: () => void commitSelected({ pinned: !el.pinned }),
    });
    video.push({
      label: 'Motion settings…',
      run: () => {
        document.dispatchEvent(new CustomEvent('mini-canvas:open-panel'));
        document.querySelector('#motion-section')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      },
    });
  }

  open(event, [
    el.type === 'text' ? [{ label: 'Edit text', run: editText }] : [],
    takesPicture(el) ? [{ label: el.type === 'image' ? 'Replace picture…' : 'Put a picture in it…', run: () => void document.dispatchEvent(new CustomEvent('mini-canvas:replace-picture')) }] : [],
    [
      { label: 'Copy', keys: 'Ctrl+C', run: () => void copySelected() },
      paste(),
      { label: 'Duplicate', keys: 'Ctrl+D', disabled: connector, run: () => void duplicateSelected() },
      { label: 'Delete', keys: 'Del', disabled: locked, run: () => void deleteSelected() },
    ],
    [
      { label: 'Bring to front', disabled: index === list.length - 1, run: () => void restackSelected('front') },
      { label: 'Bring forward', disabled: index === list.length - 1, run: () => void reorderSelected('forward') },
      { label: 'Send backward', disabled: index === 0, run: () => void reorderSelected('backward') },
      { label: 'Send to back', disabled: index === 0, run: () => void restackSelected('back') },
    ],
    connector ? [] : [{ label: locked ? 'Unlock' : 'Lock in place', run: () => void toggleLock() }],
    video,
  ]);
}

export function initContextMenu(): void {
  svg.addEventListener('contextmenu', (event) => {
    const el = elementAtEvent(event);
    if (el) {
      pickElement(el);
      return openElementMenu(event, el.id);
    }
    selectElement(null);
    open(event, [[paste()]]);
  });
}
