/** What a shared video tells people who are not signed in (lib/shared-video.ts). */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { canvasSchema, elementInputSchema, emptyCanvas, type CanvasState, type ElementInput } from '../src/lib/canvas.ts';
import { designSystemSchema } from '../src/lib/design-system.ts';
import { filesOf, playsAsVideo, sharedVideo } from '../src/lib/shared-video.ts';
import { writeTranscript } from '../src/lib/transcribe.ts';
import { dataPath } from '../src/lib/store.ts';
import { useTempData } from './helpers.ts';

useTempData();

const designSystem = designSystemSchema.parse({ name: 'Secret client', notes: 'Internal notes', colors: { background: '#F3F5F8', text: '#0F1419', primary: '#2F6BFF', secondary: '#5B6775', accent: '#FFB020' } });
function design(preset: CanvasState['preset'], elements: Partial<ElementInput>[] = [], more: Partial<CanvasState> = {}, slides = 1): CanvasState {
  const canvas = emptyCanvas(preset, designSystem);
  const made = elements.map((el, i) => ({ id: `el_${i}`, ...elementInputSchema.parse({ type: 'rect', x: 0, y: 0, width: 100, height: 100, ...el }) }));
  canvas.slides = Array.from({ length: slides }, (_, i) => ({ ...canvas.slides[0]!, id: `sl_${i}`, elements: i === 0 ? made : [] }));
  return canvasSchema.parse({ ...canvas, ...more });
}

test('a video plays, slides and single pictures do not', () => {
  assert.equal(playsAsVideo(design('thumbnail')), false);
  assert.equal(playsAsVideo(design('youtube')), false, 'one still picture is a thumbnail');
  assert.equal(playsAsVideo(design('youtube', [], {}, 2)), true);
  assert.equal(playsAsVideo(design('ig-reels', [{ animIn: 'fade' }])), true);
  assert.equal(playsAsVideo(design('thumbnail', [{ keyframes: [{ t: 1, dx: 10 }] as never }])), true);
  const deck = design('thumbnail', [], {}, 3);
  deck.slides[1]!.transition = 'fade';
  deck.slides[1]!.duration = 9;
  assert.equal(playsAsVideo(deck), false, 'a presentation with transitions stays a slideshow');
});

test('only the files of the design, and nothing about where they came from', async () => {
  const state = design(
    'ig-reels',
    [{ type: 'video', src: '/api/uploads/poster1.png', video: '/api/videos/clip1.mp4' }, { type: 'text', text: 'see /api/uploads/other.png </script>' }],
    { music: [{ src: '/api/audio/song1.m4a', name: 'My private file.mp3' }] as never, captions: { size: 40 } as never },
  );
  const file = dataPath('videos/clip1.mp4');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '');
  await writeTranscript('/api/videos/clip1.mp4', [{ text: 'Halo', start: 0, end: 1 }]);
  assert.deepEqual([...filesOf(state)].sort(), ['audio/song1.m4a', 'uploads/poster1.png', 'videos/clip1.mp4']);
  const shared = await sharedVideo(state, '/s/TOKEN');
  const [clip] = shared.state.slides[0]!.elements;
  assert.deepEqual([clip!.src, clip!.video, shared.state.music[0]!.src], ['/s/TOKEN/files/uploads/poster1.png', '/s/TOKEN/files/videos/clip1.mp4', '/s/TOKEN/files/audio/song1.m4a']);
  assert.deepEqual(shared.words['/s/TOKEN/files/videos/clip1.mp4']?.map((w) => w.text), ['Halo']);
  assert.doesNotMatch(JSON.stringify(shared), /private file|Secret client|Internal notes/);
});
