/** The music generator: exactly as long as the video, repeatable, and on time with what moves. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cuesOf, gesturesOf } from '../src/lib/cues.ts';
import { renderMusic } from '../src/lib/music/compose.ts';
import type { Bus } from '../src/lib/music/dsp.ts';
import { loudness, wavOf } from '../src/lib/music/master.ts';
import { renderMotion } from '../src/lib/music/motion.ts';
import { renderSfx } from '../src/lib/music/sfx.ts';
import { canvasOf, element, text } from './helpers.ts';

const RATE = 48000;
const same = (a: Bus, b: Bus) => wavOf(a).equals(wavOf(b));
const peak = (bus: Bus) => bus.left.reduce((top, v, i) => Math.max(top, Math.abs(v), Math.abs(bus.right[i]!)), 0);

const film = canvasOf(
  { duration: 4, elements: [text('satu dua tiga', { animIn: 'words', animStart: 0.5, animDuration: 0.75 }), text('a', { animIn: 'pop', animStart: 2 }), element({ type: 'rect', keyframes: [{ t: 2.5 }, { t: 3 }, { t: 3.1, scale: 0.8 }, { t: 3.25, scale: 1 }] as never })] },
  { duration: 5, transition: 'fade', elements: [], camera: [{ t: 1 }, { t: 1.3, zoom: 2, ease: 'out' }, { t: 3, zoom: 2 }, { t: 3.5, zoom: 1 }] },
);

test('what happens on the canvas, and when', () => {
  assert.deepEqual(
    cuesOf(film).map((cue) => [cue.kind, Math.round(cue.t * 100) / 100]),
    [['type', 0.5], ['type', 0.75], ['type', 1], ['pop', 2], ['click', 3.1], ['scene', 4.25], ['punch', 5.15]],
  );
});

test('music is as long as the scenes, loud enough and not clipped', async () => {
  for (const scenes of [[2], [0.5, 0.5, 1.5], [3, 4, 5.5]]) {
    const { sound } = await renderMusic({ scenes, mood: 'product', seed: 1 });
    assert.equal(sound.length, Math.ceil(scenes.reduce((a, b) => a + b) * RATE));
    assert.ok(peak(sound) <= 0.8415, `peak ${peak(sound)}`);
    assert.ok(Math.abs((await loudness(sound)) + 15) < 1.5, 'about -15 LUFS');
  }
});

test('the same seed gives the same music', async () => {
  const make = async (seed: number) => (await renderMusic({ scenes: [3, 3], mood: 'calm', seed })).sound;
  const [a, b, c] = [await make(5), await make(5), await make(6)];
  assert.ok(same(a, b));
  assert.ok(!same(a, c));
});

test('motion: the movements are the music', async () => {
  const request = { gestures: gesturesOf(film), scenes: [4, 5], seed: 3 };
  const { sound } = await renderMotion(request);
  assert.equal(sound.length, 9 * RATE);
  assert.ok(same(sound, (await renderMotion(request)).sound), 'repeatable');
  assert.ok(!same(sound, (await renderMotion({ ...request, gestures: request.gestures.slice(0, 2) })).sound), 'other movements, other music');
});

test('a sound effect starts within a frame of its moment', async () => {
  for (const cue of cuesOf(film).filter((c) => c.kind !== 'scene')) {
    const { sound } = (await renderSfx([cue], 9, 3))!;
    const first = sound.left.findIndex((v) => Math.abs(v) > 1e-3) / RATE;
    assert.ok(Math.abs(first - cue.t) < 1 / 30, `${cue.kind}: ${first} for ${cue.t}`);
  }
});
