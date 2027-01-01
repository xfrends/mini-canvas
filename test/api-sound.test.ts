/** /api/v1: a voice-over and music on a design (needs ffmpeg). Piper is played by a script, the paid service by a server here. */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { readCanvas, resetCanvas } from '../src/lib/canvas.ts';
import { chatFinished, chatStarted } from '../src/lib/designs.ts';
import { listLibrary } from '../src/lib/library.ts';
import { saveMusicSettings } from '../src/lib/music.ts';
import { saveProjectVoice, saveSettings } from '../src/lib/tts.ts';
import { runTool } from '../src/lib/videos.ts';
import { fittedSeconds } from '../src/lib/voice-over.ts';
import { readSavedScript } from '../src/lib/voice-script.ts';
import { POST as makeMusic } from '../src/pages/api/v1/designs/[id]/music.ts';
import { PATCH } from '../src/pages/api/v1/designs/[id]/index.ts';
import { POST as makeVoice } from '../src/pages/api/v1/designs/[id]/voice-over.ts';
import { POST as createDesign } from '../src/pages/api/v1/designs/index.ts';
import { asMain, call, finished } from './api-helpers.ts';
import { canvasOf, text, useTempData } from './helpers.ts';

const dir = useTempData();
const said = path.join(dir, 'said.txt');
const near = (got: number, want: number, by = 0.12) => assert.ok(Math.abs(got - want) <= by, `${got}, expected about ${want}`);

// Every word is half a second of sound, with silence before (0.5 s) and after (0.8 s). "GAGAL" fails.
const sound = (words: number) => `[0]atrim=0:${words / 2},adelay=500:all=1,apad=pad_dur=0.8`;
before(() => {
  const voices = path.join(dir, 'piper', 'voices');
  mkdirSync(voices, { recursive: true });
  for (const name of ['id_ID-satu-medium', 'id_ID-dua-medium']) for (const end of ['.onnx', '.onnx.json']) writeFileSync(path.join(voices, name + end), '');
  const bin = path.join(dir, 'piper', 'piper.sh');
  writeFileSync(
    bin,
    `#!/bin/sh\nread -r text\necho "$(basename "$2"): $text" >> "${said}"\ncase "$text" in *GAGAL*) exit 1;; esac\nset -- "$4" $text\nout=$1; shift\n` +
      `exec ffmpeg -v error -y -f lavfi -i sine=f=300:d=60 -filter_complex "[0]atrim=0:$(($# * 500))ms,adelay=500:all=1,apad=pad_dur=0.8" "$out"\n`,
  );
  chmodSync(bin, 0o755);
  process.env.PIPER_DIR = path.join(dir, 'piper');
  process.env.PIPER_BIN = bin;
});

const words = (n: number) => Array.from({ length: n }, (_, i) => `kata${i + 1}`).join(' ');
const old = { src: '/api/audio/lama.m4a', duration: 3, start: 0 };

/** A design of these scene lengths that is not the one open in the app, with sound on it already. */
async function film(...durations: number[]): Promise<{ id: string; projectId: string }> {
  const { design } = (await call(createDesign, { body: { title: 'Film' } })).body;
  await resetCanvas(design.id, { ...canvasOf(...durations.map((duration) => ({ duration, elements: [text('Halo', { animIn: 'pop' })] }))), voice: canvasOf({ elements: [] }).voice });
  const canvas = await readCanvas(design.id);
  await resetCanvas(design.id, { ...canvas, voice: [{ id: 'mlama0', volume: 1, name: '', offset: 0, length: 0, duck: true, duckLevel: 0.3, fadeIn: 0, fadeOut: 0, ...old }], music: [{ id: 'mlama1', volume: 1, name: '', offset: 0, length: 0, fadeIn: 0, fadeOut: 1, loop: false, ...old }] });
  await call(createDesign, { body: { title: 'Terbuka' } });
  return design;
}
const voiceOver = async (id: string, body: object) => {
  const { status, body: answer } = await call(makeVoice, { id, body });
  assert.equal(status, 202, JSON.stringify(answer));
  assert.deepEqual([answer.job.type, answer.job.designId, answer.job.status], ['voice-over', id, 'running']);
  return finished(answer.job.id);
};
const files = () => (existsSync(path.join(dir, 'audio')) ? readdirSync(path.join(dir, 'audio')) : []);

test('a scene is as long as what is said in it, in half seconds', () => {
  assert.deepEqual([0.5, 1.9, 1.91, 2.9].map((s) => fittedSeconds(s, true)), [2.5, 2.5, 3, 3.5]);
  assert.deepEqual([0.5, 3.9, 3.91, 7.4].map((s) => fittedSeconds(s, false)), [4.5, 4.5, 5, 8]);
});

test('every recording is trimmed and starts 0.2 s into its scene', async () => {
  const { id } = await film(4, 4, 7, 4);
  const job = await voiceOver(id, { scenes: [{ slide: 4, text: words(9) }, { slide: 1, text: 'buka toko.id sekarang', say: 'buka toko dot id' }, { slide: 2, text: words(12) }] });
  assert.equal(job.status, 'done', job.error);
  const { total, scenes } = job.result;
  // 4 words = 2 s, 12 words = 6 s, 9 words = 4.5 s, each with a little silence kept at both ends.
  assert.deepEqual(scenes.map((s: { slide: number }) => s.slide), [1, 2, 4]);
  [2, 6, 4.5].forEach((seconds, i) => near(scenes[i].duration, seconds));
  assert.deepEqual(scenes.map((s: { sceneDuration: number }) => s.sceneDuration), [3, 7, 5.5]);
  assert.deepEqual(scenes.map((s: { start: number }) => s.start), [0.2, 3.2, 17.2]);
  assert.equal(total, 3 + 7 + 7 + 5.5);

  const canvas = await readCanvas(id);
  assert.deepEqual(canvas.slides.map((s) => s.duration), [3, 7, 7, 5.5], 'a scene without a text keeps its length');
  assert.deepEqual(canvas.voice.map((v) => [v.src, v.start]), scenes.map((s: { src: string; start: number }) => [s.src, s.start]), 'the old track is gone');
  let at = 0;
  const ends = canvas.slides.map((slide) => (at += slide.duration));
  [0, 1, 3].forEach((slide, i) => assert.ok(canvas.voice[i]!.start + canvas.voice[i]!.duration <= ends[slide]!));
  assert.match(readFileSync(said, 'utf8'), /satu-medium.onnx: buka toko dot id\n|dua-medium.onnx: buka toko dot id\n/);
  assert.match(canvas.voice[0]!.name, /buka toko\.id sekarang/);
  assert.equal(await readSavedScript(id), `buka toko.id sekarang\n${words(12)}\n${words(9)}`);
});

test('scenes that keep their length cut a recording that is too long', async () => {
  const { id } = await film(2, 5);
  const { result } = await voiceOver(id, { fitScenes: false, scenes: [{ slide: 1, text: words(8) }, { slide: 2, text: words(4) }] });
  const { voice, slides } = await readCanvas(id);
  assert.deepEqual(slides.map((s) => s.duration), [2, 5]);
  assert.deepEqual(voice.map((v) => [v.start, v.length]), [[0.2, 1.8], [2.2, 0]]);
  near(result.scenes[0].cut, 2.2);
  assert.ok(!('cut' in result.scenes[1]));
});

test('when one recording fails nothing changes', async () => {
  const { id } = await film(4, 4);
  const file = path.join(dir, 'canvases', `${id}.json`);
  const [canvas, sounds] = [readFileSync(file, 'utf8'), files()];
  const job = await voiceOver(id, { scenes: [{ slide: 1, text: words(3) }, { slide: 2, text: 'GAGAL' }] });
  assert.equal(job.status, 'error');
  assert.match(job.error, /^Scene 2: /);
  assert.equal(job.result, undefined);
  assert.equal(readFileSync(file, 'utf8'), canvas);
  assert.deepEqual(files(), sounds, 'the recordings that did work are not left behind');
  assert.equal((await call(PATCH, { id, body: { title: 'Bebas lagi' } })).status, 200);
});

test('what cannot be done is refused at once', async () => {
  const { id } = await film(4, 4);
  const scenes = [{ slide: 1, text: 'satu' }];
  const status = async (body: object, design = id) => (await call(makeVoice, { id: design, body })).status;
  assert.equal(await status({ scenes }, 'snope00000'), 404);
  assert.equal(await status({ scenes: [{ slide: 3, text: 'satu' }] }), 404);
  assert.equal(await status({ scenes: [...scenes, ...scenes] }), 400);
  for (const body of [{}, { scenes: [] }, { scenes: [{ slide: 1, text: ' ' }] }, { scenes, engine: 'x' }]) assert.equal(await status(body), 400);
  assert.equal(await status({ scenes, voice: 'id_ID-tiada-medium' }), 422);
  assert.equal(await status({ scenes, engine: 'api' }), 422, 'no key');
  assert.equal((await call(makeMusic, { id, body: { mood: 'calm', engine: 'api' } })).status, 422, 'no key');
  for (const body of [{}, { mood: 'x' }, { mood: 'calm', volume: 2 }]) assert.equal((await call(makeMusic, { id, body })).status, 400);

  chatStarted(id, 'claude');
  try {
    assert.equal(await status({ scenes }), 409);
    assert.equal((await call(makeMusic, { id, body: { mood: 'calm' } })).status, 409);
  } finally {
    chatFinished(id);
  }
  // While a voice-over is being made the design is taken.
  const first = await call(makeVoice, { id, body: { scenes } });
  assert.equal(await status({ scenes }), 409);
  assert.equal((await call(PATCH, { id, body: { title: 'x' } })).status, 409);
  assert.equal((await finished(first.body.job.id)).status, 'done');
});

test("the service speaks with the voice asked for, else the project's, else the general one", async () => {
  const mp3 = await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=300:d=60', '-filter_complex', sound(6), '-f', 'mp3', '-']);
  const asked: { voice: string; input: string }[] = [];
  const service = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => (asked.push(JSON.parse(body)), response.end(mp3)));
  }).listen(0, '127.0.0.1');
  after(() => service.close());
  await new Promise((resolve) => service.once('listening', resolve));
  await saveSettings({ engine: 'api', provider: 'openai', apiKey: 'sk-test', voice: 'umum', apiUrl: `http://127.0.0.1:${(service.address() as AddressInfo).port}/speech` });
  const { id, projectId } = await film(4);
  const scenes = [{ slide: 1, text: 'halo' }];
  const first = await voiceOver(id, { scenes });
  near(first.result.scenes[0].duration, 3);
  await saveProjectVoice(projectId, { voice: 'proyek' });
  await voiceOver(id, { scenes });
  await voiceOver(id, { scenes, voice: 'khusus' });
  assert.deepEqual(asked.map((a) => a.voice), ['umum', 'proyek', 'khusus']);
  const before = asked.length;
  const local = await voiceOver(id, { scenes, engine: 'local', voice: 'id_ID-dua-medium' });
  assert.equal(local.status, 'done');
  assert.equal(asked.length, before, 'nothing went to the service');
  assert.match(readFileSync(said, 'utf8'), /id_ID-dua-medium\.onnx: halo\n$/);
});

test('music is as long as the video and takes the place of the old music', async () => {
  await saveMusicSettings({ volume: 0.45 });
  const { id } = await film(3, 4.5);
  const make = async (body: object) => {
    const { status, body: answer } = await call(makeMusic, { id, body });
    assert.equal(status, 202, JSON.stringify(answer));
    const job = await finished(answer.job.id);
    assert.equal(job.status, 'done', job.error);
    return { ...job.result, canvas: await readCanvas(id) };
  };
  const plain = await make({ mood: 'calm', seed: 7 });
  near(plain.duration, 7.5, 0.05);
  assert.deepEqual([plain.total, plain.seed, plain.engine, plain.effects], [7.5, 7, 'local', null]);
  assert.deepEqual(plain.canvas.music.map((m: Record<string, unknown>) => [m.src, m.volume, m.fadeIn, m.fadeOut]), [[plain.src, 0.45, 0, 1]]);
  assert.equal(plain.canvas.voice[0].duck, true);

  const full = await make({ mood: 'upbeat', sfx: true, volume: 0.8, lowerUnderVoice: false, fadeIn: 0.5, fadeOut: 2 });
  assert.deepEqual(full.canvas.music.map((m: Record<string, unknown>) => [m.src, m.volume, m.fadeIn, m.fadeOut]), [[full.src, 0.8, 0.5, 2], [full.effects.src, 0.8, 0, 0]]);
  assert.equal(full.canvas.voice[0].duck, false);

  // The files belong to that design, not to the one that is open.
  const seen = (await asMain(() => listLibrary())).items.map((item) => item.src);
  assert.ok(!seen.includes(full.src) && !seen.includes(plain.src));
});
