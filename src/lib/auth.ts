/**
 * Sign-in for the UI. There is no users table: just one account, taken from the environment
 * variables CANVAS_LOGIN_USER and CANVAS_LOGIN_PASSWORD (may be put in the .env file).
 *
 * If either is empty, sign-in is turned off and the UI is open as before.
 *
 * Sign-in sessions are not stored on the server: the cookie holds an expiry time + an HMAC signature.
 * The HMAC key is derived from the account, so changing the password automatically signs out all sessions.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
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

const sign = (expires: string) => createHmac('sha256', SECRET).update(expires).digest('base64url');

/** Compare via hashes: the length is always the same and the timing doesn't leak the contents. */
const safeEqual = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

export function checkCredentials(username: string, password: string): boolean {
  if (!loginEnabled) return false;
  // Both are always compared so the timing doesn't distinguish "wrong user" from "wrong password".
  const userOk = safeEqual(username.trim(), USER);
  const passwordOk = safeEqual(password, PASSWORD);
  return userOk && passwordOk;
}

function cookie(value: string, maxAge: number, secure: boolean): string {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

/** Set-Cookie header value for a new session. */
export function sessionCookie(secure: boolean): string {
  const expires = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
  return cookie(`${expires}.${sign(expires)}`, SESSION_SECONDS, secure);
}

/** Set-Cookie header value that clears the session. */
export function clearSessionCookie(secure: boolean): string {
  return cookie('', 0, secure);
}

/** True if the request carries a valid, unexpired session cookie. */
export function hasSession(request: Request): boolean {
  const header = request.headers.get('cookie') ?? '';
  const value = header
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  if (!value) return false;
  const dot = value.indexOf('.');
  if (dot < 1) return false;
  const expires = value.slice(0, dot);
  if (!/^\d+$/.test(expires) || Number(expires) * 1000 < Date.now()) return false;
  return safeEqual(value.slice(dot + 1), sign(expires));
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
