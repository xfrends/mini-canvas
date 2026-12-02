/**
 * Design system dialog.
 *
 * Used in two places:
 * - "New design": must be filled in before the design is created
 * - the design system button in the top bar: view/change the active design's
 *
 * Three steps:
 * 1. Source : choose Website, .md file, or a file exported from another design
 * 2. Import : website -> the server guesses colors & font from that site's CSS;
 *             .md file -> its content becomes the style notes, #hex colors in it are used too;
 *             exported file -> the design system is taken over as is
 * 3. Review : the import result is checked/adjusted, then saved. "Re-import" goes back to step 1.
 *
 * A design that already has a design system opens straight at step 3.
 *
 * "Export" in the Review step downloads what is in the form as a .json file; that is the file
 * the "Exported file" source reads, so a design system can be carried over to a new design.
 */
import { getState, onCanvasChange, postAction, type DesignSystem } from './canvas-view.ts';

type ColorKey = keyof DesignSystem['colors'];
const COLOR_KEYS: ColorKey[] = ['background', 'text', 'primary', 'secondary', 'accent'];
const DEFAULTS: DesignSystem['colors'] = {
  background: '#ffffff',
  text: '#111827',
  primary: '#2563eb',
  secondary: '#64748b',
  accent: '#f59e0b',
};
const MAX_NOTES = 20_000;

const dialog = document.querySelector<HTMLDialogElement>('#ds-dialog')!;
const form = dialog.querySelector('form')!;
const heading = document.querySelector<HTMLElement>('#ds-heading')!;
const urlInput = document.querySelector<HTMLInputElement>('#ds-url')!;
const fetchBtn = document.querySelector<HTMLButtonElement>('#ds-fetch')!;
const fileInput = document.querySelector<HTMLInputElement>('#ds-file')!;
const status = document.querySelector<HTMLElement>('#ds-status')!;
const nameInput = document.querySelector<HTMLInputElement>('#ds-name')!;
const fontSelect = document.querySelector<HTMLSelectElement>('#ds-font')!;
const notesInput = document.querySelector<HTMLTextAreaElement>('#ds-notes')!;
const submitBtn = document.querySelector<HTMLButtonElement>('#ds-submit')!;
const topbarBtn = document.querySelector<HTMLButtonElement>('#ds-button')!;
const topbarName = document.querySelector<HTMLElement>('#ds-button-name')!;
const topbarDots = document.querySelector<HTMLElement>('#ds-button-dots')!;

const steps = [...dialog.querySelectorAll<HTMLElement>('#ds-steps li')];
const stepPanes = [...dialog.querySelectorAll<HTMLElement>('[data-ds-step]')];
const webPane = document.querySelector<HTMLElement>('#ds-web')!;
const mdPane = document.querySelector<HTMLElement>('#ds-md')!;
const originLabel = document.querySelector<HTMLElement>('#ds-origin')!;
const fileLabel = document.querySelector<HTMLElement>('#ds-file-label')!;
const exportBtn = document.querySelector<HTMLButtonElement>('#ds-export')!;
const reimportBtn = document.querySelector<HTMLButtonElement>('#ds-reimport')!;
const backBtn = document.querySelector<HTMLButtonElement>('#ds-back')!;

const colorInput = (key: ColorKey) => document.querySelector<HTMLInputElement>(`#ds-color-${key}`)!;

/** Where the current form content came from (URL / file name / "form"); saved along as a note. */
let source = 'form';
/** The step on screen, and whether the Review step already has content to go back to. */
let step: 1 | 2 | 3 = 1;
let hasResult = false;

type SourceKind = 'web' | 'md' | 'json';
/** The file source chosen in step 1: decides what the file picker accepts and how the file is read. */
let fileKind: 'md' | 'json' = 'md';
const FILE_SOURCES = {
  md: { label: 'Choose an .md file', accept: '.md,.markdown,.txt,text/markdown,text/plain' },
  json: { label: 'Choose an exported .json file', accept: '.json,application/json' },
};

function goTo(next: 1 | 2 | 3): void {
  step = next;
  for (const pane of stepPanes) pane.hidden = Number(pane.dataset.dsStep) !== next;
  for (const item of steps) {
    const n = Number(item.dataset.step);
    item.classList.toggle('done', n < next);
    if (n === next) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  }
  submitBtn.hidden = next !== 3;
  // From step 1 you can only go back when re-importing (there is a previous result).
  backBtn.hidden = next === 3 || (next === 1 && !hasResult);
  if (next === 3) {
    hasResult = true;
    originLabel.textContent = source === 'form' ? 'Filled in manually' : `Source: ${source}`;
  }
}

/** Step 2 for the source chosen in step 1. */
function pickSource(kind: SourceKind): void {
  webPane.hidden = kind !== 'web';
  mdPane.hidden = kind === 'web';
  if (kind !== 'web') {
    fileKind = kind;
    fileLabel.textContent = FILE_SOURCES[kind].label;
    fileInput.accept = FILE_SOURCES[kind].accept;
  }
  setStatus('');
  goTo(2);
  if (kind === 'web') urlInput.focus();
  else fileInput.focus();
}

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

function setStatus(message: string, kind: 'info' | 'error' = 'info'): void {
  status.textContent = message;
  status.hidden = !message;
  status.classList.toggle('error', kind === 'error');
}

function fill(ds: Partial<DesignSystem>): void {
  if (ds.name !== undefined) nameInput.value = ds.name;
  for (const key of COLOR_KEYS) {
    const value = ds.colors?.[key];
    if (value) colorInput(key).value = toHex(value);
  }
  if (ds.fontFamily) fontSelect.value = ds.fontFamily;
  if (ds.notes !== undefined) notesInput.value = ds.notes.slice(0, MAX_NOTES);
  if (ds.source) source = ds.source;
}

function read(): DesignSystem {
  return {
    name: nameInput.value.trim(),
    source,
    colors: Object.fromEntries(COLOR_KEYS.map((key) => [key, colorInput(key).value])) as DesignSystem['colors'],
    fontFamily: fontSelect.value as DesignSystem['fontFamily'],
    notes: notesInput.value.slice(0, MAX_NOTES),
  };
}

// ---------- Import from a website ----------

async function importFromUrl(): Promise<void> {
  const url = urlInput.value.trim();
  if (!url) {
    urlInput.focus();
    return;
  }
  fetchBtn.disabled = true;
  setStatus('Reading website…');
  try {
    const res = await fetch('/api/design-system/extract', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? 'Failed to read the website.');
    fill(body as DesignSystem);
    goTo(3);
    setStatus(body.detectedColors > 0 ? '' : 'The website was read, but no colors were detected. Set the colors below.');
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), 'error');
  } finally {
    fetchBtn.disabled = false;
  }
}

// ---------- Import from a .md file ----------

/** Keywords (Indonesian & English) for recognizing a color's role on a line. */
const ROLE_WORDS: Record<ColorKey, RegExp> = {
  background: /background|latar|\bbg\b|surface/i,
  text: /\btext\b|teks|foreground|\bink\b|tulisan/i,
  primary: /primary|utama|brand|merek/i,
  secondary: /secondary|sekunder|pendukung/i,
  accent: /accent|aksen|highlight|penekanan/i,
};

function parseMarkdown(markdown: string, fileName: string): Partial<DesignSystem> {
  const colors: Partial<DesignSystem['colors']> = {};
  const loose: string[] = []; // colors with no clear role
  for (const line of markdown.split('\n')) {
    const hexes = line.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g);
    if (!hexes) continue;
    const role = COLOR_KEYS.find((key) => ROLE_WORDS[key].test(line));
    if (role && !colors[role]) colors[role] = hexes[0];
    else loose.push(...hexes);
  }
  // Unlabeled colors fill the brand roles that are still empty, in order of appearance.
  for (const key of ['primary', 'secondary', 'accent'] as const) {
    if (!colors[key] && loose.length > 0) colors[key] = loose.shift();
  }

  const font = /\bmono(space)?\b|courier|consolas/i.test(markdown)
    ? 'mono'
    : /\bserif\b/i.test(markdown) && !/sans[- ]serif/i.test(markdown)
      ? 'serif'
      : undefined;
  const title = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim();

  return {
    name: (title ?? fileName.replace(/\.(md|markdown|txt)$/i, '')).slice(0, 80),
    colors: colors as DesignSystem['colors'],
    fontFamily: font,
    notes: markdown,
    source: fileName,
  };
}

// ---------- Export to / import from a .json file ----------

/** Marks a file as a mini-canvas design system export. */
const EXPORT_FORMAT = 'mini-canvas/design-system';

function exportToFile(): void {
  const designSystem = read();
  const content = { format: EXPORT_FORMAT, version: 1, designSystem };
  const slug = designSystem.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'design-system';
  const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2) + '\n'], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${slug}.design-system.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const isHexColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);

/** Read an exported file. Throws an Error with a message for the user if it is not one. */
function parseExport(text: string): Partial<DesignSystem> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This is not a JSON file.');
  }
  const file = (data ?? {}) as { format?: unknown; designSystem?: unknown };
  const ds = file.designSystem as Partial<Record<keyof DesignSystem, unknown>> | null | undefined;
  if (file.format !== EXPORT_FORMAT || !ds || typeof ds !== 'object') {
    throw new Error('This file is not a design system exported from mini-canvas.');
  }
  const given = (ds.colors && typeof ds.colors === 'object' ? ds.colors : {}) as Record<string, unknown>;
  if (!COLOR_KEYS.every((key) => isHexColor(given[key]))) {
    throw new Error('The colors in this file are incomplete or invalid.');
  }
  return {
    name: typeof ds.name === 'string' ? ds.name.trim().slice(0, 80) : '',
    colors: Object.fromEntries(COLOR_KEYS.map((key) => [key, given[key]])) as DesignSystem['colors'],
    fontFamily: ds.fontFamily === 'serif' || ds.fontFamily === 'mono' ? ds.fontFamily : 'sans',
    notes: typeof ds.notes === 'string' ? ds.notes : '',
    // The original source (a URL, a file name) is kept; a hand-filled one is credited to the file.
    source: typeof ds.source === 'string' && ds.source.trim() && ds.source !== 'form' ? ds.source.trim().slice(0, 300) : '',
  };
}

async function importFromFile(): Promise<void> {
  const file = fileInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    if (fileKind === 'json') {
      const imported = parseExport(text);
      fill({ ...imported, source: imported.source || file.name.slice(0, 300) });
      goTo(3);
      setStatus('');
      return;
    }
    fill(parseMarkdown(text, file.name));
    goTo(3);
    setStatus(
      text.length > MAX_NOTES ? `Style notes were truncated to ${MAX_NOTES.toLocaleString('en-US')} characters.` : '',
    );
  } catch (err) {
    setStatus(fileKind === 'json' && err instanceof Error ? err.message : 'The file could not be read.', 'error');
  } finally {
    fileInput.value = '';
  }
}

// ---------- Open the dialog ----------

/**
 * Show the dialog and wait for the result.
 * Returns the filled-in design system, or null if canceled.
 */
export function askDesignSystem(options: { title: string; submit: string; initial?: DesignSystem | null }): Promise<DesignSystem | null> {
  heading.textContent = options.title;
  submitBtn.textContent = options.submit;
  form.reset();
  source = 'form';
  fill({ colors: DEFAULTS, fontFamily: 'sans', notes: '', name: '' });
  if (options.initial) fill(options.initial);
  urlInput.value = '';
  setStatus('');
  dialog.returnValue = '';
  // Already has a design system -> go straight to review; not yet -> start by choosing a source.
  hasResult = false;
  goTo(options.initial ? 3 : 1);
  dialog.showModal();

  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' ? read() : null), { once: true });
  });
}

// ---------- Top bar button ----------

function renderTopbar(ds: DesignSystem | null): void {
  topbarName.textContent = ds?.name ?? 'Set up design system';
  topbarDots.replaceChildren(
    ...(ds ? (['primary', 'secondary', 'accent'] as const) : []).map((key) => {
      const dot = document.createElement('span');
      dot.style.background = ds!.colors[key];
      return dot;
    }),
  );
}

async function editCurrent(): Promise<void> {
  const current = getState()?.designSystem ?? null;
  const next = await askDesignSystem({ title: 'Design system', submit: 'Save', initial: current });
  if (next) await postAction({ action: 'set_design_system', designSystem: next });
}

export function initDesignSystem(): void {
  fetchBtn.addEventListener('click', () => void importFromUrl());
  // Enter in the URL field = fetch from the website, not submit the form.
  urlInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void importFromUrl();
    }
  });
  fileInput.addEventListener('change', () => void importFromFile());
  for (const button of dialog.querySelectorAll<HTMLButtonElement>('.ds-source')) {
    button.addEventListener('click', () => pickSource(button.dataset.source as SourceKind));
  }
  exportBtn.addEventListener('click', exportToFile);
  reimportBtn.addEventListener('click', () => {
    setStatus('');
    goTo(1);
  });
  backBtn.addEventListener('click', () => {
    setStatus('');
    goTo(step === 2 ? 1 : 3);
  });
  topbarBtn.addEventListener('click', () => void editCurrent());
  onCanvasChange((state) => renderTopbar(state.designSystem));
}
