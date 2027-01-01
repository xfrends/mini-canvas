/** Posting to social media: the token, and what is sent to KontenRutin (a stand-in for it runs here). */
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { runAs } from '../src/lib/context.ts';
import { createProject, getActiveDesign, importDesign, openProject } from '../src/lib/designs.ts';
import { forgetToken, postStatus, startPost, submissionSchema, type PostJob } from '../src/lib/kontenrutin.ts';
import { GET, POST } from '../src/pages/api/social/index.ts';
import { GET as getPost, POST as post } from '../src/pages/api/social/posts.ts';
import { asMain, call } from './api-helpers.ts';
import { canvasOf, element, text, useTempData } from './helpers.ts';

const dir = useTempData();
const file = path.join(dir, 'kontenrutin.json');
const TOKEN = `kr_${'a'.repeat(64)}`;

interface Asked { call: string; token: string | undefined; type: string | undefined; body: Buffer }
let asked: Asked[] = [];
/** What to answer instead of the usual: [status, error message]. Used once each. */
let refuse: Record<string, [number, string][]> = {};
let posts = 0;
const PART = 1_000_000;
const ready = { caption_limit: 2200, ready: true, reason: null, images: 20 };
const ME = {
  brand: { id: 'b1', name: 'Kopi Senja', client: 'rahasia' },
  subscription: { active: true, until: null },
  platforms: [{ platform: 'instagram', label: 'Instagram', username: 'kopi', ...ready }, { platform: 'mastodon', label: 'Baru', username: 'x', ...ready }],
  accounts_url: 'https://app.example/brands/b1/integrations#social',
};
const sent = (id: string, status: string) => ({ id, status, title: 'x', error: null, scheduled_at: null, url: `https://app.example/social/${id}`, platforms: [{ platform: 'instagram', label: 'Instagram', status, url: null, error: null }] });

const service = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const name = `${request.method} ${request.url!.replace('/api/v1', '')}`;
    asked.push({ call: name, token: request.headers.authorization, type: request.headers['content-type'], body: Buffer.concat(chunks) });
    const answer = (status: number, body: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const no = Object.entries(refuse).find(([part, list]) => name.includes(part) && list.length > 0)?.[1].shift();
    if (no) return answer(no[0], { error: { code: 'x', message: no[1] } });
    if (request.headers.authorization !== `Bearer ${TOKEN}`) return answer(401, { error: { code: 'invalid_token', message: 'x' } });
    if (name === 'GET /me') return answer(200, ME);
    if (name === 'POST /posts') return answer(201, { id: `p${++posts}`, status: 'uploading', part_size: PART });
    if (name.includes('/video?size=')) return answer(201, { upload: 'u/1', part_size: PART });
    if (name.startsWith('PUT') && name.includes('/video')) return answer(200, { partNumber: Number(/part=(\d+)/.exec(name)![1]), etag: 'e' });
    if (name.endsWith('/submit')) return answer(200, sent(name.split('/')[2]!, 'publishing'));
    if (name.startsWith('GET /posts/')) return answer(200, sent(name.split('/')[2]!, 'published'));
    return answer(200, { ok: true });
  });
}).listen(0, '127.0.0.1');
await new Promise((resolve) => service.once('listening', resolve));
after(() => service.close());
process.env.KONTENRUTIN_URL = `http://127.0.0.1:${(service.address() as AddressInfo).port}/`;

const slide = () => ({ elements: [element({ type: 'rect', x: 0, y: 0, width: 1080, height: 1440, fill: '#223344' }), text('Halo')] });
const feed = { ...canvasOf(slide(), slide()), preset: 'ig-feed' as const, width: 1080, height: 1440 };
const input = (designId: string, more: object = {}) => submissionSchema.parse({ designId, captions: { instagram: 'Halo semua' }, ...more });
const calls = () => asked.map((a) => a.call);

async function finished(job: PostJob): Promise<PostJob> {
  while (job.status !== 'done' && job.status !== 'error') {
    await new Promise((resolve) => setTimeout(resolve, 20));
    job = (await postStatus('main', job.id))!;
  }
  return job;
}

await asMain(async () => {
  const { id } = await createProject('Tes');
  await importDesign(id, 'Kopi Senja', feed);
  await openProject(id);
});

beforeEach(async () => {
  refuse = {};
  await forgetToken('main');
  asked = [];
});

test('a token is tried, kept for this user only, and never sent back', async () => {
  const before = await call(GET);
  assert.deepEqual([before.status, before.body.connected, before.body.design.pictures, before.body.design.video, asked.length], [200, false, 2, false, 0]);
  assert.match(before.body.offer, /\/apps\/mini-canvas$/);

  assert.equal((await call(POST, { body: { token: 'kr_salah' } })).status, 400);
  assert.equal(asked.length, 0, 'nonsense is not sent');
  assert.match((await call(POST, { body: { token: `kr_${'b'.repeat(64)}` } })).body.error, /does not accept this token/);

  const { status, body } = await call(POST, { body: { token: ` ${TOKEN} ` } });
  assert.deepEqual([status, body.connected, body.account.brand], [200, true, { name: 'Kopi Senja' }]);
  assert.deepEqual(body.account.platforms.map((p: { platform: string }) => p.platform), ['instagram'], 'a platform without questions in the dialog is left out');
  assert.ok(!JSON.stringify(body).includes(TOKEN) && !JSON.stringify(body).includes('rahasia'));
  assert.match(readFileSync(file, 'utf8'), /kr_a/);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(await runAs('u1234567', undefined, () => postStatus('u1234567', 'k1')), null);
  await assert.rejects(startPost('u1234567', feed, 'x', input('s1')), /Connect again/);
});

test('disconnecting gives the token back; one that was revoked is forgotten, never answered with 401', async () => {
  await call(POST, { body: { token: TOKEN } });
  refuse = { '/disconnect': [[503, 'x'], [503, 'x'], [503, 'x']] };
  assert.equal((await call(POST, { body: { disconnect: true } })).status, 502);
  assert.equal((await call(GET)).body.connected, true, 'still valid there, so still kept here');
  assert.equal((await call(POST, { body: { disconnect: true } })).body.connected, false);

  await call(POST, { body: { token: TOKEN } });
  refuse = { '/me': [[401, 'x']] };
  const { status, body } = await call(GET);
  assert.deepEqual([status, body.connected], [200, false]);
  assert.match(body.notice, /has ended/);
  assert.ok(!readFileSync(file, 'utf8').includes('kr_'));
});

test('a carousel is posted: every slide in order, the captions, and how it went', async () => {
  await call(POST, { body: { token: TOKEN } });
  asked = [];
  const { id: designId } = await asMain(getActiveDesign);
  const publishAt = '2027-05-04T19:00:00+07:00';
  const { status, body } = await call(post, { body: { designId, captions: { instagram: ' Halo ', tiktok: 'Hai' }, alt: 'Cangkir', tiktok: { privacy: 'SELF_ONLY', comments: true, promotion: false }, publishAt } });
  assert.equal(status, 202);
  const job = await finished(body.job);
  assert.deepEqual([job.status, job.post?.status], ['done', 'published']);
  const id = job.post!.id;
  assert.deepEqual(calls().slice(0, 4), ['POST /posts', `PUT /posts/${id}/images/1`, `PUT /posts/${id}/images/2`, `POST /posts/${id}/submit`]);
  assert.ok(asked.every((a) => a.token === `Bearer ${TOKEN}`));
  const picture = asked[1]!;
  assert.deepEqual([picture.type, picture.body.subarray(1, 4).toString(), picture.body.readUInt32BE(16), picture.body.readUInt32BE(20)], ['image/png', 'PNG', 1080, 1440]);
  assert.deepEqual(JSON.parse(asked[3]!.body.toString()), {
    title: 'Kopi Senja', alt: 'Cangkir', captions: { instagram: 'Halo', tiktok: 'Hai' },
    options: { tiktok: { privacy_level: 'SELF_ONLY', allow_comment: true } }, publish: true, publish_at: publishAt,
  });
  assert.equal((await call(getPost, { query: `?id=${body.job.id}` })).body.job.status, 'done');
});

test('what KontenRutin refuses is told, and sent again without a second upload', async () => {
  await call(POST, { body: { token: TOKEN } });
  refuse = { '/submit': [[422, 'Akun Instagram belum terhubung.']] };
  const first = await finished(await startPost('main', feed, 'x', input('s1')));
  assert.deepEqual([first.status, first.error], ['error', 'Akun Instagram belum terhubung.']);
  asked = [];
  assert.equal((await finished(await startPost('main', { ...feed, activeSlide: 2 }, 'x', input('s1')))).status, 'done');
  assert.deepEqual(calls().filter((c) => !c.startsWith('GET')), [`POST /posts/p${posts}/submit`]);

  // An outage is tried again by itself, with the same post.
  asked = [];
  refuse = { '/submit': [[503, 'x']] };
  assert.equal((await finished(await startPost('main', feed, 'x', input('s2')))).status, 'done');
  const submits = calls().filter((c) => c.endsWith('/submit'));
  assert.deepEqual([submits.length, new Set(submits).size], [2, 1]);

  // A changed design, or an upload that is gone there, is uploaded anew.
  refuse = { '/submit': [[422, 'x'], [404, 'x']] };
  await finished(await startPost('main', feed, 'x', input('s3')));
  const before = posts;
  assert.equal((await finished(await startPost('main', feed, 'x', input('s3')))).status, 'done');
  assert.equal(posts, before + 1);
});

test('the same design is not posted twice at once, and nonsense is refused', async () => {
  await call(POST, { body: { token: TOKEN } });
  const going = await startPost('main', feed, 'x', input('s4'));
  await assert.rejects(startPost('main', feed, 'x', input('s4')), /already being posted/);
  await finished(going);
  const { id: designId } = await asMain(getActiveDesign);
  for (const body of [{ designId, captions: {} }, { designId, captions: { mastodon: 'x' } }, { designId, captions: { instagram: 'x' }, publishAt: 'besok' }]) {
    assert.equal((await call(post, { body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await call(post, { body: { designId: 's0000000', captions: { instagram: 'x' } } })).status, 404);
});

test('a video is rendered and uploaded in parts', async () => {
  await call(POST, { body: { token: TOKEN } });
  asked = [];
  const reel = { ...canvasOf({ duration: 1, elements: [element({ type: 'rect', x: 0, y: 0, width: 1080, height: 1920, fill: '#223344' })] }), preset: 'ig-reels' as const, width: 1080, height: 1920 };
  const job = await finished(await startPost('main', reel, 'Seduh', input('s5', { captions: { youtube: 'Deskripsi' }, title: 'Judul', madeForKids: false })));
  assert.equal(job.status, 'done', job.error);
  const [, begin, ...rest] = asked;
  const size = Number(/size=(\d+)/.exec(begin!.call)![1]);
  assert.deepEqual([begin!.body.length, begin!.body.subarray(4, 8).toString()], [12, 'ftyp']);
  const sentParts = rest.filter((a) => a.call.startsWith('PUT'));
  assert.equal(sentParts.reduce((sum, a) => sum + a.body.length, 0), size);
  assert.ok(sentParts[0]!.call.endsWith('/video?upload=u%2F1&part=1'));
  assert.deepEqual(JSON.parse(rest[sentParts.length]!.body.toString()), sentParts.map((_, i) => ({ partNumber: i + 1, etag: 'e' })));
  const body = JSON.parse(rest.find((a) => a.call.endsWith('/submit'))!.body.toString());
  assert.deepEqual([body.title, body.options], ['Judul', { youtube: { made_for_kids: false } }]);
});
