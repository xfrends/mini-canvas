/** Small helpers for the API endpoints. */

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/**
 * Read the JSON body. Content-Type must be application/json: besides tidiness,
 * this forces the browser to do a CORS preflight for cross-site requests.
 */
export async function readJsonBody(request: Request): Promise<unknown> {
  if (!request.headers.get('content-type')?.includes('application/json')) return undefined;
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

/**
 * Content-Disposition for a file download named after a title: an ASCII name for every client,
 * plus the real title (any script) for clients that read `filename*`. `fallback` is used when
 * nothing of the title is left.
 */
export function attachment(title: string, fallback: string, extension: string): string {
  const ascii = title.replace(/[^A-Za-z0-9 ._-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 80) || fallback;
  const full = title.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || ascii;
  return `attachment; filename="${ascii}.${extension}"; filename*=UTF-8''${encodeURIComponent(`${full}.${extension}`)}`;
}
