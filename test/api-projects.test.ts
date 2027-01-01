/** /api/v1: projects, and the designs and pictures in them. */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { MAIN_USER } from '../src/lib/context.ts';
import { activeDesignOf, chatFinished, chatStarted, readDesignCanvas, switchDesign } from '../src/lib/designs.ts';
import { listLibrary } from '../src/lib/library.ts';
import { DELETE, GET as getDesign, PATCH } from '../src/pages/api/v1/designs/[id]/index.ts';
import { POST as duplicate } from '../src/pages/api/v1/designs/[id]/duplicate.ts';
import { GET as listDesigns, POST as createDesign } from '../src/pages/api/v1/designs/index.ts';
import { POST as importImage } from '../src/pages/api/v1/images/import.ts';
import { POST as drawImage } from '../src/pages/api/v1/images/svg.ts';
import { GET as listProjects, POST as ensureProject } from '../src/pages/api/v1/projects.ts';
import { POST as upload } from '../src/pages/api/v1/uploads.ts';
import { asMain, call } from './api-helpers.ts';
import { useTempData } from './helpers.ts';

const dir = useTempData();
const project = async (name: string): Promise<string> => (await call(ensureProject, { body: { name } })).body.project.id;
const design = async (body: object) => (await call(createDesign, { body })).body.design;
const count = async () => (await call(listDesigns)).body.designs.length as number;
const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

test('asked for twice, even at the same moment, a project is made once', async () => {
  const names = ['Toko Kopi', ' toko kopi ', 'TOKO KOPI', 'Toko  Kopi', 'toko Kopi'];
  const answers = await Promise.all(names.map((name) => call(ensureProject, { body: { name } })));
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 200, 200, 200, 201]);
  assert.equal(new Set(answers.map((a) => a.body.project.id)).size, 1);
  const made = answers.find((a) => a.status === 201)!;
  assert.deepEqual(made.body, { project: { id: made.body.project.id, name: 'Toko Kopi' }, created: true });

  const again = await call(ensureProject, { body: { name: 'toko kopi' } });
  assert.deepEqual([again.status, again.body], [200, { project: made.body.project, created: false }]);

  const { projects } = (await call(listProjects)).body;
  const listed = projects.filter((p: { name: string }) => p.name === 'Toko Kopi');
  assert.equal(listed.length, 1);
  assert.deepEqual(Object.keys(listed[0]), ['id', 'name', 'designs', 'createdAt', 'updatedAt']);
  assert.equal(listed[0].designs, 0);
  for (const name of ['', '   ', 'x'.repeat(61), undefined]) assert.equal((await call(ensureProject, { body: { name } })).status, 400);
});

test('a design goes into the project that is named, whatever is open', async () => {
  const [a, b] = [await project('A'), await project('B')];
  const open = await design({ title: 'Terbuka', projectId: a });
  await asMain(() => switchDesign(open.id));
  const made = await design({ title: 'Di B', projectId: b });
  assert.equal(made.projectId, b);
  assert.equal((await call(getDesign, { id: made.id })).body.design.projectId, b);

  // Without a project: that of the design that is open, as it always was.
  await asMain(() => switchDesign(open.id));
  assert.equal((await design({ title: 'Di A' })).projectId, a);
  assert.ok((await call(listDesigns)).body.designs.every((d: { projectId: string }) => d.projectId));

  const before = await count();
  for (const projectId of ['pnope000000', '', '../x']) assert.equal((await call(createDesign, { body: { title: 'x', projectId } })).status, 404);
  assert.equal(await count(), before, 'nothing was made');
});

test('renaming, moving and copying', async () => {
  const [a, b] = [await project('Asal'), await project('Tujuan')];
  const { id } = await design({ title: 'Satu', preset: 'ig-feed', projectId: a });
  const other = await design({ title: 'Lain', projectId: await project('Lain') });
  const openNow = () => activeDesignOf(MAIN_USER);

  const moved = await call(PATCH, { id, body: { title: '  Dua ', projectId: b } });
  assert.deepEqual([moved.status, moved.body.design.title, moved.body.design.projectId], [200, 'Dua', b]);
  // Both or neither.
  assert.equal((await call(PATCH, { id, body: { title: 'Tiga', projectId: 'pnope000000' } })).status, 404);
  assert.equal((await call(getDesign, { id })).body.design.title, 'Dua');
  assert.equal((await call(PATCH, { id, body: {} })).status, 400);
  assert.equal((await call(PATCH, { id: 'snope00000', body: { title: 'x' } })).status, 404);

  const copy = await call(duplicate, { id, body: {} });
  assert.deepEqual([copy.status, copy.body.design.title, copy.body.design.projectId, copy.body.canvas.preset], [201, 'Dua (copy)', b, 'ig-feed']);
  const elsewhere = await call(duplicate, { id, body: { title: 'Salinan', projectId: a } });
  assert.deepEqual([elsewhere.body.design.title, elsewhere.body.design.projectId], ['Salinan', a]);
  const slides = async (design: string) => (await asMain(() => readDesignCanvas(design)))!.slides;
  assert.deepEqual(await slides(elsewhere.body.design.id), await slides(id));
  assert.equal(await openNow(), other.id, 'the design that is open stays open');

  const before = await count();
  assert.equal((await call(duplicate, { id, body: { projectId: 'pnope000000' } })).status, 404);
  assert.equal((await call(duplicate, { id: 'snope00000', body: {} })).status, 404);
  assert.equal(await count(), before);

  // Moving the open design leaves no empty design behind, and keeps it open.
  await asMain(() => switchDesign(id));
  const left = await project('Ditinggal');
  await call(PATCH, { id, body: { projectId: left } });
  await call(PATCH, { id, body: { projectId: b } });
  assert.equal((await call(listProjects)).body.projects.find((p: { id: string }) => p.id === left).designs, 0);
  assert.equal(await openNow(), id);

  chatStarted(id, 'claude');
  try {
    for (const [route, body] of [[PATCH, { title: 'x' }], [duplicate, {}], [DELETE, {}]] as const) assert.equal((await call(route, { id, body })).status, 409);
  } finally {
    chatFinished(id);
  }
});

test('a picture given to a project is not seen in another', async () => {
  const [a, b] = [await project('Gambar A'), await project('Gambar B')];
  const [inA, alsoA, inB] = [await design({ projectId: a }), await design({ projectId: a }), await design({ projectId: b })];
  const seenIn = async (id: string) => {
    await asMain(() => switchDesign(id));
    return (await asMain(() => listLibrary())).items;
  };
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#f00"/></svg>';
  const sent = await call(upload, { query: `?project=${a}`, body: PNG });
  const drawn = await call(drawImage, { body: { svg, width: 20, projectId: a } });
  assert.deepEqual([sent.status, drawn.status], [201, 201]);
  for (const { src } of [sent.body, drawn.body]) {
    for (const id of [inA.id, alsoA.id]) assert.deepEqual((await seenIn(id)).filter((item) => item.src === src).map((item) => [item.folder, item.shared]), [['asset', true]]);
    assert.ok(!(await seenIn(inB.id)).some((item) => item.src === src));
  }
  // Without a project: seen everywhere, as it always was.
  const free = await call(upload, { body: PNG });
  for (const id of [inA.id, inB.id]) assert.ok((await seenIn(id)).some((item) => item.src === free.body.src));

  const files = () => readdirSync(path.join(dir, 'uploads')).length;
  const before = files();
  assert.equal((await call(upload, { query: '?project=pnope000000', body: PNG })).status, 404);
  assert.equal((await call(upload, { query: '?project=', body: PNG })).status, 404);
  assert.equal((await call(drawImage, { body: { svg, projectId: 'pnope000000' } })).status, 404);
  assert.equal((await call(importImage, { body: { url: 'https://example.com/a.png', projectId: 'pnope000000' } })).status, 404);
  assert.equal(files(), before, 'nothing was stored');
});
