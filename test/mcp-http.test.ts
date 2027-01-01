/** The MCP server for other apps (/api/v1/mcp). Needs ffmpeg. */
import assert from 'node:assert/strict';
import { chmodSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { resetCanvas } from '../src/lib/canvas.ts';
import { isChatRunning, switchDesign } from '../src/lib/designs.ts';
import { listLibrary } from '../src/lib/library.ts';
import { toolLog } from '../src/lib/videos.ts';
import { exportFile } from '../src/lib/video-jobs.ts';
import { POST as mcp } from '../src/pages/api/v1/mcp.ts';
import { POST as ensureProject } from '../src/pages/api/v1/projects.ts';
import { asMain, call } from './api-helpers.ts';
import { canvasOf, text, useTempData } from './helpers.ts';

const dir = useTempData();

async function send(method: string, params: object = {}): Promise<any> {
  const url = new URL('http://127.0.0.1:4321/api/v1/mcp');
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const request = new Request(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const response = (await asMain(async () => mcp({ request, url } as never))) as Response;
  return ((await response.json()) as { result: any }).result;
}
/** The answer of a tool. */
async function use(name: string, args: object = {}): Promise<any> {
  const result = await send('tools/call', { name, arguments: args });
  assert.ok(!result.isError, result.content[0].text);
  return JSON.parse(result.content[0].text);
}
/** What a tool says when it refuses. */
async function refused(name: string, args: object): Promise<string> {
  const result = await send('tools/call', { name, arguments: args });
  assert.equal(result.isError, true, `${name} ${JSON.stringify(args).slice(0, 100)} was not refused`);
  return result.content[0].text;
}
const ended = async (jobId: string) => {
  for (;;) {
    const job = await use('get_status', { jobId, waitSeconds: 1 });
    if (job.status !== 'running') return job;
  }
};
const project = async (name: string): Promise<string> => (await call(ensureProject, { body: { name } })).body.project.id;
const design = async (projectId?: string): Promise<string> => (await use('create_design', { title: 'Film', projectId })).design.id;
const seenIn = async (id: string) => {
  await asMain(() => switchDesign(id));
  return (await asMain(() => listLibrary())).items;
};
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#f00"/></svg>';

test('the tools; projects and designs are not changed from here', async () => {
  const { tools } = await send('tools/list');
  assert.deepEqual(
    tools.map((tool: { name: string }) => tool.name).sort(),
    ['add_music', 'add_voice_over', 'cancel_job', 'create_design', 'draw_svg', 'export', 'generate', 'get_status', 'import_image', 'list_agents', 'list_designs', 'list_projects', 'search_images', 'upload_image', 'upload_media'],
  );
  assert.ok((await use('list_agents')).some((agent: { id: string }) => agent.id === 'claude'));
});

test('pictures go into the project that is named and no other', async () => {
  const [a, b] = [await project('A'), await project('B')];
  const [inA, inB] = [await design(a), await design(b)];
  const sent = await use('upload_image', { data: `data:image/png;base64,${PNG}`, projectId: a });
  const drawn = await use('draw_svg', { svg: SVG, width: 40, projectId: a });
  assert.deepEqual([drawn.width, drawn.height], [40, 40]);
  const free = await use('upload_image', { data: PNG });
  const [itemsA, itemsB] = [await seenIn(inA), await seenIn(inB)].map((items) => items.map((item) => item.src));
  for (const { src } of [sent, drawn]) assert.deepEqual([itemsA!.includes(src), itemsB!.includes(src)], [true, false]);
  assert.ok(itemsA!.includes(free.src) && itemsB!.includes(free.src));

  const files = () => readdirSync(path.join(dir, 'uploads')).length;
  const before = files();
  assert.equal(await refused('upload_image', { data: PNG, projectId: 'pnope000000' }), 'Project not found.');
  assert.equal(await refused('draw_svg', { svg: SVG, projectId: 'pnope000000' }), 'Project not found.');
  assert.equal(await refused('import_image', { url: 'https://example.com/a.png', projectId: 'pnope000000' }), 'Project not found.');
  assert.match(await refused('upload_image', { data: 'bukan base64!' }), /base64/);
  assert.match(await refused('upload_image', { data: Buffer.from('teks').toString('base64') }), /Unsupported format/);
  assert.match(await refused('upload_image', { data: Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64') }), /10 MB/);
  // The server's own network stays out of reach, in words and not as an "internal error".
  assert.doesNotMatch(await refused('import_image', { url: 'http://127.0.0.1:4321/x.png' }), /Internal error/);
  assert.equal(files(), before, 'nothing was stored');
});

test('stock search says so when it is not set up', async () => {
  delete process.env.PEXELS_API_KEY;
  delete process.env.UNSPLASH_ACCESS_KEY;
  assert.match(await refused('search_images', { query: 'coffee' }), /Settings, under Stock photos/);
});

test('clips and sound go to the design that is named', async () => {
  const made = (name: string, ...args: string[]) => {
    const file = path.join(dir, name);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', ...args, file]);
    return execFileSync('base64', ['-w0', file], { encoding: 'utf8', maxBuffer: 1e8 });
  };
  const sound = made('a.mp3', '-i', 'sine=d=2');
  const clip = made('a.mp4', '-i', 'testsrc=s=160x90:d=1');
  const id = await design();
  const other = await design();
  const audio = await use('upload_media', { designId: id, kind: 'audio', data: sound, name: 'musik.mp3' });
  const video = await use('upload_media', { designId: id, kind: 'video', data: clip, name: 'klip.mp4' });
  const shared = await use('upload_media', { designId: id, kind: 'video', data: clip, folder: 'reference', shared: true });
  assert.deepEqual([audio.folder, video.folder, video.width, shared.folder], ['asset', 'raw', 160, 'reference']);
  const srcs = (items: { src: string; video?: unknown }[]) => JSON.stringify(items);
  const [own, others] = [srcs(await seenIn(id)), srcs(await seenIn(other))];
  for (const src of [audio.src, video.video]) assert.deepEqual([own.includes(src), others.includes(src)], [true, false]);
  assert.ok(others.includes(shared.video));

  assert.equal(await refused('upload_media', { designId: 'snope00000', kind: 'audio', data: sound }), 'Design not found.');
  assert.doesNotMatch(await refused('upload_media', { designId: id, kind: 'audio', data: PNG }), /Internal error/);
  assert.match(await refused('upload_media', { designId: id, kind: 'video', data: Buffer.alloc(25 * 1024 * 1024 + 1).toString('base64') }), /At most 25 MB.*\/api\/v1\/videos\?design=/);
});

test('an mp4 is brought to -14 LUFS unless loudness is false', async () => {
  const id = await design();
  const tone = path.join(dir, 'tone.wav');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=4,volume=-6dB', tone]);
  const sound = await use('upload_media', { designId: id, kind: 'audio', data: execFileSync('base64', ['-w0', tone], { encoding: 'utf8', maxBuffer: 1e8 }) });
  const canvas = canvasOf({ duration: 4, elements: [text('Halo')] });
  await resetCanvas(id, { ...canvas, music: [{ id: 'mlama0', src: sound.src, duration: 4, volume: 1, name: '', start: 0, offset: 0, length: 0, fadeIn: 0, fadeOut: 0, loop: false }] as never });
  const lufs = async (options: object) => {
    const job = await ended((await use('export', { designId: id, format: 'mp4', ...options })).id);
    assert.equal(job.status, 'done', job.error);
    const mp4 = path.join(dir, `${job.id}.mp4`);
    writeFileSync(mp4, Buffer.from(await (await exportFile(job.id))!.arrayBuffer()));
    const log = await toolLog('ffmpeg', ['-hide_banner', '-nostats', '-i', mp4, '-af', 'ebur128', '-f', 'null', '-']);
    return Number(log.slice(log.lastIndexOf('Summary:')).match(/I:\s+(\S+) LUFS/)![1]);
  };
  const [normal, mixed] = [await lufs({}), await lufs({ loudness: false })];
  assert.ok(Math.abs(normal + 14) <= 0.7, `${normal} LUFS`);
  assert.ok(mixed < -20, `${mixed} LUFS`);
});

test('a running generate can be stopped', { skip: process.platform === 'win32' }, async () => {
  const bin = path.join(dir, 'bin');
  execFileSync('mkdir', ['-p', bin]);
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\ncase "$*" in *--version*) echo 1.0.0; exit 0;; esac\nexec sleep 30\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  process.env.PATH = `${bin}:${process.env.PATH}`;
  const id = await design();
  const job = await use('generate', { designId: id, message: 'Buat poster', agent: 'claude' });
  assert.equal(job.status, 'running');
  assert.deepEqual(await use('cancel_job', { jobId: job.id }), { canceled: job.id });
  assert.equal((await ended(job.id)).status, 'canceled');
  assert.equal(isChatRunning(id), false);
  assert.match(await refused('cancel_job', { jobId: 'cnope' }), /No such job/);
});
