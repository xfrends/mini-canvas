/**
 * Design = one canvas + one conversation with the agent. Designs are grouped in projects: the
 * user picks a project first (the start page), then works on its designs in the editor.
 *
 * - data/designs.json         : { active: { <user id>: <design id> }, designs: [...], projects: [...] }
 * - data/canvases/<id>.json   : the canvas of each design (lib/canvas.ts)
 *
 * Whoever makes a project owns it, with every design in it, no matter who made those. The owner can
 * let other users in as members. Members make and edit designs; renaming and deleting the
 * project, deleting its designs, moving them away and choosing the members is up to the owner.
 *
 * The exported functions act for the user of the request (lib/context.ts) and only find what that
 * user can open; those that don't say so. Every user has their own active design: the one open in
 * their editor.
 *
 * The conversation content is still managed by the agent CLI; only its id is stored here to resume it.
 */
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { AGENT_IDS, MODEL_RE, type AgentId } from './agents.ts';
import { readAgentDefault } from './agent-settings.ts';
import { emptyCanvas, readCanvas, removeCanvas, resetCanvas, type CanvasState, type PresetId } from './canvas.ts';
import { AccessError, MAIN_USER, NoDesignError, NoProjectError, currentDesignId, currentUserId, setCurrentDesign } from './context.ts';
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
  /** The agent this design uses. */
  agent: z.enum(AGENT_IDS).default('claude'),
  /** The model used in that CLI; null = the CLI's default model. */
  model: z.string().regex(MODEL_RE).nullable().default(null),
  /**
   * Conversation id with that agent (to resume); null until the first message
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
  /** The user who made it. Projects from before there were users belong to the main user. */
  ownerId: z.string().default(MAIN_USER),
  /** The users the owner let in (without the owner). */
  members: z.array(z.string()).default([]),
  createdAt: z.string(),
});
const storeSchema = z.object({
  /** The design each user has open. */
  active: z.record(z.string(), z.string()).default({}),
  /** Only in files from before there were users: the one open design, whose canvas was data/canvas.json. */
  activeId: z.string().optional(),
  designs: z.array(designSchema),
  projects: z.array(projectSchema).default([]),
});
/** Legacy format: an array of chat designs (id = Claude id) without their own canvases. */
const legacySchema = z.array(
  z.object({ id: z.string().regex(CLAUDE_SESSION_RE), title: z.string(), createdAt: z.string(), updatedAt: z.string() }),
);

export type Design = z.infer<typeof designSchema>;
export type Project = z.infer<typeof projectSchema>;
type Store = z.infer<typeof storeSchema>;
/** What one user sees: the projects they can open and the designs in them. */
export interface DesignStore {
  /** The design they have open; '' when they have none. */
  activeId: string;
  designs: Design[];
  projects: Project[];
}

const storeFile = () => dataPath('designs.json');

const newId = () => 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const newProjectId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const now = () => new Date().toISOString();
export const MAX_PROJECT_NAME = 60;
const cleanName = (name: string) => name.replace(/\s+/g, ' ').trim().slice(0, MAX_PROJECT_NAME);
const cleanTitle = (title: string) => title.replace(/\s+/g, ' ').trim().slice(0, 80);

const blankProject = (name: string, ownerId: string): Project => ({ id: newProjectId(), name, ownerId, members: [], createdAt: now() });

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
 * created: the canvas currently in canvas.json becomes its first design's.
 */
async function load(): Promise<Store> {
  const raw = (await readJson(storeFile())) ?? (await readLegacyStore());
  const parsed = storeSchema.safeParse(raw);
  if (parsed.success) {
    const store = parsed.data;
    for (const design of store.designs) if (LEGACY_UNTITLED.has(design.title)) design.title = UNTITLED;
    // Files from before projects, or a design whose project is gone: everything gets a project.
    let fixed = false;
    if (store.activeId !== undefined) {
      await adoptWorkingCanvas(store.activeId);
      await writeJsonAtomic(dataPath('designs.before-users.json'), raw);
      store.active[MAIN_USER] = store.activeId;
      delete store.activeId;
      fixed = true;
    }
    if (store.projects.length === 0) {
      store.projects.push(blankProject(FIRST_PROJECT, MAIN_USER));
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
  const project: Project = blankProject(FIRST_PROJECT, MAIN_USER);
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
  const store: Store = { active: { [MAIN_USER]: designs[0]!.id }, designs, projects: [project] };
  await adoptWorkingCanvas(designs[0]!.id);
  await writeJsonAtomic(storeFile(), store);
  return store;
}

/**
 * Before there were users, the open design's canvas was in data/canvas.json (with its undo steps
 * right in data/history/). Give both to that design; canvas.json stays behind as a backup.
 */
async function adoptWorkingCanvas(id: string): Promise<void> {
  if (!DESIGN_ID_RE.test(id)) return;
  await mkdir(dataPath('canvases'), { recursive: true });
  await copyFile(dataPath('canvas.json'), dataPath(`canvases/${id}.json`)).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
  });
  const steps = (await readdir(dataPath('history')).catch(() => [])).filter((name) => name.endsWith('.json'));
  if (steps.length === 0) return;
  await mkdir(dataPath(`history/${id}`), { recursive: true });
  for (const name of steps) await rename(dataPath(`history/${name}`), dataPath(path.join('history', id, name)));
}

const save = (store: Store) => writeJsonAtomic(storeFile(), store);

/**
 * Before being called "designs", this list was called "sessions" and stored in data/sessions.json
 * as { activeId, sessions }. If designs.json doesn't exist yet, that old file's contents are used
 * (load() writes them to designs.json; the old file is left as a backup).
 */
async function readLegacyStore(): Promise<unknown> {
  const old = await readJson(dataPath('sessions.json'));
  if (!old || typeof old !== 'object' || Array.isArray(old) || !('sessions' in old)) return old;
  const { sessions, ...rest } = old as { sessions: unknown };
  const designs = Array.isArray(sessions)
    ? sessions.map((item) => (item && LEGACY_UNTITLED.has(item.title) ? { ...item, title: UNTITLED } : item))
    : sessions;
  return { ...rest, designs };
}

const newestFirst = (designs: Design[]): Design[] => [...designs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

// ---------- Who sees what ----------

const canOpen = (project: Project, userId: string) => project.ownerId === userId || project.members.includes(userId);

/** The part of the store a user sees, designs newest first. */
function viewOf(store: Store, userId: string): DesignStore {
  const projects = store.projects.filter((p) => canOpen(p, userId));
  const ids = new Set(projects.map((p) => p.id));
  const designs = newestFirst(store.designs.filter((s) => ids.has(s.projectId)));
  const active = designs.find((s) => s.id === store.active[userId]) ?? designs[0];
  return { activeId: active?.id ?? '', designs, projects };
}

/** The project, if the user of this request can open it. */
const projectFor = (store: Store, id: string) => store.projects.find((p) => p.id === id && canOpen(p, currentUserId()));

/** The design, if the user of this request can open its project. */
function designFor(store: Store, id: string): Design | undefined {
  const design = store.designs.find((s) => s.id === id);
  return design && projectFor(store, design.projectId) ? design : undefined;
}

function requireOwner(project: Project): void {
  if (project.ownerId !== currentUserId()) throw new AccessError('Only the owner of this project can do this.');
}

/** Make `id` the design this user has open. */
function open(store: Store, id: string): void {
  store.active[currentUserId()] = id;
  setCurrentDesign(id);
}

/**
 * Design `id` left project `projectId` (deleted or moved): whoever had it open stays in that
 * project, on its newest design (a new empty one if none is left).
 */
async function openNextFor(store: Store, id: string, projectId: string): Promise<void> {
  const users = Object.keys(store.active).filter((user) => store.active[user] === id);
  if (users.length === 0) return;
  let next = newestFirst(store.designs).find((s) => s.projectId === projectId);
  if (!next) {
    next = blankDesign(projectId);
    store.designs.push(next);
    await resetCanvas(next.id, emptyCanvas());
  }
  for (const user of users) store.active[user] = next.id;
  if (users.includes(currentUserId())) setCurrentDesign(next.id);
}

/** Title = a snippet of the first message. */
export function titleFromMessage(message: string): string {
  const oneLine = message.replace(/\s+/g, ' ').trim();
  return oneLine.length > 60 ? oneLine.slice(0, 57) + '…' : oneLine || UNTITLED;
}

// ---------- Operations ----------

/** The designs this user can open (newest first) + the id of the one they have open. */
export function getDesigns(): Promise<DesignStore> {
  return serial(async () => viewOf(await load(), currentUserId()));
}

/** Every design and project, whoever owns them. For the server itself: never show this to a user. */
export function getEverything(): Promise<Pick<Store, 'designs' | 'projects'>> {
  return serial(load);
}

/** The design a user has open (not necessarily the user of this request). */
export function activeDesignOf(userId: string): Promise<string | undefined> {
  return serial(async () => viewOf(await load(), userId).activeId || undefined);
}

/** True if the user of this request can open this project. */
export function canOpenProject(id: string): Promise<boolean> {
  return serial(async () => projectFor(await load(), id) !== undefined);
}

/** True if the user of this request can open this design. */
export function canOpenDesign(id: string): Promise<boolean> {
  return serial(async () => designFor(await load(), id) !== undefined);
}

/**
 * What the editor lists: the designs of the project being worked on (the active design's),
 * newest first, and that project.
 */
export function getProjectDesigns(): Promise<DesignStore & { project: Project }> {
  return serial(async () => inProject(await load()));
}

function inProject(store: Store): DesignStore & { project: Project } {
  const view = viewOf(store, currentUserId());
  const projectId = view.designs.find((s) => s.id === view.activeId)?.projectId;
  const project = view.projects.find((p) => p.id === projectId);
  if (!project) throw new NoDesignError();
  return { ...view, designs: view.designs.filter((s) => s.projectId === projectId), project };
}

/** The design this request works on: the one the user has open, unless the request named another. */
export function getActiveDesign(): Promise<Design> {
  return serial(async () => {
    const design = designFor(await load(), currentDesignId());
    if (!design) throw new NoDesignError();
    return design;
  });
}

/**
 * New design = a new canvas that starts from a design system (required), in project `projectId`
 * (left out = the project of the design that is open); it becomes the active design right away.
 * Throws NoProjectError, and makes nothing, if this user has no such project.
 */
export function createDesign(
  designSystem: DesignSystem,
  options: { title?: string; preset?: PresetId; projectId?: string } = {},
): Promise<DesignStore> {
  return serial(async () => {
    const store = await load();
    const user = currentUserId();
    const view = viewOf(store, user);
    if (options.projectId !== undefined && !projectFor(store, options.projectId)) throw new NoProjectError();
    let projectId = options.projectId ?? view.designs.find((s) => s.id === view.activeId)?.projectId ?? view.projects.find((p) => p.ownerId === user)?.id;
    if (!projectId) {
      const project = blankProject(FIRST_PROJECT, user);
      store.projects.push(project);
      projectId = project.id;
    }
    const created = blankDesign(projectId);
    const title = cleanTitle(options.title ?? '');
    if (title) created.title = title;
    store.designs.push(created);
    await resetCanvas(created.id, emptyCanvas(options.preset, designSystem));
    open(store, created.id);
    await save(store);
    return viewOf(store, user);
  });
}

/**
 * A new design with this canvas (an imported presentation) in project `projectId`; it becomes the active design.
 * Null if this user has no such project.
 */
export function importDesign(projectId: string, title: string, canvas: CanvasState): Promise<Design | null> {
  return serial(async () => {
    const store = await load();
    if (!projectFor(store, projectId)) return null;
    const created = blankDesign(projectId);
    created.title = cleanTitle(title) || UNTITLED;
    store.designs.push(created);
    await resetCanvas(created.id, canvas);
    open(store, created.id);
    await save(store);
    return created;
  });
}

/** "Title (copy)", kept within the title length limit. */
function copyTitle(title: string): string {
  const suffix = ' (copy)';
  return title.slice(0, 80 - suffix.length).trimEnd() + suffix;
}

/**
 * Copy design `id`: a new design with the same canvas (slides + design system), agent and
 * model. The conversation and the share link are not copied, so the copy starts a new
 * conversation and is not shared. It goes into the same project unless `projectId` names another
 * (NoProjectError if this user has no such project), and is called "Title (copy)" unless given a `title`.
 * `open` = it becomes the active design right away. Null if this user has no such design.
 */
export function copyDesign(id: string, options: { title?: string; projectId?: string; open?: boolean } = {}): Promise<Design | null> {
  return serial(async () => {
    const store = await load();
    const source = designFor(store, id);
    if (!source) return null;
    const projectId = options.projectId ?? source.projectId;
    if (!projectFor(store, projectId)) throw new NoProjectError();
    const title = cleanTitle(options.title ?? '') || copyTitle(source.title);
    const copy: Design = { ...blankDesign(projectId), title, agent: source.agent, model: source.model };
    store.designs.push(copy);
    await resetCanvas(copy.id, await readCanvas(id));
    if (options.open) open(store, copy.id);
    await save(store);
    return copy;
  });
}

/** The canvas of design `id`; null if this user has no such design. */
export async function readDesignCanvas(id: string): Promise<CanvasState | null> {
  return (await canOpenDesign(id)) ? readCanvas(id) : null;
}

/** Open another design. */
export function switchDesign(id: string): Promise<DesignStore | null> {
  return serial(async () => {
    const store = await load();
    if (!designFor(store, id)) return null;
    if (store.active[currentUserId()] !== id) {
      open(store, id);
      await save(store);
    }
    return viewOf(store, currentUserId());
  });
}

/**
 * Rename a design and/or move it to another project, as one change: nothing is saved if either
 * cannot be done. Moving is for the owner of the project it is in (AccessError), to a project this
 * user can open (NoProjectError); it then belongs to that project's owner. With `stayInProject`
 * whoever has it open stays in the old project, on another design (openNextFor); otherwise it
 * stays the design they have open. Null if this user has no such design.
 */
export function changeDesign(id: string, change: { title?: string; projectId?: string }, stayInProject = false): Promise<Design | null> {
  return serial(async () => {
    const store = await load();
    const design = designFor(store, id);
    if (!design) return null;
    const from = design.projectId;
    if (change.projectId !== undefined) {
      if (!projectFor(store, change.projectId)) throw new NoProjectError();
      if (change.projectId !== from) {
        requireOwner(projectFor(store, from)!);
        design.projectId = change.projectId;
        if (stayInProject) await openNextFor(store, id, from);
      }
    }
    if (change.title !== undefined) design.title = cleanTitle(change.title) || UNTITLED;
    await save(store);
    return design;
  });
}

/** Remove what is stored next to a design: its canvas, its voice-over script (voice-script.ts) and its conversation with the API (llm-agent.ts). */
async function removeFiles(id: string): Promise<void> {
  await removeCanvas(id);
  await rm(dataPath(`voice-scripts/${id}.txt`), { force: true });
  await rm(dataPath(`conversations/${id}.json`), { force: true });
}

/** Delete a design along with its canvas (the project's owner only). */
export function deleteDesign(id: string): Promise<DesignStore | null> {
  return serial(async () => {
    const store = await load();
    const removed = designFor(store, id);
    if (!removed) return null;
    requireOwner(projectFor(store, removed.projectId)!);
    store.designs = store.designs.filter((s) => s.id !== id);
    await openNextFor(store, id, removed.projectId);
    await save(store);
    await removeFiles(id);
    return viewOf(store, currentUserId());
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

export interface ProjectList {
  /** The project of the design this user has open; '' when they have none. */
  activeProjectId: string;
  projects: ProjectSummary[];
}

function summaries(store: Store): ProjectList {
  const view = viewOf(store, currentUserId());
  const all = view.designs;
  const projects = view.projects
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
  return { activeProjectId: all.find((s) => s.id === view.activeId)?.projectId ?? '', projects };
}

/** The projects this user can open (most recently worked on first) and the one being worked on. */
export function getProjects(): Promise<ProjectList> {
  return serial(async () => summaries(await load()));
}

/** A problem with a project whose message is safe to show to the user. */
export class ProjectError extends Error {}

async function addProject(store: Store, name: string): Promise<Project> {
  const user = currentUserId();
  if (store.projects.filter((p) => p.ownerId === user).length >= MAX_PROJECTS) throw new ProjectError(`You already have ${MAX_PROJECTS} projects.`);
  const project = blankProject(cleanName(name) || 'New project', user);
  store.projects.push(project);
  await save(store);
  return project;
}

/** A new, empty project, owned by this user. */
export function createProject(name: string): Promise<ProjectList & { id: string }> {
  return serial(async () => {
    const store = await load();
    const { id } = await addProject(store, name);
    return { id, ...summaries(store) };
  });
}

/**
 * The project called `name` (capitals and spaces around it do not count), made if there is none.
 * Looking and making are one step, so two requests at once get the same project. A project of
 * this user's own goes before one they were let into.
 */
export function ensureProject(name: string): Promise<{ project: Project; created: boolean }> {
  return serial(async () => {
    const store = await load();
    const user = currentUserId();
    const wanted = cleanName(name).toLowerCase();
    const same = store.projects.filter((p) => canOpen(p, user) && cleanName(p.name).toLowerCase() === wanted);
    const found = same.find((p) => p.ownerId === user) ?? same[0];
    return found ? { project: found, created: false } : { project: await addProject(store, name), created: true };
  });
}

export function renameProject(id: string, name: string): Promise<ProjectList | null> {
  return serial(async () => {
    const store = await load();
    const project = projectFor(store, id);
    if (!project) return null;
    requireOwner(project);
    project.name = cleanName(name) || project.name;
    await save(store);
    return summaries(store);
  });
}

/** Delete a project with all its designs and their canvases (its owner only). */
export function deleteProject(id: string): Promise<ProjectList | null> {
  return serial(async () => {
    const store = await load();
    const project = projectFor(store, id);
    if (!project) return null;
    requireOwner(project);
    const removed = store.designs.filter((s) => s.projectId === id);
    const working = removed.find((s) => isChatRunning(s.id));
    if (working) throw new ProjectError(busyReason(working.id));
    store.designs = store.designs.filter((s) => s.projectId !== id);
    store.projects = store.projects.filter((p) => p !== project);
    await save(store);
    for (const design of removed) await removeFiles(design.id);
    return summaries(store);
  });
}

/**
 * Start working in a project. With `designId` (a design of that project) that design becomes
 * the active one; otherwise the project's newest design does, unless one of its designs is
 * active already (a new empty design is made if it has none). Returns null if this user has no
 * such project.
 */
export function openProject(id: string, designId?: string): Promise<Project | null> {
  return serial(async () => {
    const store = await load();
    const project = projectFor(store, id);
    if (!project) return null;
    const user = currentUserId();
    const inside = newestFirst(store.designs.filter((s) => s.projectId === id));
    let next = inside.find((s) => s.id === designId) ?? inside.find((s) => s.id === store.active[user]) ?? inside[0];
    if (!next) {
      next = blankDesign(id);
      store.designs.push(next);
      await resetCanvas(next.id, emptyCanvas());
    }
    if (store.active[user] !== next.id) {
      open(store, next.id);
      await save(store);
    }
    return project;
  });
}

// ---------- Members ----------

/** Who owns a project and who was let in; null if this user has no such project. */
export function getMembers(projectId: string): Promise<{ ownerId: string; members: string[] } | null> {
  return serial(async () => {
    const project = projectFor(await load(), projectId);
    return project ? { ownerId: project.ownerId, members: project.members } : null;
  });
}

/** Let a user into a project (its owner only). The caller checks that the user exists. */
export function addMember(projectId: string, userId: string): Promise<boolean> {
  return serial(async () => {
    const store = await load();
    const project = projectFor(store, projectId);
    if (!project) return false;
    requireOwner(project);
    if (!canOpen(project, userId)) {
      project.members.push(userId);
      await save(store);
    }
    return true;
  });
}

/** Take a member out of a project: its owner anyone, a member only themselves (leaving it). */
export function removeMember(projectId: string, userId: string): Promise<boolean> {
  return serial(async () => {
    const store = await load();
    const project = projectFor(store, projectId);
    if (!project) return false;
    if (userId !== currentUserId()) requireOwner(project);
    project.members = project.members.filter((id) => id !== userId);
    await save(store);
    return true;
  });
}

/** A user is gone from this Mini Canvas: their projects go to the main user, so no work is lost. */
export function handOverProjects(userId: string): Promise<void> {
  return serial(async () => {
    const store = await load();
    for (const project of store.projects) {
      if (project.ownerId === userId) project.ownerId = MAIN_USER;
      project.members = project.members.filter((id) => id !== userId && id !== project.ownerId);
    }
    delete store.active[userId];
    await save(store);
  });
}

// ---------- For the chat (any design, by id) ----------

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

/** Every design that works with `agent` goes back to its default model: the chosen ones are no longer offered. */
export function forgetModels(agent: AgentId): Promise<void> {
  return serial(async () => {
    const store = await load();
    const chosen = store.designs.filter((s) => s.agent === agent && s.model !== null);
    if (chosen.length === 0) return;
    for (const design of chosen) design.model = null;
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
    const design = designFor(store, id);
    if (!design) return undefined;
    const token = enabled ? (design.shareToken ?? randomBytes(16).toString('base64url')) : null;
    if (token !== design.shareToken) {
      design.shareToken = token;
      await save(store);
    }
    return token;
  });
}

/** The design shared via `token` along with its canvas, for anyone; null if the token is not valid. */
export async function readSharedDesign(
  token: string | undefined,
): Promise<{ design: Design; canvas: CanvasState } | null> {
  if (!token || !SHARE_TOKEN_RE.test(token)) return null;
  const design = (await getEverything()).designs.find((s) => s.shareToken === token);
  return design ? { design, canvas: await readCanvas(design.id) } : null;
}

// ---------- Running-chat marker ----------

/**
 * The designs something is working on: an agent (which one), or the API making a voice-over or
 * music (`sound`). One at a time per design: two would overwrite each other's changes. A design
 * cannot be deleted or moved meanwhile.
 * Stored on globalThis so all modules share one value (including during dev/HMR).
 */
type Worker = AgentId | 'sound';
const runtime = globalThis as typeof globalThis & { __miniCanvasChats?: Map<string, Worker> };
const chats = (runtime.__miniCanvasChats ??= new Map());

const BUSY = 'The agent is still working. Wait for it to finish or press Stop first.';
const BUSY_SOUND = 'A voice-over or music is still being made for this design. Wait for it to finish.';
/** Why nothing else can work on a design now, in words for the user. */
export const busyReason = (designId: string): string => (chats.get(designId) === 'sound' ? BUSY_SOUND : BUSY);

/** Reserve a design for an agent (or for making sound); false if something is working on it already. */
export function chatStarted(designId: string, worker: Worker): boolean {
  if (chats.has(designId)) return false;
  chats.set(designId, worker);
  return true;
}
export function chatFinished(designId: string): void {
  chats.delete(designId);
}
export const isChatRunning = (designId: string): boolean => chats.has(designId);
/** True if this agent CLI is working on any design. */
export const isAgentRunning = (agent: AgentId): boolean => [...chats.values()].includes(agent);
