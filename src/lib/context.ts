/**
 * Who a request is for, and which design it works on.
 *
 * The middleware runs every request inside runAs(), so code deep inside (reading the canvas,
 * placing an upload) knows the user and their open design without it being passed along. There is
 * no fallback on purpose: code that runs for nobody in particular fails instead of quietly acting
 * as the main user.
 *
 * The MCP server (mcp-server/index.ts) works for one design and one user at a time: it says which
 * with useDesign().
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** The user who owns this Mini Canvas: the account in .env (or whoever is at this computer, without one). */
export const MAIN_USER = 'main';

interface Scope {
  userId: string;
  /** The design this user has open; undefined when they have none. */
  designId?: string;
}

/** The user may not do this. The message is safe to show. */
export class AccessError extends Error {
  readonly status: number = 403;
}
/** There is no design to work on (any more). */
export class NoDesignError extends AccessError {
  override readonly status = 404;
  constructor() {
    super('No design is open. Open a project first.');
  }
}

/** The user has no project with that id. */
export class NoProjectError extends AccessError {
  override readonly status = 404;
  constructor() {
    super('Project not found.');
  }
}

// On globalThis so every copy of this module (dev server, HMR) shares one store.
const runtime = globalThis as typeof globalThis & { __miniCanvasScope?: AsyncLocalStorage<Scope> };
const scopes = (runtime.__miniCanvasScope ??= new AsyncLocalStorage<Scope>());

let fixedDesign: (() => string | undefined) | null = null;
let fixedUser = MAIN_USER;

/** This whole process works on the design `get` names (asked again every time), for user `userId`. */
export function useDesign(get: () => string | undefined, userId = MAIN_USER): void {
  fixedDesign = get;
  fixedUser = userId;
}

/** Run `task` for a user, on a design (their open one). */
export const runAs = <T>(userId: string, designId: string | undefined, task: () => T): T => scopes.run({ userId, designId }, task);

export function currentUserId(): string {
  const user = scopes.getStore()?.userId ?? (fixedDesign ? fixedUser : undefined);
  if (!user) throw new Error('No user: this code must run inside runAs().');
  return user;
}

export const isMainUser = (): boolean => currentUserId() === MAIN_USER;

/** For what only the owner of this Mini Canvas may do. */
export function requireMainUser(): void {
  if (!isMainUser()) throw new AccessError('Only the owner of this Mini Canvas can do this.');
}

export function currentDesignId(): string {
  const id = scopes.getStore()?.designId ?? fixedDesign?.();
  if (!id) throw new NoDesignError();
  return id;
}

/** The user opened another design: the rest of this request works on that one. */
export function setCurrentDesign(id: string | undefined): void {
  const scope = scopes.getStore();
  if (scope) scope.designId = id;
}
