/**
 * POST /api/import?project=<id>&name=<file name> -> import a PowerPoint file (body = raw .pptx) as a
 * new design in that project; responds { id, slides, notes }. `notes` says what could not be kept
 * (lib/pptx). The new design becomes the active one.
 */
import type { APIRoute } from 'astro';
import { PROJECT_ID_RE, getProjects, importDesign } from '../../lib/designs.ts';
import { json } from '../../lib/http.ts';
import { placeUpload } from '../../lib/library.ts';
import { PptxError, importPptx } from '../../lib/pptx/index.ts';

export const prerender = false;

const MAX_BYTES = 95 * 1024 * 1024;
const tooLarge = () => json({ error: 'A presentation can be up to 95 MB.' }, 413);

/** One at a time: a large presentation takes a lot of memory. */
let running = false;

export const POST: APIRoute = async ({ request, url }) => {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BYTES) return tooLarge();
  const projectId = url.searchParams.get('project') ?? '';
  if (!PROJECT_ID_RE.test(projectId) || !(await getProjects()).projects.some((p) => p.id === projectId)) return json({ error: 'Project not found.' }, 404);
  if (running) return json({ error: 'Another presentation is being imported. Try again in a moment.' }, 409);
  running = true;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length === 0) return json({ error: 'Empty file.' }, 400);
    if (bytes.length > MAX_BYTES) return tooLarge();
    const title = (url.searchParams.get('name') ?? '').replace(/\.pptx$/i, '').trim();
    const { canvas, sources, notes } = await importPptx(bytes, title);
    const design = await importDesign(projectId, title, canvas);
    if (!design) return json({ error: 'Project not found.' }, 404);
    for (const src of sources) await placeUpload(src, 'asset', false, design.id);
    return json({ id: design.id, slides: canvas.slides.length, notes }, 201);
  } catch (err) {
    if (err instanceof PptxError) return json({ error: err.message }, err.status);
    console.error('[import]', err);
    return json({ error: 'This presentation could not be read.' }, 422);
  } finally {
    running = false;
  }
};
