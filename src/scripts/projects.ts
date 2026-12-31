/**
 * Start page (pages/index.astro): the things that change something. The page itself is drawn
 * by the server; after a change it is loaded again, and a new project is opened right away.
 *
 * - projects: new, rename, delete (/api/projects)
 * - the members of a project (/api/projects/members)
 * - designs: rename, delete (/api/designs)
 * - grid or list, remembered per browser; dates written as "Edited 3 hours ago"
 */
const dialog = document.querySelector<HTMLDialogElement>('#name-dialog')!;
const dialogTitle = document.querySelector<HTMLElement>('#name-dialog-title')!;
const dialogHint = document.querySelector<HTMLElement>('#name-dialog-hint')!;
const nameInput = document.querySelector<HTMLInputElement>('#name-input')!;
const saveButton = document.querySelector<HTMLButtonElement>('#name-save')!;
const form = dialog.querySelector('form')!;

async function request<T = { id?: string }>(path: string, init: RequestInit = {}): Promise<T | null> {
  try {
    const res = await fetch(path, { cache: 'no-store', ...init });
    if (res.status === 401) {
      location.assign('/login');
      return null;
    }
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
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

// ---------- Members ----------

interface User {
  id: string;
  username: string;
}
interface Members {
  owner?: User;
  members: User[];
  others: User[];
  canManage: boolean;
}
const membersDialog = document.querySelector<HTMLDialogElement>('#members-dialog')!;
const membersList = document.querySelector<HTMLElement>('#members-list')!;
const membersAdd = document.querySelector<HTMLFormElement>('#members-add')!;
const membersUser = document.querySelector<HTMLSelectElement>('#members-user')!;
const leaveButton = document.querySelector<HTMLButtonElement>('#members-leave')!;
let membersOf = '';
let membersChanged = false;
const membersUrl = () => `/api/projects/members?id=${encodeURIComponent(membersOf)}`;

function showMembers({ owner, members, others, canManage }: Members): void {
  const row = (user: User, note?: string) => {
    const item = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = user.username; // chosen by the user: never as HTML
    item.append(name);
    if (note) {
      const small = document.createElement('small');
      small.textContent = note;
      item.append(small);
    } else if (canManage) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove ${user.username}`);
      remove.addEventListener('click', () => void changeMembers(`${membersUrl()}&user=${encodeURIComponent(user.id)}`, { method: 'DELETE' }));
      item.append(remove);
    }
    return item;
  };
  membersList.replaceChildren(...(owner ? [row(owner, 'Owner')] : []), ...members.map((user) => row(user)));
  document.querySelector('#members-hint')!.textContent = !canManage
    ? 'The owner of the project chooses its members.'
    : others.length > 0 || members.length > 0
      ? 'Members can open this project and make and edit designs in it. The project and all its designs stay yours.'
      : 'There is nobody to add yet. The owner of this Mini Canvas invites new people, under Users in the menu.';
  membersAdd.hidden = others.length === 0;
  membersUser.replaceChildren(new Option('Choose a user…', '', true, true), ...others.map((user) => new Option(user.username, user.id)));
  leaveButton.hidden = canManage;
}

async function changeMembers(path: string, init: RequestInit): Promise<void> {
  const next = await request<Members>(path, init);
  if (!next) return;
  membersChanged = true;
  showMembers(next);
}

async function openMembers(id: string, name: string): Promise<void> {
  membersOf = id;
  const now = await request<Members>(membersUrl());
  if (!now) return;
  document.querySelector('#members-title')!.textContent = `Members of ${name}`;
  showMembers(now);
  membersDialog.showModal();
}
membersAdd.addEventListener('submit', (event) => {
  event.preventDefault();
  void changeMembers('/api/projects/members', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: membersOf, userId: membersUser.value }),
  });
});
leaveButton.addEventListener('click', async () => {
  if (!window.confirm('Leave this project? You can only come back if its owner adds you again.')) return;
  if (await request(`${membersUrl()}&user=${encodeURIComponent(document.body.dataset.user ?? '')}`, { method: 'DELETE' })) location.assign('/');
});
document.querySelector('#members-close')!.addEventListener('click', () => membersDialog.close());
membersDialog.addEventListener('close', () => {
  if (membersChanged) location.reload(); // the number on the button
});

// ---------- Import a PowerPoint file ----------

const MAX_PPTX_MB = 95;
const pptxInput = document.querySelector<HTMLInputElement>('#pptx-file')!;
const importDialog = document.querySelector<HTMLDialogElement>('#import-dialog')!;
const importTitle = document.querySelector<HTMLElement>('#import-title')!;
const importText = document.querySelector<HTMLElement>('#import-text')!;
const importNotes = document.querySelector<HTMLElement>('#import-notes')!;
const importClose = document.querySelector<HTMLButtonElement>('#import-close')!;
const importOpen = document.querySelector<HTMLAnchorElement>('#import-open')!;
let importInto = '';
let importing = false;

/** The dialog while a file is read, and what came of it. Without `done` it cannot be closed yet. */
function showImport(title: string, text: string, done?: { open?: string; notes?: string[] }): void {
  importing = !done;
  importTitle.textContent = title;
  importText.textContent = text;
  importNotes.replaceChildren(
    ...(done?.notes ?? []).map((note) => {
      const item = document.createElement('li');
      item.textContent = note;
      return item;
    }),
  );
  importNotes.hidden = !done?.notes?.length;
  importClose.hidden = !done || !!done.open;
  importOpen.hidden = !done?.open;
  if (done?.open) importOpen.href = done.open;
  if (!importDialog.open) importDialog.showModal();
}
importDialog.addEventListener('cancel', (event) => importing && event.preventDefault());
importDialog.addEventListener('close', () => {
  if (!importOpen.hidden) location.reload(); // the new design is in the list
});
importClose.addEventListener('click', () => importDialog.close());

async function importPptx(file: File): Promise<void> {
  if (file.size > MAX_PPTX_MB * 1024 * 1024) {
    return showImport('This file is too large', `A presentation can be up to ${MAX_PPTX_MB} MB. In PowerPoint, "Compress Pictures" makes it smaller.`, {});
  }
  showImport(`Importing ${file.name}`, 'Reading the slides. A large presentation can take a minute.');
  try {
    const query = new URLSearchParams({ project: importInto, name: file.name });
    const res = await fetch(`/api/import?${query}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file });
    if (res.status === 401) return location.assign('/login');
    const made = (await res.json().catch(() => ({}))) as { id?: string; slides?: number; notes?: string[]; error?: string };
    if (!res.ok || !made.id) return showImport('The file was not imported', made.error ?? `The server answered ${res.status}.`, {});
    const address = `/project/${importInto}?design=${made.id}`;
    if (!made.notes?.length) return location.assign(address);
    showImport(`${made.slides} ${made.slides === 1 ? 'slide' : 'slides'} imported`, 'Some things look different from the original:', { open: address, notes: made.notes });
  } catch {
    showImport('The file was not imported', 'Could not reach the server.', {});
  }
}
pptxInput.addEventListener('change', () => {
  const file = pptxInput.files?.[0];
  pptxInput.value = ''; // the same file can be chosen again
  if (file) void importPptx(file);
});

document.addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLElement>('[data-do]');
  if (!button) return;
  const holder = button.closest<HTMLElement>('[data-id]');
  const { id = '', name = '' } = holder?.dataset ?? {};
  switch (button.dataset.do) {
    case 'new-project':
      return newProject();
    case 'import-pptx':
      importInto = id;
      return pptxInput.click();
    case 'members':
      return void openMembers(id, name);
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
