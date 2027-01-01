/** Calls the endpoints of /api/v1 the way the server does: as the main user, on the design they have open. */
import type { APIRoute } from 'astro';
import { MAIN_USER, runAs } from '../src/lib/context.ts';
import { activeDesignOf } from '../src/lib/designs.ts';
import { GET as getJob } from '../src/pages/api/v1/jobs/[id]/index.ts';

const ORIGIN = 'http://127.0.0.1:4321';

export const asMain = async <T>(task: () => Promise<T>): Promise<T> => runAs(MAIN_USER, await activeDesignOf(MAIN_USER), task);

/** `body`: bytes are sent as they are, anything else as JSON. */
export async function call(route: APIRoute, { id, query = '', body }: { id?: string; query?: string; body?: unknown } = {}) {
  const url = new URL(`${ORIGIN}/api/v1/test${query}`);
  const raw = body instanceof Uint8Array;
  const request = new Request(url, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { body: raw ? (body as BodyInit) : JSON.stringify(body), headers: { 'content-type': raw ? 'application/octet-stream' : 'application/json' } }),
  });
  const response = (await asMain(async () => route({ request, url, params: { id } } as never))) as Response;
  return { status: response.status, body: (await response.json()) as any };
}

/** Wait for a job to end; returns it. */
export async function finished(id: string): Promise<any> {
  for (;;) {
    const { body } = await call(getJob, { id });
    if (body.job.status !== 'running') return body.job;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
