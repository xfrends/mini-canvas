/**
 * Browser side of chat and designs.
 *
 * A design = one canvas + one conversation. The active design is stored on the server;
 * switching designs switches the canvas too. Chat messages always go to the
 * active design (POST /api/chat) and the reply is read as SSE.
 */
import { onCanvasChange, refreshCanvas } from './canvas-view.ts';
import { askDesignSystem } from './design-system.ts';
import { openTab } from './sidebar.ts';

interface DesignInfo {
  id: string;
  title: string;
  updatedAt: string;
  /** This design's agent, and its conversation id with that agent (null = never chatted). */
  agent: string;
  model: string | null;
  claudeSessionId: string | null;
}
interface AgentInfo {
  id: string;
  label: string;
  /** Name of the program; '' = no program, the LLM API. */
  command: string;
  available: boolean;
  /** Models it offers (empty if the list could not be fetched). */
  models: { id: string; label: string }[];
}
interface DesignStore {
  activeId: string;
  designs: DesignInfo[];
  /** The project these designs are in, and every project the user can open. */
  project?: { id: string; name: string };
  projects?: { id: string; name: string }[];
  /** The user owns the project: they may move and delete its designs. */
  canManage?: boolean;
}

const HISTORY_PREFIX = 'mini-canvas:chat:';
const TOOL_PREFIX = 'mcp__canvas__';

const messages = document.querySelector<HTMLElement>('#messages')!;
const form = document.querySelector<HTMLFormElement>('#composer')!;
const input = document.querySelector<HTMLTextAreaElement>('#input')!;
const agentSelect = document.querySelector<HTMLSelectElement>('#agent')!;
const modelSelect = document.querySelector<HTMLSelectElement>('#model')!;
const agentBtnLabel = document.querySelector<HTMLElement>('#agent-btn-label')!;
const sendBtn = document.querySelector<HTMLButtonElement>('#send')!;
const noAgent = document.querySelector<HTMLElement>('#no-agent')!;
const noAgentText = document.querySelector<HTMLElement>('#no-agent-text')!;
const noAgentRetry = document.querySelector<HTMLButtonElement>('#no-agent-retry')!;
const agentPop = document.querySelector<HTMLElement>('#pop-agent')!;
const stopBtn = document.querySelector<HTMLButtonElement>('#stop')!;
const newDesignBtn = document.querySelector<HTMLButtonElement>('#new-design')!;
const designList = document.querySelector<HTMLUListElement>('#design-list')!;
const topbarTitle = document.querySelector<HTMLElement>('#topbar-title')!;
const topbarDesign = document.querySelector<HTMLButtonElement>('#topbar-design')!;

let activeId: string | null = null;
let designs: DesignInfo[] = [];
/** Every project (to move a design), and the one this page is for. */
let projects: { id: string; name: string }[] = [];
let canManage = true;
const pageProject = document.querySelector<HTMLElement>('#topbar-project')?.dataset.project ?? '';
/** The chat turn being shown; null when the agent is not working for this page. */
let turnId: string | null = null;
/** The user pressed Stop in this turn. */
let stopped = false;

// ---------- Designs ----------

const showTab = (tab: string) => document.dispatchEvent(new CustomEvent('mini-canvas:show-tab', { detail: tab }));

const sameYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const otherYear = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });
const clockTime = new Intl.DateTimeFormat('en-US', { timeStyle: 'short' });

/** When a design last changed, short: "Today, 2:40 PM", "Yesterday", "Dec 3", "Dec 3, 2025". */
function whenChanged(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86_400_000);
  if (days === 0) return `Today, ${clockTime.format(date)}`;
  if (days === 1) return `Yesterday, ${clockTime.format(date)}`;
  return date.getFullYear() === now.getFullYear() ? sameYear.format(date) : otherYear.format(date);
}

const DESIGN_ICONS = {
  rename: '<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"></path>',
  duplicate: '<rect x="8" y="8" width="12" height="12" rx="2"></rect><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"></path>',
  remove: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"></path>',
};

function designAction(icon: keyof typeof DESIGN_ICONS, label: string, hint: string, onClick: () => void): HTMLButtonElement {
  const action = document.createElement('button');
  action.type = 'button';
  action.className = icon === 'remove' ? 'design-action danger' : 'design-action';
  action.title = hint;
  action.setAttribute('aria-label', label);
  action.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${DESIGN_ICONS[icon]}</svg>`;
  action.addEventListener('click', onClick);
  return action;
}

/** A small button with an invisible <select> over it: move the design to another project. */
function moveAction(design: DesignInfo): HTMLElement {
  const move = document.createElement('label');
  move.className = 'design-action design-move';
  move.title = 'Move to another project';
  move.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5a2 2 0 0 1 2-2h3.6l2.2 2.3h7.2a2 2 0 0 1 2 2v7.7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"></path><path d="M9 13.5h6M12.5 11l2.5 2.5-2.5 2.5"></path></svg>`;
  const select = document.createElement('select');
  select.setAttribute('aria-label', `Move design "${design.title}" to another project`);
  select.append(new Option('Move to project…', '', true, true));
  for (const project of projects) if (project.id !== pageProject) select.append(new Option(project.name, project.id));
  select.addEventListener('change', () => {
    if (select.value && !turnId) void postDesign({ action: 'move', id: design.id, projectId: select.value });
    select.value = '';
  });
  move.append(select);
  return move;
}

/**
 * The open design changes without its date changing (every edit on the canvas), so its picture
 * gets a new address each time the list is drawn after an edit.
 */
let canvasEdits = 0;

/** Redraw the design list and the active design's title in the top bar. */
function renderDesigns(): void {
  topbarTitle.textContent = designs.find((s) => s.id === activeId)?.title ?? '';

  designList.replaceChildren(
    ...designs.map((design) => {
      const current = design.id === activeId;
      const item = document.createElement('li');
      item.className = 'design-item' + (current ? ' current' : '');

      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'design-open';
      if (current) open.setAttribute('aria-current', 'true');

      const thumb = document.createElement('span');
      thumb.className = 'design-thumb';
      const picture = document.createElement('img');
      picture.alt = '';
      picture.loading = 'lazy';
      picture.addEventListener('error', () => picture.remove()); // an empty frame is fine
      picture.src = `/api/designs/thumb?id=${design.id}&v=${encodeURIComponent(design.updatedAt)}${current ? `-${canvasEdits}` : ''}`;
      thumb.append(picture);

      const text = document.createElement('span');
      text.className = 'design-text';
      const title = document.createElement('span');
      title.className = 'design-title';
      title.textContent = design.title; // textContent: the title comes from a user message
      const date = document.createElement('span');
      date.className = 'design-date';
      date.textContent = current ? 'Open now' : whenChanged(design.updatedAt);
      text.append(title, date);

      open.append(thumb, text);
      open.addEventListener('click', () => void switchDesign(design.id));

      const actions = document.createElement('span');
      actions.className = 'design-actions';
      actions.append(
        designAction('rename', `Rename design "${design.title}"`, 'Rename', () => void renameDesign(design)),
        designAction('duplicate', `Duplicate design "${design.title}"`, 'Duplicate', () => void duplicateDesign(design)),
        ...(canManage && projects.length > 1 ? [moveAction(design)] : []),
        ...(canManage ? [designAction('remove', `Delete design "${design.title}"`, 'Delete design', () => void removeDesign(design))] : []),
      );

      item.append(open, actions);
      return item;
    }),
  );
}

// ---------- Agent picker ----------

const AGENT_PREF_KEY = 'mini-canvas:agent';
let agents: AgentInfo[] = [];
/** The user's manual pick for the design on screen (cleared when switching designs). */
let pickedAgent: string | null = null;
let pickedModel: string | null = null; // '' = the CLI's default model
const modelPrefKey = (agent: string) => `mini-canvas:model:${agent}`;

/**
 * Fill the model options for the selected agent. The value is resolved in the same order
 * as the agent: manual pick, the design's model (if the agent matches and it has chatted),
 * then the model last used for that agent in this browser.
 */
function syncModel(): void {
  const agent = agents.find((a) => a.id === agentSelect.value);
  const models = agent?.models ?? [];
  modelSelect.replaceChildren(new Option('Default model', ''), ...models.map((m) => new Option(m.label, m.id)));
  const active = designs.find((s) => s.id === activeId);
  let preferred: string | null = null;
  try {
    preferred = localStorage.getItem(modelPrefKey(agentSelect.value));
  } catch {
    /* ignore */
  }
  const fromDesign = active?.claudeSessionId && active.agent === agentSelect.value ? (active.model ?? '') : null;
  const known = (id: string | null) => id === '' || models.some((m) => m.id === id);
  modelSelect.value = [pickedModel, fromDesign, preferred].find((id) => id !== null && known(id)) ?? '';
  modelSelect.disabled = agentSelect.disabled;
  showAgentLabel();
}

/** Summary of the picks in the panel header pill, e.g. "Codex CLI · GPT-6 Sol". */
function showAgentLabel(): void {
  const agent = agentSelect.selectedOptions[0]?.textContent ?? 'Choose agent';
  const model = modelSelect.value ? modelSelect.selectedOptions[0]?.textContent : null;
  agentBtnLabel.textContent = model ? `${agent} · ${model}` : agent;
}

const agentLabel = (id: string) => agents.find((a) => a.id === id)?.label ?? id;

/** null until the agent list has been asked for; false if the request failed. */
let agentsLoaded: boolean | null = null;
let agentsRequest: Promise<void> | null = null;

/**
 * Fill the agent options; ones not installed on this computer cannot be picked.
 * Called again when the agent picker opens, so a CLI installed while the page is open shows up.
 */
function loadAgents(): Promise<void> {
  agentsRequest ??= fetchAgents().finally(() => (agentsRequest = null));
  return agentsRequest;
}

async function fetchAgents(): Promise<void> {
  try {
    const res = await fetch('/api/agents', { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    agents = (await res.json()) as AgentInfo[];
    agentsLoaded = true;
  } catch {
    agents = [];
    agentsLoaded = false;
  }
  agentSelect.replaceChildren(
    ...agents.map((agent) => {
      const option = new Option(agent.available ? agent.label : `${agent.label} (${agent.command ? 'not installed' : 'not set up'})`, agent.id);
      option.disabled = !agent.available;
      return option;
    }),
  );
  syncAgent();
}

/**
 * Decide which agent shows as selected: manual pick, then the agent of a design that
 * already has a conversation, then the agent last used in this browser.
 */
function syncAgent(): void {
  const active = designs.find((s) => s.id === activeId);
  const usable = (id: string | null | undefined) => agents.some((a) => a.id === id && a.available);
  let preferred: string | null = null;
  try {
    preferred = localStorage.getItem(AGENT_PREF_KEY);
  } catch {
    /* ignore */
  }
  const order = [pickedAgent, active?.claudeSessionId ? active.agent : null, preferred, active?.agent];
  const choice = order.find(usable) ?? agents.find((a) => a.available)?.id;
  if (choice) agentSelect.value = choice;
  const none = !choice;
  agentSelect.disabled = none || Boolean(turnId);
  sendBtn.disabled = none;
  sendBtn.title = none ? 'No agent can be used: install one (claude, codex, or agy), or set up an LLM API in Settings' : 'Send';
  showNoAgent(none);
  syncModel();
}

/** An agent that can answer right now is selected. */
const agentReady = () => agents.some((a) => a.id === agentSelect.value && a.available);

/** Explain, above the composer, why chat cannot be used (hidden until the list has been asked for). */
function showNoAgent(none: boolean): void {
  noAgent.hidden = !none || agentsLoaded === null;
  if (noAgent.hidden) return;
  if (agentsLoaded === false) {
    noAgentText.textContent = 'Could not load the list of agents from the server. Check that Mini Canvas is still running.';
    return;
  }
  const clis = agents.filter((a) => a.command);
  const commands = clis.length > 0 ? clis : [{ command: 'claude' }, { command: 'codex' }, { command: 'agy' }];
  noAgentText.replaceChildren(
    'Chat needs an agent CLI on this computer, but none was found. Install and sign in to one of ',
    ...commands.flatMap((a, i) => {
      const code = document.createElement('code');
      code.textContent = a.command;
      const sep = i === 0 ? [] : [i === commands.length - 1 ? ' or ' : ', '];
      return [...sep, code];
    }),
    ', or set up an LLM API in Settings. Then click Check again. The canvas works without one.',
  );
}

/**
 * Apply the design list from the server. If the active design changed, the canvas
 * and the chat history on screen are replaced too.
 */
async function applyStore(store: DesignStore): Promise<void> {
  // The active design is in another project (switched from another tab, or by the API): this
  // page is for one project, so go to that one.
  if (store.project && pageProject && store.project.id !== pageProject) {
    location.replace(`/project/${store.project.id}`);
    return;
  }
  projects = store.projects ?? [];
  canManage = store.canManage ?? true;
  const changed = store.activeId !== activeId;
  designs = store.designs;
  activeId = store.activeId;
  if (changed) pickedAgent = pickedModel = null;
  renderDesigns();
  syncAgent();
  if (changed) {
    restoreHistory();
    void resumeTurn(store.activeId);
    await refreshCanvas(); // the working canvas on the server already belongs to the new design
    document.dispatchEvent(new CustomEvent('mini-canvas:design-changed'));
  }
}

/** Call the designs API; shows the server's error message if rejected. */
async function designRequest(init?: RequestInit, query = ''): Promise<boolean> {
  try {
    const res = await fetch(`/api/designs${query}`, { cache: 'no-store', ...init });
    const body = await res.json();
    if (!res.ok) {
      window.alert(body.error ?? 'Design action failed.');
      return false;
    }
    await applyStore(body as DesignStore);
    return true;
  } catch {
    window.alert('Could not reach the server.');
    return false;
  }
}

const postDesign = (body: Record<string, unknown>) =>
  designRequest({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

/**
 * Open another design (`request`), then the chat, ready to write in. That can take a moment on a
 * busy server: a tab the user opened or closed in the meantime stays as they left it.
 */
async function openWithChat(request: () => Promise<boolean>): Promise<void> {
  const before = openTab();
  if (!(await request()) || openTab() !== before) return;
  showTab('chat');
  input.focus();
}

/** Switch designs: its canvas and conversation are loaded too. */
async function switchDesign(id: string): Promise<void> {
  if (turnId) return; // do not switch while the agent is still answering
  await openWithChat(async () => id === activeId || postDesign({ action: 'switch', id }));
}

/**
 * New design = new canvas + new conversation. The design system must be filled in first;
 * if the dialog is canceled, no design is created.
 */
/** Slides or a video, and its size: asked first, because it decides which editor the design opens in. */
function askKind(): Promise<string | null> {
  const dialog = document.querySelector<HTMLDialogElement>('#kind-dialog')!;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' ? (dialog.querySelector<HTMLInputElement>('[name=kind]:checked')?.value ?? null) : null), { once: true });
  });
}

async function newDesign(): Promise<void> {
  if (turnId) return;
  const preset = await askKind();
  if (!preset) return;
  const designSystem = await askDesignSystem({ title: 'New design: design system', submit: 'Create design' });
  if (!designSystem) return;
  await openWithChat(() => postDesign({ action: 'new', designSystem, preset }));
}

async function renameDesign(design: DesignInfo): Promise<void> {
  const title = window.prompt('Design title:', design.title);
  if (title === null) return;
  await postDesign({ action: 'rename', id: design.id, title });
}

/** Copy a design (canvas + design system); the copy opens right away with an empty conversation. */
async function duplicateDesign(design: DesignInfo): Promise<void> {
  if (turnId) return;
  await openWithChat(() => postDesign({ action: 'duplicate', id: design.id }));
}

async function removeDesign(design: DesignInfo): Promise<void> {
  if (turnId) return;
  if (!window.confirm(`Delete design "${design.title}" and its canvas? This cannot be undone.`)) return;
  if (await designRequest({ method: 'DELETE' }, `?id=${encodeURIComponent(design.id)}`)) forgetHistory(design.id);
}

// ---------- Message display ----------

type MessageKind = 'user' | 'assistant' | 'toolcall' | 'toolfail' | 'note' | 'error';

/** The readable reason from a failed tool result (a string or a list of { text } blocks), on one line. */
function failureText(value: unknown): string {
  const text =
    typeof value === 'string'
      ? value
      : Array.isArray(value)
        ? value.map((block) => (typeof block === 'string' ? block : (block?.text ?? ''))).join(' ')
        : '';
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > 400 ? oneLine.slice(0, 399) + '…' : oneLine;
}

// Note: the tool chip class is deliberately "toolcall", not "tool" — ".tool" is used by toolbar buttons.
function addMessage(kind: MessageKind, text: string): HTMLElement {
  const node = document.createElement('div');
  node.className = `msg ${kind}`;
  node.textContent = text; // always textContent: agent output is not rendered as HTML
  messages.append(node);
  messages.scrollTop = messages.scrollHeight;
  return node;
}

// ---------- Per-design chat display history ----------
//
// What the agent "remembers" of the conversation is managed by the claude CLI. Stored here is
// only what shows in the panel, so the chat is not empty when returning to a design.
// It lives in the browser (localStorage), so it does not carry over to another browser.

const HISTORY_LIMIT = 200;

// ---------- Attachments ----------

/** An attachment on a message: an image (already uploaded to the server) or a text file (its content goes in the message). */
type Attachment =
  | { kind: 'image'; name: string; src: string; width: number; height: number }
  | { kind: 'text'; name: string; text: string };

const MAX_ATTACHMENTS = 6;
const MAX_TEXT_FILE_BYTES = 200 * 1024;
/** Text file content is truncated so the message does not balloon. */
const MAX_TEXT_CHARS = 12_000;
const TEXT_FILE_RE = /\.(md|markdown|txt|csv|json)$/i;

const attachBtn = document.querySelector<HTMLButtonElement>('#attach')!;
const attachInput = document.querySelector<HTMLInputElement>('#attach-input')!;
const attachList = document.querySelector<HTMLElement>('#attachments')!;
const chatPane = document.querySelector<HTMLElement>('.pane.chat')!;

let pending: Attachment[] = [];
let uploading = 0;

function renderAttachments(): void {
  attachList.hidden = pending.length === 0 && uploading === 0;
  attachList.replaceChildren(
    ...pending.map((item) => {
      const chip = document.createElement('div');
      chip.className = 'attachment';
      if (item.kind === 'image') {
        const img = document.createElement('img');
        img.src = item.src;
        img.alt = item.name;
        chip.append(img);
      } else {
        const label = document.createElement('span');
        label.textContent = item.name;
        chip.append(label);
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.title = 'Remove attachment';
      remove.setAttribute('aria-label', `Remove attachment ${item.name}`);
      remove.addEventListener('click', () => {
        pending = pending.filter((other) => other !== item);
        renderAttachments();
      });
      chip.append(remove);
      return chip;
    }),
  );
  if (uploading > 0) {
    const busy = document.createElement('div');
    busy.className = 'attachment busy';
    const label = document.createElement('span');
    label.textContent = 'Uploading…';
    label.style.paddingRight = '8px';
    busy.append(label);
    attachList.append(busy);
  }
}

function imageSize(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('The image could not be read.'));
    img.src = src;
  });
}

async function readAttachment(file: File): Promise<Attachment> {
  const name = file.name || 'pasted image';
  if (file.type.startsWith('image/')) {
    // Images are saved through the same upload path as the Uploads menu (the server checks the type),
    // into its References folder: what is attached to a message is something to work from.
    const res = await fetch('/api/upload?folder=reference', {
      method: 'POST',
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
    });
    const body = (await res.json().catch(() => ({}))) as { src?: string; error?: string };
    if (!res.ok || !body.src) throw new Error(body.error ?? `Failed to upload ${name}.`);
    return { kind: 'image', name, src: body.src, ...(await imageSize(body.src)) };
  }
  if (file.type.startsWith('text/') || file.type === 'application/json' || TEXT_FILE_RE.test(name)) {
    if (file.size > MAX_TEXT_FILE_BYTES) throw new Error(`${name} is too large (maximum 200 KB for text files).`);
    return { kind: 'text', name, text: (await file.text()).slice(0, MAX_TEXT_CHARS) };
  }
  throw new Error(`${name}: unsupported file type. Use an image (PNG, JPEG, GIF, WebP) or a text file (.md, .txt, .csv, .json).`);
}

/** Add files (from the button, paste, or drag) as attachments for the next message. */
async function attachFiles(files: File[]): Promise<void> {
  const errors: string[] = [];
  for (const file of files) {
    if (pending.length + uploading >= MAX_ATTACHMENTS) {
      errors.push(`Maximum ${MAX_ATTACHMENTS} attachments per message.`);
      break;
    }
    uploading += 1;
    renderAttachments();
    try {
      pending.push(await readAttachment(file));
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    } finally {
      uploading -= 1;
      renderAttachments();
    }
  }
  if (errors.length > 0) window.alert(errors.join('\n'));
}

/** Show attachments inside the user's message bubble. */
function showFiles(bubble: HTMLElement, images: string[], files: string[]): void {
  if (images.length + files.length === 0) return;
  const box = document.createElement('div');
  box.className = 'msg-files';
  for (const src of images) {
    // Shown small; a click opens the full size in a popup.
    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'msg-thumb';
    thumb.title = 'View image';
    thumb.dataset.src = src;
    const img = document.createElement('img');
    img.src = src;
    img.alt = 'Attachment';
    img.loading = 'lazy';
    thumb.append(img);
    box.append(thumb);
  }
  for (const name of files) {
    const chip = document.createElement('span');
    chip.textContent = name;
    box.append(chip);
  }
  bubble.append(box);
  bubble.dataset.images = JSON.stringify(images);
  bubble.dataset.files = JSON.stringify(files);
}
const historyKey = (id: string) => `${HISTORY_PREFIX}${id}`;

function saveHistory(): void {
  if (!activeId) return;
  const items = [...messages.querySelectorAll<HTMLElement>('.msg')].slice(-HISTORY_LIMIT).map((node) => ({
    kind: node.className.replace(/^msg /, '').replace(' pending', ''),
    // Message text only; attachments are stored separately so they can be shown again.
    text: [...node.childNodes].filter((child) => child.nodeType === Node.TEXT_NODE).map((child) => child.textContent).join(''),
    images: JSON.parse(node.dataset.images ?? '[]') as string[],
    files: JSON.parse(node.dataset.files ?? '[]') as string[],
  }));
  try {
    localStorage.setItem(historyKey(activeId), JSON.stringify(items));
  } catch {
    /* storage full / unavailable -> history is not saved */
  }
}

function restoreHistory(): void {
  messages.replaceChildren();
  if (!activeId) return;
  try {
    const items = JSON.parse(localStorage.getItem(historyKey(activeId)) ?? '[]') as {
      kind: string;
      text: string;
      images?: string[];
      files?: string[];
    }[];
    for (const item of items) {
      const node = document.createElement('div');
      node.className = `msg ${item.kind}`; // may contain "toolcall failed"
      node.textContent = item.text;
      // An attachment src is used only if it looks like a local upload (stored data may be corrupt).
      const images = (item.images ?? []).filter((src) => /^\/api\/uploads\/[a-z0-9]+\.[a-z]+$/.test(String(src)));
      showFiles(node, images, (item.files ?? []).map(String));
      messages.append(node);
    }
  } catch {
    /* corrupt data -> start from empty */
  }
  messages.scrollTop = messages.scrollHeight;
}

function forgetHistory(id: string): void {
  try {
    localStorage.removeItem(historyKey(id));
  } catch {
    /* ignore */
  }
}

function setBusy(busy: boolean): void {
  sendBtn.hidden = busy;
  stopBtn.hidden = !busy;
  // Cannot switch/create designs while the agent is answering (the server rejects it too).
  // When not busy, the pickers stay locked if no agent can be chosen.
  agentSelect.disabled = modelSelect.disabled = busy || !agentReady();
  designList.inert = busy;
  newDesignBtn.disabled = busy;
}

// ---------- Interpreter for stream-json events from Claude Code ----------

/** Holds the display state for one answer turn. */
function createTurnRenderer() {
  let bubble: HTMLElement | null = null; // the assistant text bubble being filled
  let sawPartial = false; // true if the CLI sends per-token deltas
  /**
   * Tool steps (get_canvas, add_element, ...) do not add a bubble per step:
   * just one status line at the bottom of the chat whose content changes, then disappears
   * when the agent starts writing its answer or the turn ends.
   */
  let status: HTMLElement | null = null;
  const toolNames = new Map<string, string>(); // tool id -> display name
  let failures = 0;

  // The chip shows a spinner (CSS) while a tool runs; `failed` swaps it for the error style.
  const setStatus = (text: string, failed = false) => {
    if (!status) {
      status = addMessage('toolcall', '');
      status.classList.add('pending');
    }
    status.classList.toggle('failed', failed);
    status.textContent = text;
    messages.scrollTop = messages.scrollHeight;
  };
  const clearStatus = () => {
    status?.remove();
    status = null;
  };
  // A failed or rejected step stays in the chat with its reason, so the user can see what went wrong.
  const failTool = (id: string, reason: unknown) => {
    const name = toolNames.get(id);
    if (!name) return;
    toolNames.delete(id); // a tool is counted as failed only once
    failures += 1;
    clearStatus();
    const why = failureText(reason);
    addMessage('toolfail', why ? `${name} was rejected: ${why}` : `${name} was rejected.`);
  };

  const appendText = (text: string) => {
    if (!text) return;
    if (!bubble) {
      clearStatus();
      bubble = addMessage('assistant', '');
    }
    bubble.classList.add('pending');
    bubble.append(text);
    messages.scrollTop = messages.scrollHeight;
  };
  const endBubble = () => {
    bubble?.classList.remove('pending');
    bubble = null;
  };
  const addTool = (id: string, name: string) => {
    endBubble();
    // ToolSearch is just an internal CLI step for loading tools; no need to show it.
    if (name === 'ToolSearch') return;
    const label = name.replace(TOOL_PREFIX, '');
    toolNames.set(id, label);
    setStatus(label);
  };

  return {
    handle(ev: any): void {
      // Ignore events that belong to a sub-agent.
      if (ev.parent_tool_use_id) return;

      if (ev.type === 'stream_event') {
        sawPartial = true;
        const e = ev.event;
        if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') {
          appendText(e.delta.text);
        } else if (e?.type === 'content_block_start' && e.content_block?.type === 'tool_use') {
          addTool(e.content_block.id, e.content_block.name);
        } else if (e?.type === 'content_block_stop') {
          endBubble();
        }
        return;
      }

      // Whole assistant message: used only if there are no deltas (fallback).
      if (ev.type === 'assistant' && !sawPartial) {
        for (const block of ev.message?.content ?? []) {
          if (block.type === 'text') {
            appendText(block.text);
            endBubble();
          } else if (block.type === 'tool_use') {
            addTool(block.id, block.name);
          }
        }
        return;
      }

      // Tool result: mark the failed chip, then refresh the canvas without waiting for polling.
      if (ev.type === 'user') {
        const content = ev.message?.content;
        if (!Array.isArray(content)) return;
        for (const block of content) {
          if (block.type !== 'tool_result') continue;
          if (block.is_error) failTool(block.tool_use_id, block.content);
          void refreshCanvas();
        }
        return;
      }

      if (ev.type === 'result' && ev.is_error) {
        addMessage('error', typeof ev.result === 'string' ? ev.result : 'The agent stopped with an error.');
      }
    },
    /** Uniform events from the server for agents other than Claude Code (see lib/agents.ts). */
    handleAgent(ev: any): void {
      if (ev.kind === 'text') {
        appendText(ev.text);
        if (ev.final) endBubble();
      } else if (ev.kind === 'tool') {
        if (ev.state === 'start' || !toolNames.has(ev.id)) addTool(ev.id, ev.name);
        if (ev.state === 'error') failTool(ev.id, ev.message);
        if (ev.state !== 'start') void refreshCanvas();
      } else if (ev.kind === 'error') {
        addMessage('error', String(ev.message));
      }
    },
    end(): void {
      endBubble();
      clearStatus();
      if (failures > 0) addMessage('note', `${failures} ${failures === 1 ? 'step' : 'steps'} rejected.`);
    },
  };
}

// ---------- Send a message + read SSE ----------

const SILENCE_MS = 40_000;

/** Split the SSE stream into (event, data) pairs. */
async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    // The server sends a ping every 15 seconds: longer silence means the connection is dead.
    let silent: number | undefined;
    const silence = new Promise<never>((_, reject) => {
      silent = window.setTimeout(() => reject(new Error('No answer from the server.')), SILENCE_MS);
    });
    const { value, done } = await Promise.race([reader.read(), silence])
      .catch((err: unknown) => {
        void reader.cancel().catch(() => undefined);
        throw err;
      })
      .finally(() => clearTimeout(silent));
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let sep: number;
    while ((sep = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (data.length > 0) yield { event, data: data.join('\n') }; // no data = a ping
    }
  }
}

async function sendMessage(text: string, files: Attachment[]): Promise<void> {
  const agent = agentSelect.value;
  const model = modelSelect.value || null; // null = the CLI's default model
  const active = designs.find((s) => s.id === activeId);
  const images = files.filter((f) => f.kind === 'image');
  const texts = files.filter((f) => f.kind === 'text');
  showFiles(addMessage('user', text), images.map((f) => f.src), texts.map((f) => f.name));
  // Text file content goes inside the message; images are sent as attachments the agent reads from their files.
  const message =
    text + texts.map((f) => `\n\n--- Attachment: ${f.name} ---\n${f.text}\n--- end of attachment ---`).join('');
  const attachments = images.map(({ src, width, height }) => ({ src, width, height }));
  // A conversation cannot be carried between agents: say that the new agent starts from scratch.
  if (active?.claudeSessionId && active.agent !== agent) {
    addMessage('note', `Switched to ${agentLabel(agent)}: the conversation starts fresh, the canvas stays.`);
  }
  // Kept before the answer comes: the page may be closed or reloaded while the agent works.
  const id = newTurnId();
  saveHistory();
  if (activeId) rememberTurn(activeId, id, false);
  await runTurn(id, () =>
    fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, agent, model, attachments, turn: id }), // the server uses the active design
    }),
  );
  input.focus();
}

/** A UUID; crypto.randomUUID exists only on secure pages (HTTPS or localhost). */
function newTurnId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

// The last turn this browser showed in each design, and whether it was shown to its end.
const turnKey = (designId: string) => `mini-canvas:turn:${designId}`;

function rememberTurn(designId: string, id: string, done: boolean): void {
  try {
    localStorage.setItem(turnKey(designId), JSON.stringify({ id, done }));
  } catch {
    /* not remembered: a reload shows the turn again */
  }
}

function lastTurn(designId: string): { id: string; done: boolean } | null {
  try {
    return JSON.parse(localStorage.getItem(turnKey(designId)) ?? 'null');
  } catch {
    return null;
  }
}

/** Longest wait between two attempts to reach the server again. */
const MAX_RETRY_MS = 8000;

/**
 * Show a turn to its end. `send` is the request that starts it (left out to follow one that is
 * already there). The agent works on the server whatever happens to the connection, so when it
 * drops (a phone that switched apps, a lost network) this reconnects and reads on.
 */
async function runTurn(id: string, send?: () => Promise<Response>): Promise<void> {
  const designId = activeId;
  turnId = id;
  stopped = false;
  setBusy(true);
  const turn = createTurnRenderer();
  let seen = 0; // events read so far
  let failures = 0;
  let offline: HTMLElement | null = null;

  try {
    for (;;) {
      try {
        const first = send;
        send = undefined;
        const res = await (first?.() ?? fetch(`/api/chat?turn=${id}&from=${seen}`, { cache: 'no-store' }));
        if (!res.ok && res.status < 500) {
          const detail = ((await res.json().catch(() => ({}))) as { error?: string }).error;
          addMessage('error', first ? (detail ?? `Server responded with ${res.status}.`) : 'The connection was lost and this answer could not be picked up again. Check the canvas, then resend your message if needed.');
          return;
        }
        if (!res.ok || !res.body) throw new Error(`Server responded with ${res.status}.`);
        offline?.remove();
        offline = null;
        failures = 0;
        for await (const { event, data } of readSse(res.body)) {
          seen += 1;
          if (event === 'done') return;
          if (event === 'claude') turn.handle(JSON.parse(data));
          else if (event === 'agent') turn.handleAgent(JSON.parse(data));
          else if (event === 'error') addMessage('error', JSON.parse(data).message);
        }
      } catch {
        /* the connection dropped -> try again below */
      }
      if (stopped) return;
      failures += 1;
      if (failures > 1) offline ??= addMessage('note', 'Connection lost. Reconnecting…');
      await new Promise((resolve) => setTimeout(resolve, Math.min(MAX_RETRY_MS, 500 * 2 ** (failures - 1))));
      if (stopped) return;
    }
  } finally {
    offline?.remove();
    turn.end();
    if (stopped) addMessage('note', 'Stopped.');
    turnId = null;
    setBusy(false);
    saveHistory();
    if (designId) rememberTurn(designId, id, true);
    void refreshCanvas();
    // The title (from the first message) and the "most recent" order may change.
    await designRequest();
  }
}

/** Ask the server to stop the agent; the turn then ends by itself. */
async function stopTurn(): Promise<void> {
  if (!turnId) return;
  stopped = true;
  try {
    await fetch(`/api/chat?turn=${turnId}`, { method: 'DELETE' });
  } catch {
    stopped = false;
    window.alert('Could not reach the server, so the agent is still working. Try again when you are connected.');
  }
}

/** After opening a design: show the turn that is running in it, or that ended while this page was away. */
async function resumeTurn(designId: string): Promise<void> {
  const last = lastTurn(designId);
  const res = await fetch('/api/chat', { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) return;
  const { turn } = (await res.json()) as { turn: { id: string; designId: string; message: string } | null };
  if (turnId || activeId !== designId) return;
  if (turn?.designId === designId && !(last?.id === turn.id && last.done)) {
    // Sent from this browser: the message is already in the history.
    if (last?.id !== turn.id) addMessage('user', turn.message.split('\n\n--- Attachment: ')[0]!);
    await runTurn(turn.id);
  } else if (last && !last.done) {
    addMessage('note', 'The last answer was interrupted and is no longer available.');
    saveHistory();
    rememberTurn(designId, last.id, true);
  }
}

export function initChat(): void {
  // Opening the Designs menu after editing the canvas shows the open design as it is now.
  let drawnEdits = 0;
  let firstState = true;
  onCanvasChange(() => {
    if (firstState) firstState = false;
    else canvasEdits += 1;
  });
  document.querySelector('.rail-btn[data-tab="designs"]')?.addEventListener('click', () => {
    if (drawnEdits === canvasEdits) return;
    drawnEdits = canvasEdits;
    renderDesigns();
  });

  void loadAgents();
  noAgentRetry.addEventListener('click', () => void loadAgents());
  agentPop.addEventListener('toggle', (e) => {
    if ((e as ToggleEvent).newState === 'open' && !turnId) void loadAgents();
  });
  agentSelect.addEventListener('change', () => {
    pickedAgent = agentSelect.value;
    pickedModel = null; // the model list differs per agent
    try {
      localStorage.setItem(AGENT_PREF_KEY, pickedAgent);
    } catch {
      /* ignore */
    }
    syncModel();
  });
  modelSelect.addEventListener('change', () => {
    pickedModel = modelSelect.value;
    showAgentLabel();
    try {
      localStorage.setItem(modelPrefKey(agentSelect.value), pickedModel);
    } catch {
      /* ignore */
    }
  });
  // The active design can be changed from outside (API v1); follow the change without disturbing the user.
  setInterval(() => {
    if (turnId || document.hidden) return;
    fetch('/api/designs', { cache: 'no-store' })
      .then((res) => {
        // No design is left to work on: this user was taken out of the project, or it was deleted.
        if (res.status === 404) location.assign('/');
        return res.ok ? res.json() : null;
      })
      .then((store) => store && applyStore(store as DesignStore))
      .catch(() => undefined);
  }, 3000);
  void designRequest(); // loads the design list, the chat history, and the active design's canvas

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (turnId || uploading > 0 || (!text && pending.length === 0)) return;
    // Enter submits even while the Send button is disabled: keep the text and show why instead.
    if (!agentReady()) {
      showNoAgent(true); // stays hidden while the first list is still loading; loadAgents shows it
      void loadAgents();
      return;
    }
    const files = pending;
    pending = [];
    renderAttachments();
    input.value = '';
    void sendMessage(text || 'Use this attachment.', files);
  });

  // Enter = send, Shift+Enter = new line.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  // Click a small image in the chat -> full-size popup; clicking the popup (or Esc) closes it.
  const lightbox = document.querySelector<HTMLDialogElement>('#lightbox')!;
  const lightboxImg = document.querySelector<HTMLImageElement>('#lightbox-img')!;
  messages.addEventListener('click', (e) => {
    const thumb = (e.target as HTMLElement).closest<HTMLElement>('.msg-thumb');
    if (!thumb?.dataset.src) return;
    lightboxImg.src = thumb.dataset.src;
    lightbox.showModal();
  });
  lightbox.addEventListener('click', () => lightbox.close());

  // Attachments: the clip button, pasting an image from the clipboard, or dragging files onto the chat panel.
  attachBtn.addEventListener('click', () => attachInput.click());
  attachInput.addEventListener('change', () => {
    const files = [...(attachInput.files ?? [])];
    attachInput.value = ''; // so the same file can be picked again
    void attachFiles(files);
  });
  input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length === 0) return; // a plain text paste
    e.preventDefault();
    void attachFiles(files);
  });
  chatPane.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    chatPane.classList.add('dropping');
  });
  chatPane.addEventListener('dragleave', (e) => {
    if (!chatPane.contains(e.relatedTarget as Node | null)) chatPane.classList.remove('dropping');
  });
  chatPane.addEventListener('drop', (e) => {
    chatPane.classList.remove('dropping');
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    e.preventDefault();
    void attachFiles(files);
  });

  stopBtn.addEventListener('click', () => void stopTurn());
  newDesignBtn.addEventListener('click', () => void newDesign());
  // The address may say which design to open (done by the server) or ask for a new one; either
  // way it is tidied, so reloading the page does not repeat it.
  const params = new URLSearchParams(location.search);
  const wantsNew = params.has('new');
  if (wantsNew || params.has('design')) history.replaceState(null, '', location.pathname);
  if (wantsNew) void newDesign();
  topbarDesign.addEventListener('click', () => {
    const active = designs.find((s) => s.id === activeId);
    if (active) void renameDesign(active);
  });
}
