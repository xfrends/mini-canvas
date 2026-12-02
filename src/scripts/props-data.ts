/**
 * Properties panel for elements that hold data:
 * - table  : add/delete rows & columns, edit each cell
 * - chart  : chart type + data series (label, value)
 * - diagram: type, direction, list of nodes (label, shape) and lines (from, to, label)
 *
 * The input fields are only rebuilt when the element or the shape of its data changes
 * (number of rows/columns), so focus isn't lost while the user is typing.
 */
import type { CanvasElement, ChartPoint, DiagramEdge, DiagramNode, NodeKind } from './render.ts';
import { commitSelected, editSelected, getSelected, onEditorSync } from './editor.ts';

const MAX_ROWS = 12;
const MAX_COLS = 8;
const MAX_POINTS = 12;

const tableBox = document.querySelector<HTMLElement>('#prop-table')!;
const cellGrid = document.querySelector<HTMLElement>('#prop-cells')!;
const chartBox = document.querySelector<HTMLElement>('#prop-chart')!;
const chartType = document.querySelector<HTMLSelectElement>('#prop-chart-type')!;
const dataRows = document.querySelector<HTMLElement>('#prop-data')!;
const addPoint = document.querySelector<HTMLButtonElement>('#prop-data-add')!;

const MAX_NODES = 24;
const MAX_EDGES = 48;
const diagramBox = document.querySelector<HTMLElement>('#prop-diagram')!;
const diagramType = document.querySelector<HTMLSelectElement>('#prop-diagram-type')!;
const diagramDir = document.querySelector<HTMLSelectElement>('#prop-diagram-dir')!;
const nodeRows = document.querySelector<HTMLElement>('#prop-nodes')!;
const edgeRows = document.querySelector<HTMLElement>('#prop-edges')!;
const addNode = document.querySelector<HTMLButtonElement>('#prop-node-add')!;
const addEdge = document.querySelector<HTMLButtonElement>('#prop-edge-add')!;

/** Node shape options per diagram type. */
const KINDS: Record<CanvasElement['diagramType'], [NodeKind, string][]> = {
  flowchart: [
    ['terminator', 'Start/End'],
    ['process', 'Process'],
    ['decision', 'Decision'],
    ['data', 'Data'],
  ],
  network: [
    ['internet', 'Internet'],
    ['router', 'Router'],
    ['switch', 'Switch'],
    ['firewall', 'Firewall'],
    ['server', 'Server'],
    ['database', 'Database'],
    ['pc', 'PC'],
  ],
};

/** Marker for the data shape currently shown; changes -> rebuild the input fields. */
let shape = '';

const idle = (input: HTMLElement) => document.activeElement !== input;
const colCount = (cells: string[][]) => Math.max(1, ...cells.map((r) => r.length));

/** An evened-out copy of the cells (all rows the same length). */
function normalized(el: CanvasElement): string[][] {
  const cells = el.cells.length ? el.cells : [['']];
  const cols = colCount(cells);
  return cells.map((row) => Array.from({ length: cols }, (_, c) => row[c] ?? ''));
}

// ---------- Table ----------

function syncTable(el: CanvasElement): void {
  const cells = normalized(el);
  const cols = colCount(cells);
  const key = `table:${el.id}:${cells.length}x${cols}`;
  if (key !== shape) {
    shape = key;
    cellGrid.style.gridTemplateColumns = `repeat(${cols}, minmax(52px, 1fr))`;
    cellGrid.replaceChildren(
      ...cells.flatMap((row, r) =>
        row.map((_, c) => {
          const input = document.createElement('input');
          input.type = 'text';
          input.maxLength = 80;
          input.dataset.r = String(r);
          input.dataset.c = String(c);
          if (r === 0) input.className = 'head';
          input.setAttribute('aria-label', `Row ${r + 1}, column ${c + 1}`);
          return input;
        }),
      ),
    );
  }
  for (const input of cellGrid.querySelectorAll<HTMLInputElement>('input')) {
    const value = cells[Number(input.dataset.r)]?.[Number(input.dataset.c)] ?? '';
    if (idle(input)) input.value = value;
  }
}

function onCellInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  const el = getSelected();
  if (!el || el.type !== 'table' || input.dataset.r === undefined) return;
  const cells = normalized(el);
  cells[Number(input.dataset.r)]![Number(input.dataset.c)] = input.value;
  editSelected({ cells });
}

function resizeTable(action: string): void {
  const el = getSelected();
  if (!el || el.type !== 'table') return;
  let cells = normalized(el);
  const cols = colCount(cells);
  if (action === 'add-row' && cells.length < MAX_ROWS) cells.push(Array(cols).fill(''));
  if (action === 'del-row' && cells.length > 1) cells.pop();
  if (action === 'add-col' && cols < MAX_COLS) cells = cells.map((row) => [...row, '']);
  if (action === 'del-col' && cols > 1) cells = cells.map((row) => row.slice(0, -1));
  void commitSelected({ cells });
}

// ---------- Chart ----------

function syncChart(el: CanvasElement): void {
  if (idle(chartType)) chartType.value = el.chartType;
  const key = `chart:${el.id}:${el.data.length}`;
  if (key !== shape) {
    shape = key;
    dataRows.replaceChildren(
      ...el.data.map((_, i) => {
        const row = document.createElement('div');
        row.className = 'data-row';
        const labelInput = document.createElement('input');
        labelInput.type = 'text';
        labelInput.maxLength = 30;
        labelInput.dataset.i = String(i);
        labelInput.dataset.field = 'label';
        labelInput.setAttribute('aria-label', `Data label ${i + 1}`);
        const valueInput = document.createElement('input');
        valueInput.type = 'number';
        valueInput.min = '0';
        valueInput.step = 'any';
        valueInput.dataset.i = String(i);
        valueInput.dataset.field = 'value';
        valueInput.setAttribute('aria-label', `Data value ${i + 1}`);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '×';
        remove.dataset.remove = String(i);
        remove.title = 'Delete this data point';
        remove.setAttribute('aria-label', `Delete data point ${i + 1}`);
        row.append(labelInput, valueInput, remove);
        return row;
      }),
    );
  }
  for (const input of dataRows.querySelectorAll<HTMLInputElement>('input')) {
    const point = el.data[Number(input.dataset.i)];
    if (point && idle(input)) input.value = String(input.dataset.field === 'label' ? point.label : point.value);
  }
  addPoint.disabled = el.data.length >= MAX_POINTS;
}

function onDataInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  const el = getSelected();
  if (!el || el.type !== 'chart' || input.dataset.i === undefined) return;
  const data: ChartPoint[] = el.data.map((d) => ({ ...d }));
  const point = data[Number(input.dataset.i)];
  if (!point) return;
  if (input.dataset.field === 'label') {
    point.label = input.value;
  } else {
    const value = Number(input.value);
    if (input.value.trim() === '' || !Number.isFinite(value) || value < 0) return; // wait for a valid number
    point.value = value;
  }
  editSelected({ data });
}

// ---------- Diagram ----------

function option(value: string, label: string): HTMLOptionElement {
  const node = document.createElement('option');
  node.value = value;
  node.textContent = label;
  return node;
}

function removeButton(kind: 'node' | 'edge', index: number): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '×';
  button.dataset.remove = kind;
  button.dataset.i = String(index);
  button.title = kind === 'node' ? 'Delete this node' : 'Delete this line';
  button.setAttribute('aria-label', `${button.title} (${index + 1})`);
  return button;
}

function syncDiagram(el: CanvasElement): void {
  if (idle(diagramType)) diagramType.value = el.diagramType;
  if (idle(diagramDir)) diagramDir.value = el.direction === 'right' ? 'right' : 'down';

  // Rebuild the rows only when their makeup changes (count, diagram type, or node ids).
  const key = `diagram:${el.id}:${el.diagramType}:${el.nodes.map((n) => n.id).join(',')}:${el.edges.length}`;
  if (key !== shape) {
    shape = key;
    const kinds = KINDS[el.diagramType];
    nodeRows.replaceChildren(
      ...el.nodes.map((node, i) => {
        const row = document.createElement('div');
        row.className = 'data-row node';
        const label = document.createElement('input');
        label.type = 'text';
        label.maxLength = 40;
        label.dataset.i = String(i);
        label.dataset.field = 'label';
        label.setAttribute('aria-label', `Node ${i + 1} label`);
        const kind = document.createElement('select');
        kind.dataset.i = String(i);
        kind.dataset.field = 'kind';
        kind.setAttribute('aria-label', `Node ${i + 1} shape`);
        kind.append(...kinds.map(([value, text]) => option(value, text)));
        // A shape from the other diagram type is still shown so it doesn't change silently.
        if (!kinds.some(([value]) => value === node.kind)) kind.append(option(node.kind, node.kind));
        row.append(label, kind, removeButton('node', i));
        return row;
      }),
    );
    edgeRows.replaceChildren(
      ...el.edges.map((_, i) => {
        const row = document.createElement('div');
        row.className = 'data-row edge';
        for (const field of ['from', 'to'] as const) {
          const select = document.createElement('select');
          select.dataset.i = String(i);
          select.dataset.field = field;
          select.setAttribute('aria-label', `Line ${i + 1}: ${field === 'from' ? 'from' : 'to'}`);
          row.append(select);
        }
        const label = document.createElement('input');
        label.type = 'text';
        label.maxLength = 24;
        label.dataset.i = String(i);
        label.dataset.field = 'label';
        label.setAttribute('aria-label', `Line ${i + 1} label`);
        row.append(label, removeButton('edge', i));
        return row;
      }),
    );
  }

  for (const control of nodeRows.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')) {
    const node = el.nodes[Number(control.dataset.i)];
    if (node && idle(control)) control.value = control.dataset.field === 'kind' ? node.kind : node.label;
  }
  // The "from/to" options use the latest node labels.
  const choices = el.nodes.map((n, i) => [n.id, n.label || `Node ${i + 1}`] as const);
  for (const select of edgeRows.querySelectorAll<HTMLSelectElement>('select')) {
    const edge = el.edges[Number(select.dataset.i)];
    if (!edge) continue;
    if (idle(select)) {
      select.replaceChildren(...choices.map(([id, label]) => option(id, label)));
      select.value = select.dataset.field === 'from' ? edge.from : edge.to;
    }
  }
  for (const input of edgeRows.querySelectorAll<HTMLInputElement>('input')) {
    const edge = el.edges[Number(input.dataset.i)];
    if (edge && idle(input)) input.value = edge.label;
  }
  addNode.disabled = el.nodes.length >= MAX_NODES;
  addEdge.disabled = el.nodes.length < 2 || el.edges.length >= MAX_EDGES;
}

/** The selected diagram element, or null. */
const selectedDiagram = () => {
  const el = getSelected();
  return el?.type === 'diagram' ? el : null;
};

function onNodeChange(event: Event): void {
  const control = event.target as HTMLInputElement | HTMLSelectElement;
  const el = selectedDiagram();
  if (!el || control.dataset.i === undefined) return;
  const nodes: DiagramNode[] = el.nodes.map((n) => ({ ...n }));
  const node = nodes[Number(control.dataset.i)];
  if (!node) return;
  if (control.dataset.field === 'kind') {
    node.kind = control.value as NodeKind;
    void commitSelected({ nodes });
  } else {
    node.label = control.value;
    editSelected({ nodes });
  }
}

function onEdgeChange(event: Event): void {
  const control = event.target as HTMLInputElement | HTMLSelectElement;
  const el = selectedDiagram();
  if (!el || control.dataset.i === undefined) return;
  const edges: DiagramEdge[] = el.edges.map((e) => ({ ...e }));
  const edge = edges[Number(control.dataset.i)];
  if (!edge) return;
  const field = control.dataset.field as 'from' | 'to' | 'label';
  edge[field] = control.value;
  if (field === 'label') editSelected({ edges });
  else void commitSelected({ edges });
}

function onDiagramRemove(event: Event): void {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-remove]');
  const el = selectedDiagram();
  if (!button || !el) return;
  const index = Number(button.dataset.i);
  if (button.dataset.remove === 'edge') {
    void commitSelected({ edges: el.edges.filter((_, i) => i !== index) });
    return;
  }
  // Deleting a node also deletes the lines connected to it.
  const removed = el.nodes[index]?.id;
  void commitSelected({
    nodes: el.nodes.filter((_, i) => i !== index),
    edges: el.edges.filter((e) => e.from !== removed && e.to !== removed),
  });
}

function addDiagramNode(): void {
  const el = selectedDiagram();
  if (!el || el.nodes.length >= MAX_NODES) return;
  // A new id that isn't in use yet: n1, n2, ...
  let n = el.nodes.length + 1;
  while (el.nodes.some((node) => node.id === `n${n}`)) n++;
  const kind = KINDS[el.diagramType][el.diagramType === 'network' ? 6 : 1]![0];
  const last = el.nodes.at(-1);
  void commitSelected({
    nodes: [...el.nodes, { id: `n${n}`, label: `Node ${n}`, kind }],
    // Connected from the last node right away so it doesn't float on its own.
    edges: last && el.edges.length < MAX_EDGES ? [...el.edges, { from: last.id, to: `n${n}`, label: '' }] : el.edges,
  });
}

function addDiagramEdge(): void {
  const el = selectedDiagram();
  if (!el || el.nodes.length < 2 || el.edges.length >= MAX_EDGES) return;
  void commitSelected({ edges: [...el.edges, { from: el.nodes[0]!.id, to: el.nodes.at(-1)!.id, label: '' }] });
}

function sync(el: CanvasElement | null): void {
  diagramBox.hidden = el?.type !== 'diagram';
  if (el?.type === 'diagram') syncDiagram(el);
  tableBox.hidden = el?.type !== 'table';
  chartBox.hidden = el?.type !== 'chart';
  if (el?.type === 'table') syncTable(el);
  else if (el?.type === 'chart') syncChart(el);
  else if (el?.type !== 'diagram') shape = '';
}

export function initPropsData(): void {
  onEditorSync(sync);

  diagramType.addEventListener('change', () => {
    void commitSelected({ diagramType: diagramType.value as CanvasElement['diagramType'] });
  });
  diagramDir.addEventListener('change', () => {
    void commitSelected({ direction: diagramDir.value as CanvasElement['direction'] });
  });
  nodeRows.addEventListener('input', onNodeChange);
  edgeRows.addEventListener('input', onEdgeChange);
  nodeRows.addEventListener('click', onDiagramRemove);
  edgeRows.addEventListener('click', onDiagramRemove);
  addNode.addEventListener('click', addDiagramNode);
  addEdge.addEventListener('click', addDiagramEdge);

  cellGrid.addEventListener('input', onCellInput);
  for (const button of tableBox.querySelectorAll<HTMLButtonElement>('[data-table]')) {
    button.addEventListener('click', () => resizeTable(button.dataset.table!));
  }

  chartType.addEventListener('change', () => {
    void commitSelected({ chartType: chartType.value as CanvasElement['chartType'] });
  });
  dataRows.addEventListener('input', onDataInput);
  dataRows.addEventListener('click', (event) => {
    const index = (event.target as HTMLElement).dataset.remove;
    const el = getSelected();
    if (index === undefined || !el || el.type !== 'chart') return;
    void commitSelected({ data: el.data.filter((_, i) => i !== Number(index)) });
  });
  addPoint.addEventListener('click', () => {
    const el = getSelected();
    if (!el || el.type !== 'chart' || el.data.length >= MAX_POINTS) return;
    void commitSelected({ data: [...el.data, { label: `Data ${el.data.length + 1}`, value: 50 }] });
  });
}
