/**
 * The people who use this Mini Canvas.
 *
 * - The main user owns it: the account in .env (lib/auth.ts). It is not stored here.
 * - Everyone else is in data/users.json. Only the main user can let someone in, with an invitation
 *   link: whoever opens it chooses their own username and password. The same kind of link lets
 *   someone who forgot their password choose a new one.
 *
 * Passwords are stored as salted scrypt hashes, and links as hashes too: the file gives neither away.
 * Which projects a user can open is kept with the projects (lib/designs.ts).
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { MAIN_USER, currentUserId } from './context.ts';
import { dataPath, readJson, writeJsonAtomic } from './store.ts';
import './env.ts';

export const USER_ID_RE = /^u[a-z0-9]{6,24}$/;
export const MIN_PASSWORD = 8;
const MAX_USERS = 200;
const INVITE_MS = 7 * 24 * 60 * 60 * 1000;

/** The main user's name (the username in .env). */
export const mainUsername = process.env.CANVAS_LOGIN_USER?.trim() || 'Owner';

const userSchema = z.object({
  id: z.string().regex(USER_ID_RE),
  username: z.string(),
  /** "<salt>.<scrypt hash>", both base64url. */
  password: z.string(),
  createdAt: z.string(),
});
const inviteSchema = z.object({
  id: z.string(),
  /** Who it is for, as the main user wrote it down. */
  label: z.string(),
  /** Set = the link gives this existing user a new password; null = it lets someone new in. */
  userId: z.string().nullable(),
  tokenHash: z.string(),
  expires: z.number(),
});
const storeSchema = z.object({ users: z.array(userSchema).default([]), invites: z.array(inviteSchema).default([]) });
type Store = z.infer<typeof storeSchema>;
export type StoredUser = z.infer<typeof userSchema>;

/** A user as other users see them. */
export interface UserInfo {
  id: string;
  username: string;
}

/** A problem whose message is safe to show to the user. */
export class UserError extends Error {}

const file = () => dataPath('users.json');

async function load(): Promise<Store> {
  const raw = await readJson(file());
  if (raw === null) return { users: [], invites: [] };
  // A damaged file must not look like "nobody": the next change would erase everyone.
  return storeSchema.parse(raw);
}

let queue: Promise<unknown> = Promise.resolve();
/** Changes run one after another, so two of them cannot overwrite each other. */
function change<T>(task: (store: Store) => T | Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const store = await load();
    store.invites = store.invites.filter((i) => i.expires > Date.now());
    const result = await task(store);
    await writeJsonAtomic(file(), store);
    return result;
  });
  queue = run.catch(() => undefined);
  return run;
}

// ---------- Passwords ----------

const derive = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('base64url')}.${(await derive(password, salt, 32)).toString('base64url')}`;
}

/** Compared for a username that does not exist, so that takes as long as a wrong password. */
const NOBODY = `${'A'.repeat(22)}.${'A'.repeat(43)}`;

async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [salt = '', hash = ''] = stored.split('.');
  const expected = Buffer.from(hash, 'base64url');
  return timingSafeEqual(await derive(password, Buffer.from(salt, 'base64url'), expected.length), expected);
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const usernameSchema = z.string().trim().regex(/^[^\s<>"'\\/]{2,80}$/);

function checkNew(password: string): void {
  if (password.length < MIN_PASSWORD) throw new UserError(`Use a password of at least ${MIN_PASSWORD} characters.`);
  if (password.length > 200) throw new UserError('That password is too long.');
}

// ---------- Users ----------

export async function findUser(id: string): Promise<StoredUser | undefined> {
  return (await load()).users.find((u) => u.id === id);
}

/** The invited user with this username and password (the main user is checked in lib/auth.ts). */
export async function checkUser(username: string, password: string): Promise<StoredUser | null> {
  const user = (await load()).users.find((u) => sameName(u.username, username.trim()));
  const ok = await passwordMatches(password, user?.password ?? NOBODY);
  return user && ok ? user : null;
}

/** Everyone, the main user first. */
export async function listUsers(): Promise<UserInfo[]> {
  const { users } = await load();
  return [{ id: MAIN_USER, username: mainUsername }, ...users.map(({ id, username }) => ({ id, username }))];
}

/** Who this request is for. */
export async function currentUser(): Promise<UserInfo> {
  const id = currentUserId();
  return id === MAIN_USER ? { id, username: mainUsername } : { id, username: (await findUser(id))?.username ?? '' };
}

/** The user changes their own password; returns them as they are now. */
export function changePassword(id: string, current: string, next: string): Promise<StoredUser> {
  return change(async (store) => {
    const user = store.users.find((u) => u.id === id);
    if (!user) throw new UserError("The owner's password is set in the .env file (CANVAS_LOGIN_PASSWORD).");
    if (!(await passwordMatches(current, user.password))) throw new UserError('The current password is not right.');
    checkNew(next);
    user.password = await hashPassword(next);
    return user;
  });
}

/** Take a user out; their sessions end at once. Their projects are handed on by the caller. */
export function removeUser(id: string): Promise<boolean> {
  return change((store) => {
    const before = store.users.length;
    store.users = store.users.filter((u) => u.id !== id);
    store.invites = store.invites.filter((i) => i.userId !== id);
    return store.users.length < before;
  });
}

// ---------- Invitations ----------

const hashToken = (token: string) => createHash('sha256').update(token).digest('base64url');
const newId = (prefix: string) => prefix + Date.now().toString(36) + randomBytes(4).toString('hex');

export interface InviteInfo {
  id: string;
  label: string;
  /** True = a link to choose a new password, for someone who already has an account. */
  reset: boolean;
  expires: number;
}

export async function listInvites(): Promise<InviteInfo[]> {
  return (await load()).invites
    .filter((i) => i.expires > Date.now())
    .map(({ id, label, userId, expires }) => ({ id, label, reset: userId !== null, expires }));
}

/** Make a link that works once, for seven days. The token is returned here and never again. */
export function createInvite(label: string, userId: string | null = null): Promise<string> {
  return change((store) => {
    const user = store.users.find((u) => u.id === userId);
    if (userId && !user) throw new UserError('That user does not exist (any more).');
    if (store.users.length + store.invites.length >= MAX_USERS) throw new UserError(`There can be at most ${MAX_USERS} users.`);
    if (userId) store.invites = store.invites.filter((i) => i.userId !== userId); // only the newest link counts
    const token = randomBytes(32).toString('base64url');
    store.invites.push({
      id: newId('i'),
      label: user?.username ?? (label.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Invitation'),
      userId,
      tokenHash: hashToken(token),
      expires: Date.now() + INVITE_MS,
    });
    return token;
  });
}

export function revokeInvite(id: string): Promise<void> {
  return change((store) => {
    store.invites = store.invites.filter((i) => i.id !== id);
  });
}

/** What a link is for; null if it is used, taken back or too old. `username` = whose new password it sets. */
export async function readInvite(token: string): Promise<{ username: string | null } | null> {
  const { users, invites } = await load();
  const invite = invites.find((i) => i.tokenHash === hashToken(token) && i.expires > Date.now());
  if (!invite) return null;
  if (!invite.userId) return { username: null };
  const user = users.find((u) => u.id === invite.userId);
  return user ? { username: user.username } : null;
}

/** Use a link: make the account, or set the new password. */
export function acceptInvite(token: string, username: string, password: string): Promise<StoredUser> {
  return change(async (store) => {
    const invite = store.invites.find((i) => i.tokenHash === hashToken(token));
    if (!invite) throw new UserError('This link is not valid any more. Ask for a new one.');
    checkNew(password);
    let user = store.users.find((u) => u.id === invite.userId);
    if (invite.userId) {
      if (!user) throw new UserError('This account does not exist any more.');
      user.password = await hashPassword(password);
    } else {
      const name = usernameSchema.safeParse(username);
      if (!name.success) throw new UserError('Choose a username of at least 2 characters, without spaces.');
      if (sameName(name.data, mainUsername) || store.users.some((u) => sameName(u.username, name.data))) {
        throw new UserError('That username is taken. Choose another one.');
      }
      user = { id: newId('u'), username: name.data, password: await hashPassword(password), createdAt: new Date().toISOString() };
      store.users.push(user);
    }
    store.invites = store.invites.filter((i) => i !== invite);
    return user!;
  });
}
