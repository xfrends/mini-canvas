/**
 * Start page (pages/index.astro): the things that change something. The page itself is drawn
 * by the server; after a change it is loaded again, and a new project is opened right away.
 *
 * - projects: new, rename, delete (/api/projects)
 * - designs: rename, delete (/api/designs)
 * - grid or list, remembered per browser; dates written as "Edited 3 hours ago"
 */
const dialog = document.querySelector<HTMLDialogElement>('#name-dialog')!;
const dialogTitle = document.querySelector<HTMLElement>('#name-dialog-title')!;
const dialogHint = document.querySelector<HTMLElement>('#name-dialog-hint')!;
const nameInput = document.querySelector<HTMLInputElement>('#name-input')!;
const saveButton = document.querySelector<HTMLButtonElement>('#name-save')!;
const form = dialog.querySelector('form')!;

async function request(path: string, init: RequestInit): Promise<{ id?: string } | null> {
  try {
    const res = await fetch(path, { cache: 'no-store', ...init });
    if (res.status === 401) {
      location.assign('/login');
      return null;
    }
    const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
    if (!res.ok) {
      window.alert(body.error ?? 'That could not be done.');
      return null;
    }
    return body;
  } catch {
    window.alert('Could not reach the server.');
    return null;
  }
}

const post = (path: string, body: Record<string, unknown>) =>
  request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** What the name dialog saves when it is confirmed. */
let save: ((name: string) => Promise<void>) | null = null;

function askName(options: { title: string; button: string; hint?: string; name?: string; save: (name: string) => Promise<void> }): void {
  dialogTitle.textContent = options.title;
  saveButton.textContent = options.button;
  dialogHint.textContent = options.hint ?? '';
  dialogHint.hidden = !options.hint;
  nameInput.value = options.name ?? '';
  save = options.save;
  dialog.showModal();
  nameInput.select();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = nameInput.value.trim();
  if (!name || !save) return;
  saveButton.disabled = true;
  await save(name);
  saveButton.disabled = false;
});
document.querySelector('#name-cancel')!.addEventListener('click', () => dialog.close());

function newProject(): void {
  askName({
    title: 'New project',
    button: 'Create project',
    hint: 'A project keeps related designs together, for example one client or one campaign.',
    save: async (name) => {
      const made = await post('/api/projects', { action: 'new', name });
      // A new project is where the user wants to work next: show it, ready for its first design.
      if (made?.id) location.assign(`/?project=${made.id}`);
    },
  });
}

function renameProject(id: string, name: string): void {
  askName({
    title: 'Rename project',
    button: 'Save',
    name,
    save: async (next) => {
      if (await post('/api/projects', { action: 'rename', id, name: next })) location.reload();
    },
  });
}

async function deleteProject(id: string, name: string, designs: number): Promise<void> {
  const what = designs === 0 ? '' : designs === 1 ? ' Its design will be deleted too.' : ` Its ${designs} designs will be deleted too.`;
  if (!window.confirm(`Delete the project "${name}"?${what} This cannot be undone.`)) return;
  if (await request(`/api/projects?id=${encodeURIComponent(id)}`, { method: 'DELETE' })) location.assign('/?view=projects');
}

function renameDesign(id: string, name: string): void {
  askName({
    title: 'Rename design',
    button: 'Save',
    name,
    save: async (title) => {
      if (await post('/api/designs', { action: 'rename', id, title })) location.reload();
    },
  });
}

async function deleteDesign(id: string, name: string): Promise<void> {
  if (!window.confirm(`Delete the design "${name}"? This cannot be undone.`)) return;
  if (await request(`/api/designs?id=${encodeURIComponent(id)}`, { method: 'DELETE' })) location.reload();
}

document.addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLElement>('[data-do]');
  if (!button) return;
  const holder = button.closest<HTMLElement>('[data-id]');
  const { id = '', name = '' } = holder?.dataset ?? {};
  switch (button.dataset.do) {
    case 'new-project':
      return newProject();
    case 'rename-project':
      return renameProject(id, name);
    case 'delete-project':
      return void deleteProject(id, name, Number(holder?.dataset.designs ?? 0));
    case 'rename-design':
      return renameDesign(id, name);
    case 'delete-design':
      return void deleteDesign(id, name);
  }
});

// A slide picture that cannot be drawn leaves its frame empty.
for (const img of document.querySelectorAll<HTMLImageElement>('.file-shot img')) {
  img.addEventListener('error', () => img.remove());
}

// ---------- Grid or list ----------

const LAYOUT_KEY = 'mini-canvas:homeLayout';
const main = document.querySelector<HTMLElement>('.home-main')!;
const layoutButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-layout]')];

function setLayout(layout: string): void {
  const list = layout === 'list';
  main.classList.toggle('as-list', list);
  for (const button of layoutButtons) button.setAttribute('aria-pressed', String((button.dataset.layout === 'list') === list));
}

for (const button of layoutButtons) {
  button.addEventListener('click', () => {
    setLayout(button.dataset.layout!);
    try {
      localStorage.setItem(LAYOUT_KEY, button.dataset.layout!);
    } catch {
      /* not remembered */
    }
  });
}
try {
  if (layoutButtons.length > 0) setLayout(localStorage.getItem(LAYOUT_KEY) ?? 'grid');
} catch {
  /* localStorage unavailable */
}

// ---------- Dates: "Edited 3 hours ago" ----------

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const fullDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
];

function ago(date: Date): string {
  const seconds = Math.max(0, (Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  for (const [unit, size] of STEPS) {
    if (seconds >= size) return relative.format(-Math.floor(seconds / size), unit);
  }
  return 'just now';
}

for (const time of document.querySelectorAll<HTMLTimeElement>('time[data-verb]')) {
  const date = new Date(time.dateTime);
  if (Number.isNaN(date.getTime())) continue;
  time.textContent = `${time.dataset.verb} ${ago(date)}`;
  time.title = fullDate.format(date);
}
