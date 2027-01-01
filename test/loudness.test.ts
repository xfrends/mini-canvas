/** The sound of an exported video: -14 LUFS, true peaks at most -1 dBTP (needs ffmpeg). */
import assert from 'node:assert/strict';
import { createReadStream, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { saveAudio } from '../src/lib/audio.ts';
import { canvasSchema } from '../src/lib/canvas.ts';
import { renderVideo } from '../src/lib/export-video.ts';
import { generateMusic } from '../src/lib/music.ts';
import { toolLog } from '../src/lib/videos.ts';
import { text, useTempData } from './helpers.ts';

const dir = useTempData();
/** Two small scenes of 4 s: the picture does not matter here. */
const film = (tracks: object) =>
  canvasSchema.parse({ preset: 'thumbnail', width: 320, height: 180, activeSlide: 1, slides: [1, 2].map((n) => ({ id: `s${n}`, duration: 4, elements: [text('Halo', { x: 10, y: 10, width: 200, height: 60, animIn: 'pop' })] })), ...tracks });

async function sound(source: string): Promise<{ src: string; duration: number }> {
  const file = path.join(dir, 'made.wav');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', source, '-ac', '2', file]);
  return saveAudio(Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>, 'made');
}

/** What a listener gets, measured with another filter than the one that made it. */
async function heard(tracks: object, options?: { loudness?: boolean }): Promise<{ lufs: number; peak: number; streams: string }> {
  const { file, dir: folder } = await renderVideo(film(tracks), undefined, options);
  try {
    const log = await toolLog('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-']);
    const end = log.slice(log.lastIndexOf('Summary:'));
    const streams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim().replace('\n', ' ');
    return { lufs: Number(end.match(/I:\s+(\S+) LUFS/)![1]), peak: Number(end.match(/Peak:\s+(\S+) dBFS/)![1]!.replace('inf', 'Infinity')), streams };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
const normal = ({ lufs, peak }: { lufs: number; peak: number }) => {
  assert.ok(Math.abs(lufs + 14) <= 0.7, `${lufs} LUFS`);
  assert.ok(peak <= -1, `${peak} dBTP`);
};

test('quiet and too loud sound both come out at -14 LUFS', async () => {
  // Bursts of noise stand in for speech: loud and silent in turns.
  const speech = await sound("aevalsrc='0.5*(random(0)*2-1)*gt(sin(2*PI*1.5*t),-0.3)':d=7:s=48000,lowpass=f=3000");
  const music = await generateMusic(film({}), { mood: 'upbeat', seed: 1 });
  const voice = [{ src: speech.src, duration: speech.duration, start: 0.2 }];
  const [quiet, alone, loud] = await Promise.all([
    heard({ voice: [{ ...voice[0], volume: 0.1 }] }),
    heard({ music: [{ src: music.src, volume: 0.6 }] }),
    heard({ voice: [{ ...voice[0], duck: false }], music: [1, 2].map(() => ({ src: music.src, volume: 1 })) }),
  ]);
  for (const result of [quiet, alone, loud]) normal(result);
});

test('silence and no sound at all are no problem, and it can be turned off', async () => {
  const [silent, tone] = [await sound('anullsrc=d=8'), await sound('sine=f=440:d=8,volume=-6dB')];
  const [none, hush, off] = await Promise.all([heard({}), heard({ music: [{ src: silent.src }] }), heard({ music: [{ src: tone.src, volume: 1 }] }, { loudness: false })]);
  for (const result of [none, hush]) {
    assert.equal(result.peak, -Infinity);
    assert.equal(result.streams, 'h264 aac');
  }
  assert.ok(off.lufs < -20, `left as it was: ${off.lufs} LUFS`);
});
