/**
 * Templates tab: sets of ready-made slides, drawn in the size, colors and typeface of the open design
 * (lib/templates.ts). A click on a slide adds that one, the button adds the whole set.
 */
import { applyCanvas, getState, onCanvasChange, type CanvasState } from './canvas-view.ts';
import { fitTexts, renderElement, svgEl, type Slide } from './render.ts';
import { isMobile, openTab, showTab } from './sidebar.ts';

interface Template {
  id: string;
  name: string;
  about: string;
  slides: Slide[];
}

const list = document.querySelector<HTMLElement>('#template-list')!;
const note = document.querySelector<HTMLElement>('#template-note')!;
/** What the templates on screen were drawn for. */
let drawnFor = '';
let busy = false;

function say(message: string): void {
  note.textContent = message;
  note.hidden = !message;
}

async function use(template: string, slide?: number): Promise<void> {
  if (busy) return;
  busy = true;
  say('');
  try {
    const res = await fetch('/api/templates', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ template, slide }) });
    if (!res.ok) throw new Error(((await res.json()) as { error?: string }).error);
    await applyCanvas(res);
    if (isMobile()) showTab(null); // the menu lies over the canvas there
  } catch (err) {
    say((err instanceof Error && err.message) || 'Could not add the template.');
  } finally {
    busy = false;
  }
}

function draw(templates: Template[], { width, height }: CanvasState): void {
  const drawings: SVGSVGElement[] = [];
  const sets = templates.map((template) => {
    const set = document.createElement('section');
    set.className = 'template';
    const [title, about, all, slides] = [document.createElement('h3'), document.createElement('p'), document.createElement('button'), document.createElement('div')];
    title.textContent = template.name;
    about.className = 'muted';
    about.textContent = template.about;
    all.type = 'button';
    all.className = 'btn';
    all.textContent = `Use all ${template.slides.length}`;
    all.setAttribute('aria-label', `Use all ${template.slides.length} slides of ${template.name}`);
    all.addEventListener('click', () => void use(template.id));
    slides.className = 'template-slides';
    template.slides.forEach((slide, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'template-slide';
      button.style.aspectRatio = `${width} / ${height}`;
      button.title = 'Add this slide';
      button.setAttribute('aria-label', `Add slide ${i + 1} of ${template.name}`);
      const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
      svg.append(...slide.elements.map((el) => renderElement(el, slide.elements)));
      drawings.push(svg);
      button.append(svg);
      button.addEventListener('click', () => void use(template.id, i + 1));
      slides.append(button);
    });
    set.append(title, all, about, slides);
    return set;
  });
  list.replaceChildren(...sets);
  drawings.forEach(fitTexts); // text can only be measured in the document
}

/** Fetch and draw the templates, if the tab is open and they were drawn for another size or style. */
async function refresh(): Promise<void> {
  const state = getState();
  if (!state || openTab() !== 'templates') return;
  const wanted = JSON.stringify([state.width, state.height, state.designSystem, document.body.dataset.mode]);
  if (wanted === drawnFor) return;
  drawnFor = wanted;
  try {
    const res = await fetch('/api/templates');
    if (!res.ok) throw new Error();
    const { templates } = (await res.json()) as { templates: Template[] };
    if (drawnFor !== wanted) return; // the design changed meanwhile
    draw(templates, state);
    say('');
  } catch {
    drawnFor = '';
    say('Could not load the templates.');
  }
}

export function initTemplates(): void {
  onCanvasChange(() => void refresh());
  document.querySelector('.rail-btn[data-tab="templates"]')!.addEventListener('click', () => void refresh());
}
