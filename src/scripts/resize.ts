/**
 * Drag handles for the width of the left panel (Chat/Elements/Text/Designs) and the right
 * panel (Properties & Layers). The width is stored as a CSS variable on <html> and remembered
 * per browser. Double-clicking a handle restores the default width; the left/right arrows
 * move it from the keyboard. On phones the handles are hidden (panels become bottom sheets).
 */
interface PanelConfig {
  /** CSS variable read by app.css. */
  cssVar: string;
  storageKey: string;
  min: number;
  /** +1: handle on the panel's right edge (dragging right = wider); -1: on the left edge. */
  direction: 1 | -1;
}

const PANELS: Record<string, PanelConfig> = {
  side: { cssVar: '--side-w', storageKey: 'mini-canvas:sideWidth', min: 240, direction: 1 },
  layers: { cssVar: '--layers-w', storageKey: 'mini-canvas:layersWidth', min: 200, direction: -1 },
};
const MAX_WIDTH = 640;
/** Minimum width left for the canvas. */
const MIN_CENTER = 320;
const KEY_STEP = 16;

const root = document.documentElement;
const center = document.querySelector<HTMLElement>('.center')!;

function setup(handle: HTMLElement, config: PanelConfig): void {
  const panel = handle.parentElement!;

  /** Clamp the width: no narrower than the minimum, and never using up the canvas space. */
  const clamp = (width: number) => {
    const room = panel.offsetWidth + center.offsetWidth - MIN_CENTER;
    return Math.round(Math.max(config.min, Math.min(width, MAX_WIDTH, room)));
  };
  const apply = (width: number) => root.style.setProperty(config.cssVar, `${clamp(width)}px`);
  const save = () => {
    try {
      localStorage.setItem(config.storageKey, String(panel.offsetWidth));
    } catch {
      /* localStorage unavailable -> the width is not remembered */
    }
  };

  try {
    const stored = Number(localStorage.getItem(config.storageKey));
    if (stored > 0) root.style.setProperty(config.cssVar, `${Math.max(config.min, Math.min(stored, MAX_WIDTH))}px`);
  } catch {
    /* ignore */
  }

  let start: { x: number; width: number } | null = null;
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    start = { x: event.clientX, width: panel.offsetWidth };
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing'); // prevent text selection while dragging
    event.preventDefault();
  });
  handle.addEventListener('pointermove', (event) => {
    if (start) apply(start.width + (event.clientX - start.x) * config.direction);
  });
  const finish = () => {
    if (!start) return;
    start = null;
    document.body.classList.remove('resizing');
    save();
  };
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);

  handle.addEventListener('dblclick', () => {
    root.style.removeProperty(config.cssVar);
    try {
      localStorage.removeItem(config.storageKey);
    } catch {
      /* ignore */
    }
  });
  handle.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = (event.key === 'ArrowRight' ? KEY_STEP : -KEY_STEP) * config.direction;
    apply(panel.offsetWidth + step);
    save();
  });
}

export function initResizers(): void {
  for (const handle of document.querySelectorAll<HTMLElement>('[data-resize]')) {
    const config = PANELS[handle.dataset.resize ?? ''];
    if (config) setup(handle, config);
  }
}
