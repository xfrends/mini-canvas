/** A design all the way to an MP4 file (needs ffmpeg). */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { test } from 'node:test';
import { renderVideo } from '../src/lib/export-video.ts';
import { canvasOf, element, text, useTempData } from './helpers.ts';

useTempData();

test('a design becomes an MP4 of its size and length', async () => {
  const card = { type: 'rect', fill: '#2F6BFF', match: 'card' } as const;
  const state = canvasOf(
    { duration: 1, elements: [element({ ...card, x: 100, y: 100, width: 600, height: 300 }), text('Halo', { animIn: 'letters', animDuration: 0.4 })] },
    { duration: 1, transition: 'morph', elements: [element({ ...card, x: 900, y: 400, width: 800, height: 500 })] },
    { duration: 1, transition: 'fade', camera: [{ t: 0 }, { t: 1, zoom: 1.2 }], elements: [element({ type: 'circle', width: 300, height: 300, animIn: 'pixels', animDuration: 0.5 })] },
  );
  const { file, dir } = await renderVideo(state);
  try {
    const { streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,duration', '-of', 'json', file], { encoding: 'utf8' })) as { streams: Record<string, string | number>[] };
    const video = streams.find((stream) => stream.width)!;
    assert.deepEqual([video.codec_name, video.width, video.height], ['h264', 1920, 1080]);
    assert.ok(Math.abs(Number(video.duration) - 3) < 0.05, `${video.duration} s`);

    // The card has arrived at the end of the morph: its color is in the middle of its new box.
    const color = (at: number, x: number, y: number) => [...execFileSync('ffmpeg', ['-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', `crop=2:2:${x}:${y},format=rgb24`, '-f', 'rawvideo', '-'])].slice(0, 3);
    const [r, , b] = color(1.8, 1300, 650);
    assert.ok(b! > 200 && r! < 100, `blue at its new place: ${color(1.8, 1300, 650)}`);
    assert.ok(color(1.8, 200, 350).every((v) => v > 240), 'and gone from the old one');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
