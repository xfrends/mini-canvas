/**
 * Right panel, Layers section: the active slide's elements, frontmost on top.
 * (The Properties section in the same panel is controlled by editor.ts.)
 * - click a row      -> selects the element on the canvas (Shift or Ctrl: adds it to the selection)
 * - drag a row       -> changes the stacking order
 * - up/down buttons  -> move the selected element one layer
 * The panel is opened/closed from the "Panel" button in the toolbar; its state is remembered per browser.
 */
import { openElementMenu } from './context-menu.ts';
import { onCanvasChange, postAction, type CanvasElement, type CanvasState } from './canvas-view.ts';
import { onePanel } from './sidebar.ts';
import { getSelectedId, getSelectedIds, onSelectionChange, reorderSelected, selectElement, toggleSelected } from './editor.ts';

const STORAGE_KEY = 'mini-canvas:layersOpen';

const panel = document.querySelector<HTMLElement>('#layers')!;
const list = document.querySelector<HTMLOListElement>('#layer-list')!;
const toggle = document.querySelector<HTMLButtonElement>('#layers-toggle')!;
const closeBtn = document.querySelector<HTMLButtonElement>('#layers-close')!;
const upBtn = document.querySelector<HTMLButtonElement>('#layer-up')!;
const downBtn = document.querySelector<HTMLButtonElement>('#layer-down')!;

/** The active slide's elements in file order (index 0 = rearmost). */
let elements: CanvasElement[] = [];
let canvasSize = { width: 0, height: 0 };
let draggingId: string | null = null;

function setOpen(open: boolean): void {
  panel.hidden = !open;
  // Where only one panel fits (phones, upright tablets), opening this panel closes the menu tab.
  if (open && onePanel()) document.dispatchEvent(new CustomEvent('mini-canvas:show-tab', { detail: null }));
  toggle.setAttribute('aria-pressed', String(open));
  try {
    localStorage.setItem(STORAGE_KEY, open ? '1' : '0');
  } catch {
    /* localStorage unavailable -> the state is not remembered */
  }
}

/** Row name: the text content for text elements, otherwise the shape type. */
export function layerName(el: CanvasElement): string {
  // A finishing layer is named for what it does, not for the picture it is made of.
  if (el.effect) return el.effect[0]!.toUpperCase() + el.effect.slice(1);
  switch (el.type) {
    case 'text':
      return el.text.split('\n')[0]?.trim() || 'Empty text';
    case 'circle':
      return 'Circle';
    case 'triangle':
      return 'Triangle';
    case 'polygon':
      return {
        diamond: 'Diamond',
        pentagon: 'Pentagon',
        hexagon: 'Hexagon',
        star: 'Star',
        callout: 'Speech bubble',
        heart: 'Heart',
        cursor: 'Cursor',
      }[el.shape];
    case 'line':
      return 'Line';
    case 'arrow':
      return 'Arrow';
    case 'image':
      return 'Image';
    case 'video':
      return 'Video clip';
    case 'table':
      return `Table ${el.cells.length}×${Math.max(0, ...el.cells.map((r) => r.length))}`;
    case 'chart':
      return { bar: 'Bar chart', line: 'Line chart', pie: 'Pie chart', donut: 'Donut chart' }[el.chartType];
    case 'diagram':
      return el.diagramType === 'network' ? 'Network diagram' : 'Flowchart';
    case 'node':
      return el.text.split('\n')[0]?.trim() || `${el.kind} item`;
    case 'connector':
      return el.text.trim() ? `Line: ${el.text.trim()}` : 'Connector line';
    default: {
      const isBackground =
        el.x <= 0 && el.y <= 0 && el.x + el.width >= canvasSize.width && el.y + el.height >= canvasSize.height;
      return isBackground ? 'Background' : 'Rectangle';
    }
  }
}

/** Small symbol before the layer name for types a color swatch does not represent well enough. */
const GLYPHS: Partial<Record<CanvasElement['type'], string>> = {
  text: 'T',
  triangle: '▲',
  polygon: '◆',
  line: '—',
  arrow: '→',
  image: '▣',
  table: '▦',
  chart: '▮',
  diagram: '◇',
  node: '▢',
  connector: '⟶',
};

function clearDropMarks(): void {
  for (const row of list.querySelectorAll('.drop-before, .drop-after')) {
    row.classList.remove('drop-before', 'drop-after');
  }
}

/** Whether the pointer is in the upper half of the row (-> drop before that row). */
function isUpperHalf(row: HTMLElement, event: DragEvent): boolean {
  const rect = row.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2;
}

/** Move `id` to before/after `targetId` in display order (top = front). */
async function dropOn(id: string, targetId: string, before: boolean): Promise<void> {
  if (id === targetId) return;
  const display = elements.map((e) => e.id).reverse(); // frontmost first
  const order = display.filter((x) => x !== id);
  const at = order.indexOf(targetId) + (before ? 0 : 1);
  order.splice(at, 0, id);
  // Convert back to the file index: top row = highest index.
  const index = order.length - 1 - order.indexOf(id);
  await postAction({ action: 'move_element', id, index });
}

function buildRow(el: CanvasElement): HTMLLIElement {
  const item = document.createElement('li');
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'layer';
  row.draggable = true;
  row.dataset.id = el.id;
  if (el.group && elements.filter((e) => e.group === el.group).length > 1) {
    row.classList.add('grouped');
    row.title = 'In a group';
  }
  if (getSelectedIds().includes(el.id)) row.setAttribute('aria-current', 'true');

  const swatch = document.createElement('span');
  const glyph = GLYPHS[el.type];
  swatch.className = `layer-swatch ${glyph ? 'text' : el.type}`;
  if (glyph) swatch.textContent = glyph;
  else swatch.style.background = el.fill;

  const name = document.createElement('span');
  name.className = 'layer-name';
  name.textContent = layerName(el); // textContent: content from the agent is not rendered as HTML

  row.append(swatch, name);
  if (el.locked) {
    const lock = document.createElement('span');
    lock.className = 'layer-lock';
    lock.title = 'Locked in place';
    row.append(lock);
  }
  row.addEventListener('click', (event) => (event.shiftKey || event.ctrlKey || event.metaKey ? toggleSelected(el.id) : selectElement(el.id)));
  row.addEventListener('contextmenu', (event) => openElementMenu(event, el.id));

  row.addEventListener('dragstart', (event) => {
    draggingId = el.id;
    row.classList.add('dragging');
    event.dataTransfer?.setData('text/plain', el.id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  });
  row.addEventListener('dragend', () => {
    draggingId = null;
    row.classList.remove('dragging');
    clearDropMarks();
  });
  row.addEventListener('dragover', (event) => {
    if (!draggingId || draggingId === el.id) return;
    event.preventDefault(); // allow drop
    clearDropMarks();
    row.classList.add(isUpperHalf(row, event) ? 'drop-before' : 'drop-after');
  });
  row.addEventListener('drop', (event) => {
    event.preventDefault();
    const id = draggingId;
    clearDropMarks();
    if (id) void dropOn(id, el.id, isUpperHalf(row, event));
  });

  item.append(row);
  return item;
}

function render(): void {
  // The display is reversed: the last element in the file is the frontmost.
  list.replaceChildren(...[...elements].reverse().map(buildRow));
  const index = elements.findIndex((e) => e.id === getSelectedId());
  upBtn.disabled = index === -1 || index === elements.length - 1;
  downBtn.disabled = index <= 0;
}

export function initLayers(): void {
  // Open by default: the element properties live in this panel.
  let open = true;
  try {
    open = localStorage.getItem(STORAGE_KEY) !== '0';
  } catch {
    /* ignore */
  }
  setOpen(open && !onePanel());

  toggle.addEventListener('click', () => setOpen(Boolean(panel.hidden)));
  closeBtn.addEventListener('click', () => {
    setOpen(false);
    toggle.focus();
  });
  // Minimize Properties or Layers down to its header (remembered per browser).
  for (const button of panel.querySelectorAll<HTMLButtonElement>('[data-fold]')) {
    const section = button.closest<HTMLElement>('section')!;
    const key = `mini-canvas:folded:${button.dataset.fold}`;
    const what = button.dataset.fold === 'props' ? 'Properties' : 'Layers';
    const setFolded = (folded: boolean) => {
      section.classList.toggle('folded', folded);
      button.setAttribute('aria-expanded', String(!folded));
      button.title = `${folded ? 'Show' : 'Minimize'} ${what}`;
      button.setAttribute('aria-label', button.title);
    };
    try {
      setFolded(localStorage.getItem(key) === '1');
    } catch {
      /* ignore */
    }
    button.addEventListener('click', () => {
      const folded = !section.classList.contains('folded');
      setFolded(folded);
      try {
        localStorage.setItem(key, folded ? '1' : '0');
      } catch {
        /* not remembered */
      }
    });
  }
  upBtn.addEventListener('click', () => void reorderSelected('forward'));
  downBtn.addEventListener('click', () => void reorderSelected('backward'));

  onCanvasChange((state: CanvasState) => {
    elements = state.slides[state.activeSlide - 1]?.elements ?? [];
    canvasSize = { width: state.width, height: state.height };
    render();
  });
  onSelectionChange(render);
  // The editor asks for the panel to open (e.g. double-click on text).
  document.addEventListener('mini-canvas:open-panel', () => setOpen(true));
  document.addEventListener('mini-canvas:close-panel', () => {
    if (!panel.hidden) setOpen(false);
  });
}
