/** Talking to a Mini Canvas server before the web view opens it: its address, and signing in. */
import Constants from 'expo-constants';

const allowHttp = Boolean(Constants.expoConfig?.extra?.allowHttp);
const TIMEOUT_MS = 15_000;

/** A problem to show on the sign-in screen, next to the field it is about. */
export class SignInError extends Error {
  constructor(
    message: string,
    readonly field: 'server' | 'account',
  ) {
    super(message);
  }
}

/** The origin of what was typed ("canvas.example.com/login" -> "https://canvas.example.com"). */
export function normalizeServer(input: string): string {
  const text = input.trim();
  if (!text) throw new SignInError('Enter the address of your server.', 'server');
  const match = /^(?:(https?):\/\/)?([^/?#@\s]+)(?:[/?#].*)?$/i.exec(text);
  if (!match || /^[a-z]+:\/\//i.test(match[2]!)) throw new SignInError('This is not a valid address. Example: canvas.example.com', 'server');
  const scheme = (match[1] ?? 'https').toLowerCase();
  if (scheme === 'http' && !allowHttp) throw new SignInError('The address must start with https://, so your password is sent safely.', 'server');
  const host = match[2]!.toLowerCase();
  // The default port is left out, as the browser does: addresses are compared as text.
  return `${scheme}://${scheme === 'https' ? host.replace(/:443$/, '') : host.replace(/:80$/, '')}`;
}

/** The origin part of a full address; '' if it has none. */
export const originOf = (url: string): string => /^https?:\/\/[^/?#]+/i.exec(url)?.[0].toLowerCase() ?? '';
export const pathOf = (url: string): string => url.slice(originOf(url).length).replace(/[?#].*$/, '') || '/';

async function request(url: string, init?: RequestInit): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    // No cookies: the session belongs to the web view.
    return await fetch(url, { ...init, credentials: 'omit', cache: 'no-store', signal: abort.signal });
  } catch {
    throw new SignInError('Could not reach this server. Check the address and your connection.', 'server');
  } finally {
    clearTimeout(timer);
  }
}

/** Sign in; returns the address the web view must open to get its session. */
export async function signIn(server: string, username: string, password: string): Promise<string> {
  const probe = await request(`${server}/api/app`);
  const about = (await probe.json().catch(() => null)) as { app?: string; login?: boolean } | null;
  if (probe.status === 403) throw new SignInError('This server does not accept this address. Add it to CANVAS_ALLOWED_HOSTS on the server.', 'server');
  if (probe.status >= 500) throw new SignInError('The server is not running properly right now. Try again later.', 'server');
  if (about?.app !== 'mini-canvas') throw new SignInError('No Mini Canvas found at this address, or it needs an update.', 'server');
  // A redirect would send the password somewhere the user did not type.
  if (probe.url && originOf(probe.url) !== server) throw new SignInError(`This address leads to ${originOf(probe.url)}. Enter that one instead.`, 'server');
  if (!about.login) return `${server}/`;

  const res = await request(`${server}/api/app`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const body = (await res.json().catch(() => null)) as { ticket?: string; error?: string } | null;
  if (!res.ok || !body?.ticket) throw new SignInError(body?.error ?? 'Could not sign in. Try again.', 'account');
  return `${server}/app/enter?ticket=${encodeURIComponent(body.ticket)}`;
}
