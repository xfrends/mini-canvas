/**
 * Design = one canvas + one conversation with the agent. Designs are grouped in projects: the
 * user picks a project first (the start page), then works on its designs in the editor.
 *
 * - data/designs.json         : { activeId, designs: [...], projects: [...] }
 * - data/canvas.json          : the WORKING canvas of the active design (this is what the API
 *                               and MCP server read/write, so neither needs to know about designs)
 * - data/canvases/<id>.json   : a copy of each design's canvas, saved when switching designs
 *
 * Switching designs = save canvas.json to the old design's file, then load the
 * target design's file into canvas.json. The conversation content is still managed by
 * the `claude` CLI; only its id is stored here for --resume.
 */
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { z } from 'zod';
import { AGENT_IDS, MODEL_RE, type AgentId } from './agents.ts';
import { readAgentDefault } from './agent-settings.ts';
import { canvasSchema, emptyCanvas, loadCanvas, readCanvas, type CanvasState, type PresetId } from './canvas.ts';
import type { DesignSystem } from './design-system.ts';
import { dataPath, readJson, writeJsonAtomic } from './store.ts';

/** Claude Code session ids are UUIDs; also used to prevent CLI argument injection. */
export const CLAUDE_SESSION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Design ids we generate; they are also file names, so they are tightly restricted. */
export const DESIGN_ID_RE = /^s[a-z0-9]{6,24}$/;

/** Share link token: 16 random bytes in base64url. */
export const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

/** Project ids we generate. */
export const PROJECT_ID_RE = /^p[a-z0-9]{6,24}$/;
export const MAX_PROJECTS = 200;
/** The project that designs made before projects existed are put in. */
const FIRST_PROJECT = 'My designs';

export const UNTITLED = 'New design';
/** Default titles saved by earlier versions; treated as UNTITLED when the store is loaded. */
const LEGACY_UNTITLED = new Set(['Desain baru', 'Session baru']);

const designSchema = z.object({
  id: z.string().regex(DESIGN_ID_RE),
  /** The project this design is in ('' in files from before projects; fixed when loaded). */
  projectId: z.string().default(''),
  title: z.string(),
  /** The agent CLI this design uses. */
  agent: z.enum(AGENT_IDS).default('claude'),
  /** The model used in that CLI; null = the CLI's default model. */
  model: z.string().regex(MODEL_RE).nullable().default(null),
  /**
   * Conversation id in that agent CLI (to resume); null until the first message
   * is sent. The field name dates from when there was only Claude Code.
   */
  claudeSessionId: z.string().regex(CLAUDE_SESSION_RE).nullable(),
  /** Share link token (/s/<token>, view-only, no sign-in); null = not shared. */
  shareToken: z.string().regex(SHARE_TOKEN_RE).nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const projectSchema = z.object({
  id: z.string().regex(PROJECT_ID_RE),
  name: z.string(),
  createdAt: z.string(),
});
const storeSchema = z.object({
  activeId: z.string(),
  designs: z.array(designSchema).min(1),
  projects: z.array(projectSchema).default([]),
});
/** Legacy format: an array of chat designs (id = Claude id) without their own canvases. */
const legacySchema = z.array(
  z.object({ id: z.string().regex(CLAUDE_SESSION_RE), title: z.string(), createdAt: z.string(), updatedAt: z.string() }),
);

export type Design = z.infer<typeof designSchema>;
export type Project = z.infer<typeof projectSchema>;
export type DesignStore = z.infer<typeof storeSchema>;

const storeFile = () => dataPath('designs.json');
const canvasFileOf = (id: string) => dataPath(`canvases/${id}.json`);

const newId = () => 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const newProjectId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const now = () => new Date().toISOString();
const cleanName = (name: string) => name.replace(/\s+/g, ' ').trim().slice(0, 60);

function blankDesign(projectId: string): Design {
  return {
    id: newId(),
    projectId,
    title: UNTITLED,
    // What the user chose in Settings; the design keeps its own choice from here on.
    ...readAgentDefault(),
    claudeSessionId: null,
    shareToken: null,
    createdAt: now(),
    updatedAt: now(),
  };
}

/** All design operations are queued so read-modify-write cycles don't overwrite each other. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * Read the design list. If there is none yet (or it is still in the legacy format), one is
 * created: the canvas currently in canvas.json becomes the active design's.
 */
async function load(): Promise<DesignStore> {
  const raw = (await readJson(storeFile())) ?? (await readLegacyStore());
  const parsed = storeSchema.safeParse(raw);
  if (parsed.success) {
    const store = parsed.data;
    for (const design of store.designs) if (LEGACY_UNTITLED.has(design.title)) design.title = UNTITLED;
    if (!store.designs.some((s) => s.id === store.activeId)) store.activeId = store.designs[0]!.id;
    // Files from before projects, or a design whose project is gone: everything gets a project.
    let fixed = false;
    if (store.projects.length === 0) {
      store.projects.push({ id: newProjectId(), name: FIRST_PROJECT, createdAt: now() });
      fixed = true;
    }
    for (const design of store.designs) {
      if (store.projects.some((p) => p.id === design.projectId)) continue;
      design.projectId = store.projects[0]!.id;
      fixed = true;
    }
    if (fixed) await writeJsonAtomic(storeFile(), store);
    return store;
  }

  const legacy = legacySchema.safeParse(raw);
  const project: Project = { id: newProjectId(), name: FIRST_PROJECT, createdAt: now() };
  let designs: Design[];
  if (legacy.success && legacy.data.length > 0) {
    // Legacy designs have no canvas of their own: the newest inherits the current canvas,
    // the rest start from an empty canvas (their conversations can still be resumed).
    designs = [...legacy.data]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((old, i) => ({
        id: newId() + i,
        projectId: project.id,
        title: LEGACY_UNTITLED.has(old.title) ? UNTITLED : old.title,
        agent: 'claude' as const,
        model: null,
        claudeSessionId: old.id,
        shareToken: null,
        createdAt: old.createdAt,
        updatedAt: old.updatedAt,
      }));
  } else {
    designs = [blankDesign(project.id)];
  }
  const store: DesignStore = { activeId: designs[0]!.id, designs, projects: [project] };
  await writeJsonAtomic(storeFile(), store);
  return store;
}

const save = (store: DesignStore) => writeJsonAtomic(storeFile(), store);

/**
 * Before being called "designs", this list was called "sessions" and stored in data/sessions.json
 * as { activeId, sessions }. If designs.json doesn't exist yet, that old file's contents are used
 * (and written to designs.json; the old file is left as a backup).
 */
async function readLegacyStore(): Promise<unknown> {
  const old = await readJson(dataPath('sessions.json'));
  if (!old || typeof old !== 'object' || Array.isArray(old) || !('sessions' in old)) return old;
  const { sessions, ...rest } = old as { sessions: unknown };
  const designs = Array.isArray(sessions)
    ? sessions.map((item) => (item && LEGACY_UNTITLED.has(item.title) ? { ...item, title: UNTITLED } : item))
    : sessions;
  const store = { ...rest, designs };
  if (storeSchema.safeParse(store).success) await writeJsonAtomic(storeFile(), store);
  return store;
}

/** Save the working canvas to the file of design `id`. */
async function stashCanvas(id: string): Promise<void> {
  await writeJsonAtomic(canvasFileOf(id), await readCanvas());
}

/** Load the canvas of design `id` as the working canvas (empty if it has none yet). */
async function restoreCanvas(id: string): Promise<void> {
  const parsed = canvasSchema.safeParse(await readJson(canvasFileOf(id)));
  await loadCanvas(parsed.success ? parsed.data : emptyCanvas());
}

function sorted(store: DesignStore): DesignStore {
  return { ...store, designs: [...store.designs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
}

/** Title = a snippet of the first message. */
export function titleFromMessage(message: string): string {
  const oneLine = message.replace(/\s+/g, ' ').trim();
  return oneLine.length > 60 ? oneLine.slice(0, 57) + '…' : oneLine || UNTITLED;
}

// ---------- Operations ----------

/** Design list (newest first) + the active design's id. */
export function getDesigns(): Promise<DesignStore> {
  return serial(async () => sorted(await load()));
}

const activeOf = (store: DesignStore) => store.designs.find((s) => s.id === store.activeId)!;

/**
 * What the editor lists: the designs of the project being worked on (the active design's),
 * newest first, and that project.
 */
export function getProjectDesigns(): Promise<DesignStore & { project: Project }> {
  return serial(async () => inProject(await load()));
}

function inProject(store: DesignStore): DesignStore & { project: Project } {
  const projectId = activeOf(store).projectId;
  const all = sorted(store);
  return {
    ...all,
    designs: all.designs.filter((s) => s.projectId === projectId),
    project: store.projects.find((p) => p.id === projectId)!,
  };
}

export function getActiveDesign(): Promise<Design> {
  return serial(async () => {
    const store = await load();
    return store.designs.find((s) => s.id === store.activeId)!;
  });
}

/**
 * New design = a new canvas that starts from a design system (required);
 * it becomes the active design right away.
 */
export function createDesign(
  designSystem: DesignSystem,
  options: { title?: string; preset?: PresetId } = {},
): Promise<DesignStore> {
  return serial(async () => {
    const store = await load();
    await stashCanvas(store.activeId);
    const created = blankDesign(activeOf(store).projectId);
    const title = options.title?.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (title) created.title = title;
    store.designs.push(created);
    store.activeId = created.id;
    await loadCanvas(emptyCanvas(options.preset, designSystem));
    await save(store);
    return sorted(store);
  });
}

/** "Title (copy)", kept within the title length limit. */
function copyTitle(title: string): string {
  const suffix = ' (copy)';
  return title.slice(0, 80 - suffix.length).trimEnd() + suffix;
}

/**
 * Duplicate design `id`: a new design with the same canvas (slides + design system), agent and
 * model. The conversation and the share link are not copied, so the copy starts a new
 * conversation and is not shared. The copy becomes the active design right away.
 */
export function duplicateDesign(id: string): Promise<DesignStore | null> {
  return serial(async () => {
    const store = await load();
    const source = store.designs.find((s) => s.id === id);
    if (!source) return null;
    // Save the working canvas first, so the source's file is up to date when it is the active one.
    await stashCanvas(store.activeId);
    const parsed = canvasSchema.safeParse(await readJson(canvasFileOf(id)));
    const canvas = parsed.success ? parsed.data : emptyCanvas();

    const copy: Design = { ...blankDesign(source.projectId), title: copyTitle(source.title), agent: source.agent, model: source.model };
    store.designs.push(copy);
    store.activeId = copy.id;
    await loadCanvas(canvas);
    await save(store);
    return sorted(store);
  });
}

/**
 * The canvas of design `id`: the working canvas if that design is active, otherwise its
 * saved copy. null if the design doesn't exist.
 */
export function readDesignCanvas(id: string): Promise<CanvasState | null> {
  return serial(async () => {
    const store = await load();
    if (!store.designs.some((s) => s.id === id)) return null;
    if (id === store.activeId) return readCanvas();
    const parsed = canvasSchema.safeParse(await readJson(canvasFileOf(id)));
    return parsed.success ? parsed.data : emptyCanvas();
  });
}

/** Switch to another design: the current canvas is saved, the target design's canvas is loaded. */
export function switchDesign(id: string): Promise<DesignStore | null> {
  return serial(async () => {
    const store = await load();
    if (!store.designs.some((s) => s.id === id)) return null;
    if (id !== store.activeId) {
      await stashCanvas(store.activeId);
      await restoreCanvas(id);
      store.activeId = id;
      await save(store);
    }
    return sorted(store);
  });
}

export function renameDesign(id: string, title: string): Promise<DesignStore | null> {
  return serial(async () => {
    const store = await load();
    const design = store.designs.find((s) => s.id === id);
    if (!design) return null;
    design.title = title.replace(/\s+/g, ' ').trim().slice(0, 80) || UNTITLED;
    await save(store);
    return sorted(store);
  });
}

/**
 * Delete a design along with its canvas. If the deleted one is the active design, the next
 * newest design of its project becomes active (or a new empty design is created there).
 */
export function deleteDesign(id: string): Promise<DesignStore | null> {
  return serial(async () => {
    const store = await load();
    const removed = store.designs.find((s) => s.id === id);
    if (!removed) return null;
    store.designs = store.designs.filter((s) => s.id !== id);
    await rm(canvasFileOf(id), { force: true });
    await rm(dataPath(`voice-scripts/${id}.txt`), { force: true }); // its voice-over script (voice-script.ts)

    if (store.activeId === id) {
      // Stay in the same project: its next newest design, or a new empty one.
      let next = sorted(store).designs.find((s) => s.projectId === removed.projectId);
      if (!next) {
        next = blankDesign(removed.projectId);
        store.designs.push(next);
      }
      store.activeId = next.id;
      await restoreCanvas(next.id);
    }
    await save(store);
    return sorted(store);
  });
}

// ---------- Projects ----------

export interface ProjectSummary extends Project {
  /** Number of designs in it. */
  designs: number;
  /** When one of its designs last changed (its own creation if it has none). */
  updatedAt: string;
  /** Its newest designs (at most four), for the pictures on its card. */
  preview: { id: string; updatedAt: string }[];
}

function summaries(store: DesignStore): { activeProjectId: string; projects: ProjectSummary[] } {
  const all = sorted(store).designs;
  const projects = store.projects
    .map((project): ProjectSummary => {
      const own = all.filter((s) => s.projectId === project.id);
      return {
        ...project,
        designs: own.length,
        updatedAt: own[0]?.updatedAt ?? project.createdAt,
        preview: own.slice(0, 4).map((s) => ({ id: s.id, updatedAt: s.updatedAt })),
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { activeProjectId: activeOf(store).projectId, projects };
}

/** Every project (most recently worked on first) and the one being worked on. */
export function getProjects(): Promise<{ activeProjectId: string; projects: ProjectSummary[] }> {
  return serial(async () => summaries(await load()));
}

/** A problem with a project whose message is safe to show to the user. */
export class ProjectError extends Error {}

export function createProject(name: string): Promise<{ id: string; activeProjectId: string; projects: ProjectSummary[] }> {
  return serial(async () => {
    const store = await load();
    if (store.projects.length >= MAX_PROJECTS) throw new ProjectError(`There are already ${MAX_PROJECTS} projects.`);
    const project: Project = { id: newProjectId(), name: cleanName(name) || 'New project', createdAt: now() };
    store.projects.push(project);
    await save(store);
    return { id: project.id, ...summaries(store) };
  });
}

export function renameProject(id: string, name: string): Promise<{ activeProjectId: string; projects: ProjectSummary[] } | null> {
  return serial(async () => {
    const store = await load();
    const project = store.projects.find((p) => p.id === id);
    if (!project) return null;
    project.name = cleanName(name) || project.name;
    await save(store);
    return summaries(store);
  });
}

/**
 * Delete a project with all its designs and their canvases. The last project cannot be
 * deleted. If the active design was in it, the newest design left becomes active.
 */
export function deleteProject(id: string): Promise<{ activeProjectId: string; projects: ProjectSummary[] } | null> {
  return serial(async () => {
    const store = await load();
    if (!store.projects.some((p) => p.id === id)) return null;
    if (store.projects.length === 1) throw new ProjectError('This is the only project. Make another one before deleting it.');
    const wasActive = activeOf(store).projectId === id;
    for (const design of store.designs.filter((s) => s.projectId === id)) await rm(canvasFileOf(design.id), { force: true });
    store.designs = store.designs.filter((s) => s.projectId !== id);
    store.projects = store.projects.filter((p) => p.id !== id);
    if (wasActive) {
      let next = sorted(store).designs[0];
      if (!next) {
        next = blankDesign(store.projects[0]!.id);
        store.designs.push(next);
      }
      store.activeId = next.id;
      await restoreCanvas(next.id);
    }
    await save(store);
    return summaries(store);
  });
}

/**
 * Start working in a project. With `designId` (a design of that project) that design becomes
 * the active one; otherwise the project's newest design does, unless one of its designs is
 * active already (a new empty design is made if it has none). Returns null if the project
 * doesn't exist, 'busy' if that would swap out the design the agent is working on.
 */
export function openProject(id: string, designId?: string): Promise<Project | 'busy' | null> {
  return serial(async () => {
    const store = await load();
    const project = store.projects.find((p) => p.id === id);
    if (!project) return null;
    const wanted = store.designs.find((s) => s.id === designId && s.projectId === id);
    if (wanted ? wanted.id === store.activeId : activeOf(store).projectId === id) return project;
    if (isChatRunning()) return 'busy';
    await stashCanvas(store.activeId);
    let next = wanted ?? sorted(store).designs.find((s) => s.projectId === id);
    if (!next) {
      next = blankDesign(id);
      store.designs.push(next);
    }
    store.activeId = next.id;
    await restoreCanvas(next.id);
    await save(store);
    return project;
  });
}

/**
 * Move a design to another project. Returns what the editor lists afterwards; if the open design
 * was moved, the editor stays in its project and opens that project's next design.
 */
export function moveDesign(id: string, projectId: string): Promise<(DesignStore & { project: Project }) | null> {
  return serial(async () => {
    const store = await load();
    const design = store.designs.find((s) => s.id === id);
    if (!design || !store.projects.some((p) => p.id === projectId)) return null;
    if (design.projectId !== projectId) {
      const from = design.projectId;
      design.projectId = projectId;
      // The open design left its project: stay there, on that project's next design.
      if (store.activeId === id) {
        await stashCanvas(id);
        let next = sorted(store).designs.find((s) => s.projectId === from);
        if (!next) {
          next = blankDesign(from);
          store.designs.push(next);
        }
        store.activeId = next.id;
        await restoreCanvas(next.id);
      }
      await save(store);
    }
    return inProject(store);
  });
}

/**
 * Set the agent CLI and model of design `id`. Conversations can't be carried
 * across CLIs, so if the agent changes its conversation id is forgotten (the canvas stays).
 * Changing only the model doesn't break the conversation.
 */
export function setDesignAgent(id: string, agent: AgentId, model: string | null): Promise<void> {
  return serial(async () => {
    const store = await load();
    const design = store.designs.find((s) => s.id === id);
    if (!design || (design.agent === agent && design.model === model)) return;
    if (design.agent !== agent) design.claudeSessionId = null;
    design.agent = agent;
    design.model = model;
    await save(store);
  });
}

/**
 * Record the result of a chat turn on design `id`: the Claude conversation id
 * (for the next --resume), the title from the first message, and the last-used time.
 */
export function recordChat(id: string, claudeSessionId: string, message: string): Promise<void> {
  return serial(async () => {
    const store = await load();
    const design = store.designs.find((s) => s.id === id);
    if (!design) return;
    if (CLAUDE_SESSION_RE.test(claudeSessionId)) design.claudeSessionId = claudeSessionId;
    if (design.title === UNTITLED) design.title = titleFromMessage(message);
    design.updatedAt = now();
    await save(store);
  });
}

/**
 * Forget the Claude conversation id of design `id` (e.g. its history no longer exists
 * in the CLI), so the next message starts a new conversation on the same canvas.
 */
export function forgetClaudeSession(id: string): Promise<void> {
  return serial(async () => {
    const store = await load();
    const design = store.designs.find((s) => s.id === id);
    if (!design) return;
    design.claudeSessionId = null;
    await save(store);
  });
}

// ---------- Share link ----------

/**
 * Turn the share link of design `id` on/off. Turning on one that's already on reuses the same
 * token; turning it off discards the token, so the old link can no longer be used.
 * Returns the token in effect (null if off), or undefined if the design doesn't exist.
 */
export function setDesignShare(id: string, enabled: boolean): Promise<string | null | undefined> {
  return serial(async () => {
    const store = await load();
    const design = store.designs.find((s) => s.id === id);
    if (!design) return undefined;
    const token = enabled ? (design.shareToken ?? randomBytes(16).toString('base64url')) : null;
    if (token !== design.shareToken) {
      design.shareToken = token;
      await save(store);
    }
    return token;
  });
}

/** The design shared via `token` along with its canvas; null if the token is not valid. */
export async function readSharedDesign(
  token: string | undefined,
): Promise<{ design: Design; canvas: CanvasState } | null> {
  if (!token || !SHARE_TOKEN_RE.test(token)) return null;
  const store = await getDesigns();
  const design = store.designs.find((s) => s.shareToken === token);
  const canvas = design && (await readDesignCanvas(design.id));
  return design && canvas ? { design, canvas } : null;
}

// ---------- Running-chat marker ----------

/**
 * While the agent works, it writes to canvas.json; switching/deleting designs at that point
 * would send its output to the wrong canvas, so it is rejected.
 * Stored on globalThis so all modules share one value (including during dev/HMR).
 */
const runtime = globalThis as typeof globalThis & { __miniCanvasChats?: number };

export function chatStarted(): void {
  runtime.__miniCanvasChats = (runtime.__miniCanvasChats ?? 0) + 1;
}
export function chatFinished(): void {
  runtime.__miniCanvasChats = Math.max(0, (runtime.__miniCanvasChats ?? 0) - 1);
}
export function isChatRunning(): boolean {
  return (runtime.__miniCanvasChats ?? 0) > 0;
}
