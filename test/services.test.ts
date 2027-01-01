/** Keys and other settings of the Settings page: stock photos, speech to text, music. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { Readable } from 'node:stream';
import { saveAudio } from '../src/lib/audio.ts';
import { runAs } from '../src/lib/context.ts';
import { stockProviders } from '../src/lib/images.ts';
import { musicSettingsChangeSchema, readMusicSettings, saveMusicSettings } from '../src/lib/music.ts';
import { publicServices, saveServices, stockKeys, transcribeService } from '../src/lib/service-settings.ts';
import { startTranscript, transcribeEngine, transcriptStatus } from '../src/lib/transcribe.ts';
import { GET, POST } from '../src/pages/api/services.ts';
import { call } from './api-helpers.ts';
import { useTempData } from './helpers.ts';

const dir = useTempData();
const file = path.join(dir, 'services.json');
const ENV = ['PEXELS_API_KEY', 'UNSPLASH_ACCESS_KEY', 'TRANSCRIBE_API_KEY', 'TRANSCRIBE_API_URL', 'TRANSCRIBE_API_MODEL', 'TRANSCRIBE_ENGINE'];
const forget = { pexelsKey: '', unsplashKey: '', transcribeEngine: '', transcribeKey: '', transcribeUrl: '', transcribeModel: '' } as const;
beforeEach(async () => {
  for (const name of ENV) delete process.env[name];
  process.env.WHISPER_DIR = path.join(dir, 'no-whisper');
  await saveServices(forget);
});

test('a key saved in Settings counts at once, wins over .env, and falls back to it', async () => {
  assert.deepEqual(stockProviders(), []);
  process.env.PEXELS_API_KEY = 'env-pexels-1111';
  assert.deepEqual(stockKeys(), { pexels: 'env-pexels-1111', unsplash: '' });
  const answer = await call(POST, { body: { pexelsKey: ' ui-pexels-2222 ', unsplashKey: 'ui-unsplash-3333' } });
  assert.deepEqual([answer.status, answer.body.pexels, answer.body.unsplash], [200, { from: 'settings', hint: '…2222' }, { from: 'settings', hint: '…3333' }]);
  assert.deepEqual(stockKeys(), { pexels: 'ui-pexels-2222', unsplash: 'ui-unsplash-3333' });
  // Saving something else keeps them; '' forgets one.
  await call(POST, { body: { transcribeEngine: 'api' } });
  await call(POST, { body: { pexelsKey: '' } });
  assert.deepEqual(stockKeys(), { pexels: 'env-pexels-1111', unsplash: 'ui-unsplash-3333' });
  assert.equal(publicServices().pexels.from, 'env');
});

test('a key is not sent back, and its file is for this user only', async () => {
  await call(POST, { body: { pexelsKey: 'geheim-pexels-key', transcribeKey: 'geheim-speech-key' } });
  const { body } = await call(GET);
  assert.ok(!JSON.stringify(body).includes('geheim'));
  assert.match(readFileSync(file, 'utf8'), /geheim-pexels-key/);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('only the owner may see or change them; nonsense is refused', async () => {
  const request = () => new Request('http://127.0.0.1/api/services', { method: 'POST', body: JSON.stringify({ pexelsKey: 'punya-orang-lain' }), headers: { 'content-type': 'application/json' } });
  for (const route of [GET, POST]) await assert.rejects(async () => runAs('u123', undefined, () => route({ request: request() } as never)), /Only the owner/);
  assert.equal(stockKeys().pexels, '');
  for (const body of [{ pexelsKey: 'ada spasi' }, { transcribeKey: 'baris\nbaru' }, { transcribeUrl: 'ftp://x' }, { transcribeEngine: 'x' }]) assert.equal((await call(POST, { body })).status, 400, JSON.stringify(body));
});

test('a key for speech to text only goes to the service it was given for', async () => {
  process.env.TRANSCRIBE_API_KEY = 'env-key';
  process.env.TRANSCRIBE_API_URL = 'https://env.example/transcribe';
  process.env.TRANSCRIBE_API_MODEL = 'env-model';
  assert.deepEqual(transcribeService(), { key: 'env-key', url: 'https://env.example/transcribe', model: 'env-model' });
  await saveServices({ transcribeUrl: 'https://ui.example/transcribe' });
  assert.equal(transcribeService().url, 'https://env.example/transcribe', 'the key of .env stays with its address');
  await saveServices({ transcribeKey: 'ui-key' });
  assert.deepEqual(transcribeService(), { key: 'ui-key', url: 'https://ui.example/transcribe', model: 'whisper-1' });
  await saveServices({ transcribeUrl: 'https://other.example/transcribe' });
  assert.equal(transcribeService().key, 'env-key', 'another address forgets the key');
});

test('which engine is used', async () => {
  assert.equal(await transcribeEngine(), null);
  process.env.TRANSCRIBE_API_KEY = 'env-key';
  assert.equal(await transcribeEngine(), 'api');
  await saveServices({ transcribeEngine: 'local' });
  assert.equal(await transcribeEngine(), null, 'chosen, but not installed');
  process.env.TRANSCRIBE_ENGINE = 'local';
  await saveServices({ transcribeEngine: 'api' });
  assert.equal(await transcribeEngine(), 'api');
});

test('a recording is transcribed by the service set in Settings', async () => {
  const asked: { key: string | undefined; model: boolean }[] = [];
  const service = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      asked.push({ key: request.headers.authorization, model: Buffer.concat(chunks).includes('model-saya') });
      response.setHeader('content-type', 'application/json').end(JSON.stringify({ language: 'id', words: [{ word: 'Halo', start: 0.1, end: 0.5 }, { word: 'dunia', start: 0.6, end: 1 }] }));
    });
  }).listen(0, '127.0.0.1');
  after(() => service.close());
  await new Promise((resolve) => service.once('listening', resolve));
  await saveServices({ transcribeEngine: 'api', transcribeKey: 'ui-key', transcribeModel: 'model-saya', transcribeUrl: `http://127.0.0.1:${(service.address() as AddressInfo).port}/v1` });
  const wav = path.join(dir, 'a.wav');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=2', wav]);
  const { src } = await saveAudio(Readable.toWeb(createReadStream(wav)) as ReadableStream<Uint8Array>, 'a');
  await startTranscript(src);
  let status = await transcriptStatus(src, true);
  while (status.status === 'running') {
    await new Promise((resolve) => setTimeout(resolve, 50));
    status = await transcriptStatus(src, true);
  }
  assert.equal(status.status, 'done', status.error);
  assert.deepEqual(status.transcript!.words.map((word) => word.text), ['Halo', 'dunia']);
  assert.deepEqual(asked, [{ key: 'Bearer ui-key', model: true }]);
});

test('saving one music setting keeps the others, also the key', async () => {
  const change = async (body: object) => {
    await saveMusicSettings(musicSettingsChangeSchema.parse(body));
    return readMusicSettings();
  };
  await change({ engine: 'api', apiKey: 'kunci-1234', style: 'gamelan' });
  const after = await change({ mood: 'calm' });
  assert.deepEqual([after.mood, after.engine, after.apiKey, after.style], ['calm', 'api', 'kunci-1234', 'gamelan']);
  assert.equal((await change({ provider: 'stability' })).apiKey, '', 'a key is not carried over to another service');
  await change({ engine: 'local', mood: 'motion', style: '' });
});
