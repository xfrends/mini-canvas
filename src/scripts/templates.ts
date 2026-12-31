/**
 * Templates tab: ready-made slides (lib/templates.ts) and the ones the user saved from their own
 * designs (lib/own-templates.ts), drawn as they would go into the open design. A click on a slide
 * adds that one, the button adds the whole set.
 */
import { applyCanvas, getState, onCanvasChange, type CanvasState } from './canvas-view.ts';
import { openMenuAt } from './context-menu.ts';
import { flushPending } from './editor.ts';
import { fitTexts, renderElement, svgEl, type Slide } from './render.ts';
import { isMobile, openTab, showTab } from './sidebar.ts';

interface Template {
  id: string;
  name: string;
  about: string;
  slides: Slide[];
}

const list = document.querySelector<HTMLElement>('#template-list')!;
const own = document.querySelector<HTMLElement>('#template-own')!;
const ownList = document.querySelector<HTMLElement>('#template-own-list')!;
const matchLook = document.querySelector<HTMLInputElement>('#template-look')!;
const saveBtn = document.querySelector<HTMLButtonElement>('#template-save')!;
const note = document.querySelector<HTMLElement>('#template-note')!;
/** What the templates on screen were drawn for. */
let drawnFor = '';
let busy = false;

function say(message: string): void {
  note.textContent = message;
  note.hidden = !message;
}

/** Ask the server for something; a refusal is shown. One at a time. */
async function ask(method: 'POST' | 'DELETE', url: string, body?: Record<string, unknown>): Promise<Response | null> {
  if (busy) return null;
  busy = true;
  say('');
  try {
    const res = await fetch(url, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    if (res.ok) return res;
    say(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'That could not be done.');
  } catch {
    say('Could not reach the server.');
  } finally {
    busy = false;
  }
  return null;
}

const look = () => (matchLook.checked ? 'design' : 'own');

async function use(template: string, slide?: number): Promise<void> {
  const res = await ask('POST', '/api/templates', { action: 'use', template, slide, look: look() });
  if (!res) return;
  await applyCanvas(res);
  if (isMobile()) showTab(null); // the menu lies over the canvas there
}

/** After a change to the user's templates: fetch them again. */
function redraw(): Promise<void> {
  drawnFor = '';
  return refresh();
}

async function save(slide?: number): Promise<void> {
  const name = window.prompt('Name of the template')?.trim().slice(0, 60);
  if (!name) return;
  await flushPending(); // what was typed last belongs to it
  if (!(await ask('POST', '/api/templates', { action: 'save', name, slide }))) return;
  await redraw();
  say(`"${name}" is saved. It is here in all your designs.`);
}

function saveMenu(): void {
  const state = getState();
  if (!state) return;
  const what = document.body.dataset.mode === 'video' ? 'scene' : 'slide';
  if (state.slides.length === 1) return void save();
  const { left, bottom } = saveBtn.getBoundingClientRect();
  openMenuAt(left, bottom + 4, [
    [
      { label: `All ${state.slides.length} ${what}s`, run: () => void save() },
      { label: `Only this ${what}`, run: () => void save(state.activeSlide) },
    ],
  ]);
}

function button(label: string, title: string, run: (node: HTMLButtonElement) => void): HTMLButtonElement {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'btn';
  node.textContent = label;
  node.setAttribute('aria-label', title);
  node.addEventListener('click', (event) => {
    event.stopPropagation(); // a menu it opens must not be closed again by this click
    run(node);
  });
  return node;
}

/** Rename or delete one of the user's own. */
function ownMenu({ id, name }: Template, at: HTMLElement): void {
  const { left, bottom } = at.getBoundingClientRect();
  openMenuAt(left, bottom + 4, [
    [
      {
        label: 'Rename…',
        run: () => {
          const next = window.prompt('Name of the template', name)?.trim().slice(0, 60);
          if (next && next !== name) void ask('POST', '/api/templates', { action: 'rename', id, name: next }).then((res) => res && redraw());
        },
      },
      {
        label: 'Delete',
        run: () => {
          if (window.confirm(`Delete the template "${name}"? Designs made with it stay as they are.`)) void ask('DELETE', `/api/templates?id=${id}`).then((res) => res && redraw());
        },
      },
    ],
  ]);
}

/** Put `templates` in `into`; returns the drawings. */
function draw(into: HTMLElement, templates: Template[], { width, height }: CanvasState, mine: boolean): SVGSVGElement[] {
  const drawings: SVGSVGElement[] = [];
  const sets = templates.map((template) => {
    const set = document.createElement('section');
    set.className = 'template';
    const [title, about, tools, slides] = [document.createElement('h3'), document.createElement('p'), document.createElement('div'), document.createElement('div')];
    title.textContent = template.name;
    about.className = 'muted';
    about.textContent = template.about;
    tools.className = 'template-tools';
    const count = template.slides.length;
    if (count > 1) tools.append(button(`Use all ${count}`, `Use all ${count} slides of ${template.name}`, () => void use(template.id)));
    if (mine) tools.append(button('⋯', `Rename or delete ${template.name}`, (node) => ownMenu(template, node)));
    slides.className = 'template-slides';
    template.slides.forEach((slide, i) => {
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'template-slide';
      pick.style.aspectRatio = `${width} / ${height}`;
      pick.title = 'Add this slide';
      pick.setAttribute('aria-label', `Add slide ${i + 1} of ${template.name}`);
      const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
      // Ids of their own, so their gradients and clips are not mixed up with those of the open slide.
      svg.append(...slide.elements.map((el) => renderElement({ ...el, id: `${slide.id}-${el.id}`, from: `${slide.id}-${el.from}`, to: `${slide.id}-${el.to}` }, slide.elements.map((e) => ({ ...e, id: `${slide.id}-${e.id}` })))));
      drawings.push(svg);
      pick.append(svg);
      pick.addEventListener('click', () => void use(template.id, i + 1));
      slides.append(pick);
    });
    set.append(title, tools, about, slides);
    return set;
  });
  into.replaceChildren(...sets);
  return drawings;
}

/** Fetch and draw the templates, if the tab is open and they were drawn for another size or style. */
async function refresh(): Promise<void> {
  const state = getState();
  if (!state || openTab() !== 'templates') return;
  const wanted = JSON.stringify([state.width, state.height, state.designSystem, document.body.dataset.mode, look()]);
  if (wanted === drawnFor) return;
  drawnFor = wanted;
  try {
    const res = await fetch(`/api/templates?look=${look()}`);
    if (!res.ok) throw new Error();
    const found = (await res.json()) as { templates: Template[]; own: Template[] };
    if (drawnFor !== wanted) return; // the design changed meanwhile
    own.hidden = found.own.length === 0;
    // Text can only be measured in the document, so it is fitted once all is there.
    [...draw(list, found.templates, state, false), ...draw(ownList, found.own, state, true)].forEach(fitTexts);
    say('');
  } catch {
    drawnFor = '';
    say('Could not load the templates.');
  }
}

export function initTemplates(): void {
  onCanvasChange(() => void refresh());
  // Opened again: one may have been saved in another tab meanwhile.
  document.querySelector('.rail-btn[data-tab="templates"]')!.addEventListener('click', () => void redraw());
  matchLook.addEventListener('change', () => void refresh());
  saveBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    saveMenu();
  });
}
