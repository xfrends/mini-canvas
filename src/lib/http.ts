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
