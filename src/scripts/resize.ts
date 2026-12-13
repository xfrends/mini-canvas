/**
 * Drag handles for the width of the left panel (Chat/Elements/Text/Designs) and the right
 * panel (Properties & Layers). The width is stored as a CSS variable on <html> and remembered
 * per browser. Double-clicking a handle restores the default width; the left/right arrows
 * move it from the keyboard. On phones the handles are hidden (panels become bottom sheets).
 *
 * The bottom panel (slide strip or timeline) has the same kind of handle on its top edge, for
 * its height: dragging it up gives the panel more room and the canvas less. The strip and the
 * timeline each remember their own height.
 *
 * Inside the right panel, the line between Properties and Layers can be dragged too: it sets
 * the height of Properties, and Layers takes the rest.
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

/** Least height left for the canvas area, and for the bottom panel. */
const MIN_STAGE = 160;
/** Enough for thumbnails that can still be told apart / for a few timeline rows. */
const MIN_BOTTOM = { slides: 112, timeline: 150 };

/** The handle on top of the bottom panel: its height, separately for the strip and the timeline. */
function setupBottom(handle: HTMLElement): void {
  const panel = handle.parentElement!;
  const stage = document.querySelector<HTMLElement>('#stage')!;
  const view = () => (panel.dataset.view === 'timeline' ? 'timeline' : 'slides');
  const cssVar = (v = view()) => `--bottom-h-${v}`;
  const key = (v = view()) => `mini-canvas:bottomHeight:${v}`;

  const clamp = (height: number) => Math.round(Math.max(MIN_BOTTOM[view()], Math.min(height, panel.offsetHeight + stage.offsetHeight - MIN_STAGE)));
  const apply = (height: number, v = view()) => {
    root.style.setProperty(cssVar(v), `${clamp(height)}px`);
    panel.classList.add(`sized-${v}`);
  };
  const save = () => {
    try {
      localStorage.setItem(key(), String(panel.offsetHeight));
    } catch {
      /* not remembered */
    }
  };
  const reset = () => {
    root.style.removeProperty(cssVar());
    panel.classList.remove(`sized-${view()}`);
    try {
      localStorage.removeItem(key());
    } catch {
      /* ignore */
    }
  };

  for (const v of ['slides', 'timeline'] as const) {
    try {
      const stored = Number(localStorage.getItem(key(v)));
      if (stored > 0) {
        root.style.setProperty(cssVar(v), `${Math.max(MIN_BOTTOM[v], stored)}px`);
        panel.classList.add(`sized-${v}`);
      }
    } catch {
      /* ignore */
    }
  }
  // A height remembered from a taller window must still leave room for the canvas.
  const refit = () => {
    if (panel.classList.contains(`sized-${view()}`) && stage.offsetHeight < MIN_STAGE) apply(panel.offsetHeight);
  };
  window.addEventListener('resize', refit);
  new MutationObserver(refit).observe(panel, { attributes: true, attributeFilter: ['data-view'] });
  requestAnimationFrame(refit);

  let start: { y: number; height: number } | null = null;
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    start = { y: event.clientY, height: panel.offsetHeight };
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing', 'resizing-rows');
    event.preventDefault();
  });
  handle.addEventListener('pointermove', (event) => {
    if (start) apply(start.height - (event.clientY - start.y));
  });
  const finish = () => {
    if (!start) return;
    start = null;
    document.body.classList.remove('resizing', 'resizing-rows');
    save();
  };
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
  handle.addEventListener('dblclick', reset);
  handle.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    apply(panel.offsetHeight + (event.key === 'ArrowUp' ? KEY_STEP : -KEY_STEP));
    save();
  });
}

/** Least height of Properties and of Layers when the line between them is dragged. */
const MIN_SPLIT = 90;

/** The handle between Properties and Layers: the height of Properties. */
function setupSplit(handle: HTMLElement): void {
  const panel = handle.closest<HTMLElement>('.layers')!;
  const props = panel.querySelector<HTMLElement>('.props')!;
  const cssVar = '--props-h';
  const key = 'mini-canvas:propsHeight';

  const apply = (height: number) => {
    // Properties and Layers share what the panel has: neither goes below its minimum.
    const room = props.offsetHeight + handle.parentElement!.offsetHeight - MIN_SPLIT;
    root.style.setProperty(cssVar, `${Math.round(Math.max(MIN_SPLIT, Math.min(height, room)))}px`);
    panel.classList.add('sized-split');
  };
  const save = () => {
    try {
      localStorage.setItem(key, String(props.offsetHeight));
    } catch {
      /* not remembered */
    }
  };
  try {
    const stored = Number(localStorage.getItem(key));
    if (stored > 0) {
      root.style.setProperty(cssVar, `${Math.max(MIN_SPLIT, stored)}px`);
      panel.classList.add('sized-split');
    }
  } catch {
    /* ignore */
  }

  let start: { y: number; height: number } | null = null;
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    start = { y: event.clientY, height: props.offsetHeight };
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing', 'resizing-rows');
    event.preventDefault();
  });
  handle.addEventListener('pointermove', (event) => {
    if (start) apply(start.height + (event.clientY - start.y));
  });
  const finish = () => {
    if (!start) return;
    start = null;
    document.body.classList.remove('resizing', 'resizing-rows');
    save();
  };
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
  handle.addEventListener('dblclick', () => {
    root.style.removeProperty(cssVar);
    panel.classList.remove('sized-split');
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  });
  handle.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    apply(props.offsetHeight + (event.key === 'ArrowDown' ? KEY_STEP : -KEY_STEP));
    save();
  });
}

export function initResizers(): void {
  const split = document.querySelector<HTMLElement>('[data-resize="split"]');
  if (split) setupSplit(split);
  const bottom = document.querySelector<HTMLElement>('[data-resize="bottom"]');
  if (bottom) setupBottom(bottom);
  for (const handle of document.querySelectorAll<HTMLElement>('[data-resize]')) {
    const config = PANELS[handle.dataset.resize ?? ''];
    if (config) setup(handle, config);
  }
}
