/**
 * Sign-in for the UI. The main user's account comes from the environment variables
 * CANVAS_LOGIN_USER and CANVAS_LOGIN_PASSWORD (may be put in the .env file); the users they
 * invited are in lib/users.ts.
 *
 * If either is empty, sign-in is turned off: the UI is open, and everyone is the main user.
 *
 * Sign-in sessions are not stored on the server: the cookie holds the user, an expiry time and an
 * HMAC signature. The signature depends on that user's password, so changing it signs them out
 * everywhere; changing the main user's password signs everyone out.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { MAIN_USER } from './context.ts';
import { checkUser, findUser } from './users.ts';
import './env.ts';

export const SESSION_COOKIE = 'mc_session';
const SESSION_SECONDS = 7 * 24 * 60 * 60;

const USER = process.env.CANVAS_LOGIN_USER?.trim() ?? '';
const PASSWORD = process.env.CANVAS_LOGIN_PASSWORD ?? '';

/** False = no account is set in env, the UI doesn't ask for sign-in. */
export const loginEnabled = USER !== '' && PASSWORD !== '';

if (!loginEnabled && (USER !== '' || PASSWORD !== '')) {
  console.warn('[auth] CANVAS_LOGIN_USER and CANVAS_LOGIN_PASSWORD must both be set; sign-in is turned off.');
}

const digest = (value: string) => createHash('sha256').update(value).digest();
const SECRET = digest(`mini-canvas-session\n${USER}\n${PASSWORD}`);

/** `password` = the stored password hash of an invited user ('' for the main user, whose password is in SECRET). */
const sign = (userId: string, expires: string, password: string) =>
  createHmac('sha256', SECRET).update(`session\n${userId}\n${expires}\n${password}`).digest('base64url');

/** Compare via hashes: the length is always the same and the timing doesn't leak the contents. */
const safeEqual = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

/** The id of the user with this username and password; null if there is none. */
export async function checkCredentials(username: string, password: string): Promise<string | null> {
  if (!loginEnabled) return null;
  // All are always checked, so the timing doesn't tell "wrong user" from "wrong password".
  const userOk = safeEqual(username.trim(), USER);
  const passwordOk = safeEqual(password, PASSWORD);
  const invited = await checkUser(username, password);
  return userOk ? (passwordOk ? MAIN_USER : null) : (invited?.id ?? null);
}

function cookie(value: string, maxAge: number, secure: boolean): string {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

/** What the signature of a user's session depends on besides the account in .env; null = no such user. */
async function passwordOf(userId: string): Promise<string | null> {
  return userId === MAIN_USER ? '' : ((await findUser(userId))?.password ?? null);
}

/** Set-Cookie header value for a new session of this user. */
export async function sessionCookie(userId: string, secure: boolean): Promise<string> {
  const expires = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
  const signature = sign(userId, expires, (await passwordOf(userId)) ?? '');
  return cookie(`${userId}.${expires}.${signature}`, SESSION_SECONDS, secure);
}

/** Set-Cookie header value that clears the session. */
export function clearSessionCookie(secure: boolean): string {
  return cookie('', 0, secure);
}

/** Renew a session once it is this old, so someone who keeps using the app is not signed out. */
const RENEW_AFTER_SECONDS = 24 * 60 * 60;

export interface Session {
  userId: string;
  /** Old enough to be given a fresh cookie. */
  renew: boolean;
}

/** The session of the request's cookie; null without a valid one. */
export async function readSession(request: Request): Promise<Session | null> {
  const header = request.headers.get('cookie') ?? '';
  const value = header
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  const [userId, expires, signature, ...rest] = value?.split('.') ?? [];
  if (!userId || !expires || !signature || rest.length > 0) return null;
  if (!/^\d+$/.test(expires) || Number(expires) * 1000 < Date.now()) return null;
  const password = await passwordOf(userId);
  if (password === null || !safeEqual(signature, sign(userId, expires, password))) return null;
  return { userId, renew: Number(expires) - Date.now() / 1000 < SESSION_SECONDS - RENEW_AFTER_SECONDS };
}

/** Destination after sign-in: local paths only, so ?next= can't be used to bounce to another site. */
export function safeNext(next: string | null): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return '/';
  if (next === '/login' || next.startsWith('/login?')) return '/';
  return next;
}

/**
 * True when the browser reached us over HTTPS, directly or through a reverse proxy
 * (X-Forwarded-Proto). Decides the cookie's Secure flag, so a wrong value only affects the
 * client that sent it.
 */
export function isHttps(request: Request, url: URL): boolean {
  const forwarded = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  return forwarded ? forwarded === 'https' : url.protocol === 'https:';
}

// ---------- Mobile app ----------

const TICKET_MS = 60 * 1000;
/** Sign-in tickets not used yet. Kept in memory; a restart clears them. */
const tickets = new Map<string, { userId: string; expires: number }>();

/**
 * A single-use ticket for the mobile app: its sign-in screen sends the password from outside the
 * web view, which then opens /app/enter?ticket=... to get the session cookie.
 */
export function createTicket(userId: string): string {
  for (const [ticket, { expires }] of tickets) if (expires < Date.now()) tickets.delete(ticket);
  const ticket = randomBytes(32).toString('base64url');
  tickets.set(ticket, { userId, expires: Date.now() + TICKET_MS });
  return ticket;
}

/** The user of a ticket that is still valid, once; null otherwise. */
export function redeemTicket(ticket: string): string | null {
  const found = tickets.get(ticket);
  tickets.delete(ticket);
  return found && found.expires >= Date.now() ? found.userId : null;
}

const FILE_LINK_SECONDS = 10 * 60;
/** The only address a signed link opens: the MP4 of a finished export. */
const FILE_LINK_PATH = '/api/export-video/file';

const signFile = (id: string, expires: string) =>
  createHmac('sha256', SECRET).update(`file\n${id}\n${expires}`).digest('base64url');

/** A link to an exported video that works for ten minutes without the session cookie (the app's downloader has none). */
export function signedFileLink(id: string): string {
  const expires = String(Math.floor(Date.now() / 1000) + FILE_LINK_SECONDS);
  return `${FILE_LINK_PATH}?${new URLSearchParams({ id, expires, sig: signFile(id, expires) })}`;
}

export function isSignedFileLink(url: URL): boolean {
  if (url.pathname !== FILE_LINK_PATH) return false;
  const [id, expires, sig] = ['id', 'expires', 'sig'].map((name) => url.searchParams.get(name) ?? '') as [string, string, string];
  if (!/^\d+$/.test(expires) || Number(expires) * 1000 < Date.now()) return false;
  return safeEqual(sig, signFile(id, expires));
}

// ---------- Sign-in attempt limit ----------

const MAX_FAILURES = 8;
const WINDOW_MS = 15 * 60 * 1000;
/** Failed attempts per client: timestamps inside the window. Kept in memory; a restart clears it. */
const failures = new Map<string, number[]>();

/**
 * Who is signing in, for rate limiting. The server listens on loopback only, so a non-local
 * client always arrives through the reverse proxy, which appends the real address as the last
 * X-Forwarded-For entry (earlier entries can be forged by the client).
 */
function clientKey(request: Request): string {
  return request.headers.get('x-forwarded-for')?.split(',').pop()?.trim() || 'local';
}

function recentFailures(key: string): number[] {
  const recent = (failures.get(key) ?? []).filter((time) => Date.now() - time < WINDOW_MS);
  if (recent.length) failures.set(key, recent);
  else failures.delete(key);
  return recent;
}

/** True when this client has failed too often recently and must wait before trying again. */
export function signInBlocked(request: Request): boolean {
  return recentFailures(clientKey(request)).length >= MAX_FAILURES;
}

/** Record the outcome of a sign-in attempt: a failure counts, a success clears the count. */
export function recordSignIn(request: Request, ok: boolean): void {
  const key = clientKey(request);
  if (ok) failures.delete(key);
  else failures.set(key, [...recentFailures(key), Date.now()]);
}
