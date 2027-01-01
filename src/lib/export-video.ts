/**
 * Export a design as a video (MP4, H.264 + AAC), rendered with ffmpeg.
 *
 * Every slide is one scene, on screen for its `duration` and brought in with its `transition`.
 * A scene is built from layers in the canvas's own stacking order: runs of ordinary elements are
 * drawn once as transparent pictures (by the slide renderer, so they look as on the canvas), and
 * each video element plays its clip between them, cropped to its box the way an image is. Clip
 * sound is mixed in unless the element is muted; a clip shorter than its scene holds its last
 * frame.
 *
 * Elements with an animation (scripts/animation.ts): one that is only on screen for a while
 * without moving is still drawn once and switched on and off by ffmpeg; one that moves or fades
 * is drawn frame by frame by the same renderer and piped to ffmpeg as raw pictures (frames in
 * which nothing changes are drawn only once).
 *
 * A scene with a camera (`camera` keyframes on the slide) is seen through it: zoomed and moved as
 * one picture. Without video clips the scene is drawn frame by frame through the camera, so it
 * stays sharp at any zoom; with clips, the finished picture of the scene is enlarged by ffmpeg.
 * Pinned elements and subtitles are laid over the camera's picture and do not move with it.
 *
 * Subtitles (the canvas's `captions`) are made from the transcripts of the clips and of the
 * voice-over, and laid over each scene as such timed elements. Background music (`music`) and the voice-over (`voice`) are mixed
 * into the finished video.
 *
 * The sound of the whole video is brought to one loudness (-14 LUFS, as the video platforms play it)
 * with ffmpeg's loudnorm in two passes: measured first, then corrected (`loudness` in VideoOptions).
 *
 * Scene files carry uncompressed sound, which is encoded once at the very end: joining many
 * short scenes then leaves no gaps or clicks at the cuts.
 *
 * Each scene is rendered to its own file, then the files are joined: with plain cuts when no
 * scene has a transition (no second encode), otherwise through one filter graph that crossfades
 * or slides where asked. A scene followed by a transition is rendered a little longer, so the
 * transition overlaps that tail and every scene still starts at the sum of the durations before it.
 * A `morph` transition is part of the new scene itself (scripts/morph.ts) and joined as a cut.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Writable } from 'node:stream';
import { cameraTrack, hasCamera, isAnimated, isTimedStill, timeWindow, type Ease, type Resolved } from '../scripts/animation.ts';
import { shownSlide } from '../scripts/morph.ts';
import { captionElements, type Word } from '../scripts/captions.ts';
import { DUCK_LEVEL, DUCK_RAMP_SECONDS, musicSpan } from '../scripts/audio-mix.ts';
import { audioFileOf, audioSeconds } from './audio.ts';
import { BASE_EFFECTS, TRANSITION_SECONDS, type CanvasState } from './canvas.ts';
import { createMotionRenderer, createTextMeasure, renderLayerPng, slideBackgroundHex } from './render-png.ts';
import { readTranscript } from './transcribe.ts';
import { VideoError, ffmpegBin, runTool, toolLog, videoFileOf, videoInfo } from './videos.ts';

type Slide = CanvasState['slides'][number];
type Element = Slide['elements'][number];

const FPS = 30;
/** Longest video that can be exported, in seconds. */
export const MAX_EXPORT_SECONDS = 15 * 60;

/** Total length of the design as a video, in seconds. */
export const videoLength = (state: CanvasState) => state.slides.reduce((sum, slide) => sum + slide.duration, 0);

/**
 * The transition laid over a slide and the one before it (the first slide never has one). A `morph`
 * is drawn within the new scene (scripts/morph.ts), so the files are simply cut together.
 */
const transitionInto = (state: CanvasState, index: number) =>
  index > 0 && !['none', 'morph'].includes(state.slides[index]!.transition) ? state.slides[index]!.transition : null;

/** H.264 needs even dimensions; an odd canvas loses its last row/column of pixels. */
const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

const seconds = (n: number) => n.toFixed(3);

type Layer =
  | { kind: 'still'; elements: Element[] }
  /** Drawn once, shown only from `from` until `until` (seconds of the scene). */
  | { kind: 'timed'; elements: Element[]; from: number; until: number }
  /** Drawn frame by frame; with `camera`, through the slide's camera. */
  | { kind: 'motion'; elements: Element[]; camera?: boolean }
  | { kind: 'clip'; element: Element; file: string; hasAudio: boolean }
  /** Everything below this point is seen through the slide's camera. `soft`: it has no edges to keep sharp. */
  | { kind: 'camera'; soft?: boolean };

/** More layers than this in one run of elements and the run is drawn the simple way. */
const MAX_RUN_LAYERS = 24;

/**
 * A run of ordinary elements as layers, in stacking order: neighbors that can be drawn together
 * share a layer (stills; timed elements with the same time window; moving elements).
 */
function splitRun(elements: Element[]): Layer[] {
  const layers: Layer[] = [];
  for (const element of elements) {
    const last = layers.at(-1);
    if (!isAnimated(element)) {
      if (last?.kind === 'still') last.elements.push(element);
      else layers.push({ kind: 'still', elements: [element] });
    } else if (isTimedStill(element)) {
      const { from, until } = timeWindow(element);
      if (last?.kind === 'timed' && last.from === from && last.until === until) last.elements.push(element);
      else layers.push({ kind: 'timed', elements: [element], from, until });
    } else if (last?.kind === 'motion') {
      last.elements.push(element);
    } else {
      layers.push({ kind: 'motion', elements: [element] });
    }
  }
  if (layers.length <= MAX_RUN_LAYERS) return layers;

  // Too interleaved: everything from the first to the last animated element is drawn per frame.
  const first = elements.findIndex(isAnimated);
  const last = elements.findLastIndex(isAnimated);
  const simple: Layer[] = [];
  if (first > 0) simple.push({ kind: 'still', elements: elements.slice(0, first) });
  simple.push({ kind: 'motion', elements: elements.slice(first, last + 1) });
  if (last < elements.length - 1) simple.push({ kind: 'still', elements: elements.slice(last + 1) });
  return simple;
}

/** Elements as layers, bottom to top: each playable clip on its own, the rest in runs. */
async function stack(elements: Element[]): Promise<Layer[]> {
  const layers: Layer[] = [];
  let run: Element[] = [];
  const closeRun = () => {
    if (run.length > 0) layers.push(...splitRun(run));
    run = [];
  };
  for (const element of elements) {
    const file = element.type === 'video' && element.video ? await videoFileOf(element.video) : null;
    if (file) {
      closeRun();
      const info = await videoInfo(element.video);
      layers.push({ kind: 'clip', element, file, hasAudio: Boolean(info?.hasAudio) });
      continue;
    }
    // Ordinary elements, and a video element whose clip is gone (it stays as its poster).
    run.push(element);
  }
  closeRun();
  return layers;
}

/**
 * How many elements at the bottom of the stack are the background and finishing layers (backdrop,
 * glow, shadow) that do not move, with nothing else between them; 0 if that run holds no picture.
 * A layer that is only switched on and off with its element (canvas.ts effectTiming) still counts.
 */
function softBase(elements: Element[], state: CanvasState): number {
  const background = (el: Element) => el.type === 'rect' && el.x <= 0 && el.y <= 0 && el.x + el.width >= state.width && el.y + el.height >= state.height;
  let count = 0;
  const still = (el: Element) => !isAnimated(el) || isTimedStill(el);
  while (count < elements.length && still(elements[count]!) && (background(elements[count]!) || BASE_EFFECTS.includes(elements[count]!.effect))) count++;
  return elements.slice(0, count).some((el) => el.effect) ? count : 0;
}

/**
 * A slide as layers, bottom to top. With a camera: what the camera moves first, then the pinned
 * elements over its picture. Subtitles lie over everything, clips included.
 */
async function layersOf(state: CanvasState, slide: Slide, captions: Element[]): Promise<Layer[]> {
  const camera = hasCamera(slide.camera);
  const moved = camera ? slide.elements.filter((el) => !el.pinned) : slide.elements;
  let layers = await stack(moved);
  if (camera) {
    // No clips: the whole picture is vector, so it is drawn through the camera and stays sharp.
    if (!layers.some((layer) => layer.kind === 'clip')) {
      // Except the soft finishing layers at the bottom (lib/effects.ts): a picture costs ten times
      // a vector shape to draw, and these have no edge to keep sharp. They are drawn once and
      // enlarged by ffmpeg with the same camera, under the vector picture (one that comes and goes
      // with its element is switched on and off there).
      const soft = softBase(moved, state);
      layers = [];
      if (soft > 0) layers.push(...splitRun(moved.slice(0, soft)), { kind: 'camera', soft: true });
      if (moved.length > soft) layers.push({ kind: 'motion', elements: moved.slice(soft), camera: true });
    } else layers.push({ kind: 'camera' });
    layers.push(...(await stack(slide.elements.filter((el) => el.pinned))));
  }
  if (captions.length > 0) layers.push(...splitRun(captions));
  return layers;
}

const EASE_EXPR: Record<Ease, (p: string) => string> = {
  linear: (p) => p,
  in: (p) => `${p}*${p}*${p}`,
  out: (p) => `(1-pow(1-${p},3))`,
  'in-out': (p) => `if(lt(${p},0.5),4*${p}*${p}*${p},1-pow(2-2*${p},3)/2)`,
};

/**
 * One value of a keyframe track over time, as an ffmpeg expression in `t` (the same curve as
 * trackAt() in scripts/animation.ts). `times` multiplies the value.
 */
function trackExpr<F extends string>(track: Resolved<F>[], field: F, times = 1): string {
  const n = (value: number) => `(${value.toFixed(5)})`;
  const value = (i: number) => (track[i]![field] as number) * times;
  let expr = n(value(track.length - 1));
  for (let i = track.length - 1; i >= 1; i--) {
    const [from, to] = [track[i - 1]!, track[i]!];
    if (to.t - from.t < 1e-6) continue;
    const p = `((t-${n(from.t)})/${n(to.t - from.t)})`;
    const glide = value(i) === value(i - 1) ? n(value(i)) : `(${n(value(i - 1))}+${n(value(i) - value(i - 1))}*${EASE_EXPR[to.ease](p)})`;
    expr = `if(lt(t,${n(to.t)}),${glide},${expr})`;
  }
  return expr;
}

/** Write to a pipe, waiting when it is full. */
function writeChunk(stream: Writable, chunk: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    if (stream.destroyed) return reject(new Error('pipe closed'));
    if (stream.write(chunk)) return resolve();
    const done = (err?: Error) => {
      stream.off('drain', done);
      stream.off('error', done);
      stream.off('close', done);
      if (err instanceof Error) reject(err);
      else if (stream.destroyed) reject(new Error('pipe closed'));
      else resolve();
    };
    stream.once('drain', done);
    stream.once('error', done);
    stream.once('close', done);
  });
}

/**
 * Run ffmpeg with extra input pipes: `feeds[i]` writes to the pipe ffmpeg reads as `pipe:<3 + i>`.
 * Rejects with the tail of stderr if ffmpeg fails.
 */
function runWithPipes(args: string[], feeds: ((pipe: Writable) => Promise<void>)[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBin(), args, { stdio: ['ignore', 'ignore', 'pipe', ...feeds.map(() => 'pipe' as const)] });
    let stderr = '';
    let feedError: Error | null = null;
    child.stderr!.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000);
    });
    child.on('error', (err) => {
      reject(
        (err as NodeJS.ErrnoException).code === 'ENOENT'
          ? new VideoError('`ffmpeg` is not installed on this computer. Install ffmpeg to work with video.', 501)
          : err,
      );
    });
    child.on('close', (code) => {
      if (code === 0) return resolve();
      const tail = stderr.trim().split('\n').slice(-3).join(' | ');
      reject(new Error(`ffmpeg failed: ${tail || feedError?.message || `exit ${code}`}`));
    });
    feeds.forEach((feed, i) => {
      const pipe = child.stdio[3 + i] as Writable;
      pipe.on('error', () => undefined); // a closed pipe is reported through ffmpeg's exit
      feed(pipe)
        .then(() => pipe.end())
        .catch((err: Error) => {
          // Drawing failed (not just ffmpeg going away): stop ffmpeg so the export fails clearly.
          if (child.exitCode === null && !pipe.destroyed) {
            feedError = err;
            child.kill('SIGKILL');
          }
        });
    });
  });
}

/** Let other requests run between frames: drawing a frame blocks the server for a moment. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Render one scene, `length` seconds long, to `output`. */
async function renderScene(state: CanvasState, slide: Slide, captions: Element[], length: number, crf: number, dir: string, output: string) {
  const width = even(state.width);
  const height = even(state.height);
  const inputs: string[] = [];
  const feeds: ((pipe: Writable) => Promise<void>)[] = [];
  const frames = Math.ceil(length * FPS);
  const filters: string[] = [`color=c=0x${slideBackgroundHex(state, slide)}:s=${width}x${height}:r=${FPS}:d=${seconds(length)}[base0]`];
  const audio: string[] = [];
  let input = 0;
  let base = 'base0';

  // Subtitles are not part of the slide, but are drawn like its elements.
  const drawn = captions.length > 0 ? { ...slide, elements: [...slide.elements, ...captions] } : slide;
  for (const [i, layer] of (await layersOf(state, slide, captions)).entries()) {
    const next = `base${i + 1}`;
    if (layer.kind === 'camera') {
      // The picture so far, enlarged and moved frame by frame over a plain background.
      const track = cameraTrack(slide.camera);
      const zoom = trackExpr(track, 'zoom');
      filters.push(
        `color=c=0x${slideBackgroundHex(state, slide)}:s=${width}x${height}:r=${FPS}:d=${seconds(length)}[cambg${i}]`,
        `[${base}]scale=w='trunc(${width}*${zoom}/2)*2':h='trunc(${height}*${zoom}/2)*2':eval=frame:flags=${layer.soft ? 'fast_bilinear' : 'bicubic'}[camz${i}]`,
        `[cambg${i}][camz${i}]overlay=x='${width / 2}-${trackExpr(track, 'x', width)}*${zoom}':y='${height / 2}-${trackExpr(track, 'y', height)}*${zoom}':eval=frame:format=auto[${next}]`,
      );
      base = next;
      continue;
    }
    if (layer.kind === 'still' || layer.kind === 'timed') {
      if (layer.kind === 'timed' && layer.from >= length) continue; // never on screen
      const file = path.join(dir, `layer-${i}.png`);
      await writeFile(file, await renderLayerPng(state, drawn, layer.elements));
      // Read once: overlay keeps showing a picture's last (only) frame for as long as the base runs.
      inputs.push('-i', file);
      const shown =
        layer.kind === 'timed'
          ? `:enable='gte(t,${seconds(layer.from)})${Number.isFinite(layer.until) ? `*lt(t,${seconds(layer.until)})` : ''}'`
          : '';
      filters.push(`[${base}][${input}:v]overlay=0:0:format=auto${shown}[${next}]`);
    } else if (layer.kind === 'motion') {
      const renderer = await createMotionRenderer(state, drawn, layer.elements, layer.camera);
      inputs.push('-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${state.width}x${state.height}`, '-r', String(FPS), '-i', `pipe:${3 + feeds.length}`);
      feeds.push(async (pipe) => {
        for (let n = 0; n < frames; n++) {
          await writeChunk(pipe, renderer.frame(n / FPS));
          await breathe();
        }
      });
      // The renderer's pixels have their color already multiplied by their opacity.
      filters.push(`[${base}][${input}:v]overlay=0:0:format=auto:alpha=premultiplied:eof_action=repeat[${next}]`);
    } else {
      const el = layer.element;
      const w = Math.max(2, Math.round(el.width));
      const h = Math.max(2, Math.round(el.height));
      inputs.push('-ss', seconds(el.trimStart ?? 0), '-t', seconds(length), '-i', layer.file);
      const opacity = el.opacity ?? 1;
      filters.push(
        // Fill the box like an image does (center-cropped); hold the last frame if the clip ends early.
        `[${input}:v]fps=${FPS},scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,` +
          `tpad=stop_mode=clone:stop_duration=${seconds(length)}` +
          (opacity < 1 ? `,format=yuva420p,colorchannelmixer=aa=${opacity.toFixed(3)}` : '') +
          `[clip${i}]`,
        `[${base}][clip${i}]overlay=${Math.round(el.x)}:${Math.round(el.y)}:format=auto[${next}]`,
      );
      if (layer.hasAudio && !el.muted) {
        filters.push(`[${input}:a]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:${seconds(length)}[aud${i}]`);
        audio.push(`[aud${i}]`);
      }
    }
    input += 1;
    base = next;
  }

  filters.push(`[${base}]trim=duration=${seconds(length)},format=yuv420p[v]`);
  // Every scene gets a stereo track, silent if nothing plays, so the scenes can be joined as they are.
  if (audio.length === 0) filters.push(`anullsrc=r=48000:cl=stereo,atrim=0:${seconds(length)}[a]`);
  else if (audio.length === 1) filters.push(`${audio[0]}anull[a]`);
  else filters.push(`${audio.join('')}amix=inputs=${audio.length}:normalize=0,atrim=0:${seconds(length)}[a]`);

  await runWithPipes(
    [
      '-v', 'error', '-y',
      ...inputs,
      '-filter_complex', filters.join(';'),
      '-map', '[v]', '-map', '[a]',
      '-r', String(FPS), '-t', seconds(length),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-pix_fmt', 'yuv420p',
      '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2',
      output,
    ],
    feeds,
  );
}

/** Seconds over which the music fades out at the end of the video, unless it says otherwise. */
const MUSIC_FADE_SECONDS = 1;

/** Loudness of the finished video, in LUFS, and the highest its true peaks may be, in dBTP. */
const TARGET_LUFS = -14;
const MAX_TRUE_PEAK = -1;
/** As far from the target loudness as is not worth correcting, and how often it is tried. */
const CLOSE_LU = 0.5;
const LOUDNESS_TRIES = 3;
/** Quieter than this is silence or the noise of a microphone: there is nothing to make louder. */
const SILENT_LUFS = -60;

interface Loudness {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

const loudnorm = (lufs: number, peak: number, range: number) => `loudnorm=I=${lufs.toFixed(2)}:TP=${peak.toFixed(2)}:LRA=${range}`;

/** loudnorm's first pass: how loud the sound of a file is. Null if it is silent. */
async function measureLoudness(file: string): Promise<Loudness | null> {
  const log = await toolLog(ffmpegBin(), ['-hide_banner', '-nostats', '-i', file, '-map', '0:a', '-af', `${loudnorm(TARGET_LUFS, MAX_TRUE_PEAK, 11)}:print_format=json`, '-f', 'null', '-']);
  const found = log.match(/\{[^{}]*"input_i"[^{}]*\}/)?.[0];
  if (!found) throw new Error(`loudnorm measured nothing: ${log.slice(-300)}`);
  const heard = JSON.parse(found) as Loudness;
  // Silence is "-inf".
  return Number(heard.input_i) > SILENT_LUFS && Number.isFinite(Number(heard.input_tp)) ? heard : null;
}

/**
 * loudnorm's second pass: the filter that brings a sound measured as `heard` to this loudness. With a
 * range at least that of the sound itself it only turns the volume up or down (no compression)
 * whenever the peaks allow it; 20 is the most that older versions of ffmpeg take. It works at
 * 192 kHz inside: back to 48.
 */
function loudnessFilter(heard: Loudness, lufs: number, peak: number): string {
  const range = Math.min(20, Math.max(11, Math.ceil(Number(heard.input_lra))));
  return (
    `${loudnorm(lufs, peak, range)}:measured_I=${heard.input_i}:measured_TP=${heard.input_tp}:measured_LRA=${heard.input_lra}:` +
    `measured_thresh=${heard.input_thresh}:offset=${heard.target_offset}:linear=true,aresample=48000`
  );
}

/**
 * Write the finished video with `encode` (given the filter for its sound, '' = none), so that its
 * sound, which is `file` before encoding, has the loudness of the video. AAC moves the peaks, by up
 * to 1 dB, and loudnorm is not exact where it has to hold peaks down, so the result is measured too
 * and made again with that corrected.
 */
async function writeNormalized(file: string, output: string, encode: (filter: string) => Promise<unknown>): Promise<void> {
  const heard = await measureLoudness(file);
  if (!heard) return void (await encode(''));
  let lufs = TARGET_LUFS;
  let peak = MAX_TRUE_PEAK - 0.5;
  for (let left = LOUDNESS_TRIES; ; left--) {
    await encode(loudnessFilter(heard, lufs, peak));
    if (left === 1) return;
    const got = await measureLoudness(output);
    if (!got) return;
    const over = Number(got.input_tp) - MAX_TRUE_PEAK;
    const short = TARGET_LUFS - Number(got.input_i);
    if (over <= 0 && Math.abs(short) <= CLOSE_LU) return;
    if (over > 0) peak -= over + 0.2;
    if (Math.abs(short) > CLOSE_LU) lufs += Math.max(-2, Math.min(2, short));
  }
}

/** Index of the input just added to `inputs` (the joined scenes are input 0). */
const inputIndex = (inputs: string[]) => inputs.filter((arg) => arg === '-i').length;

/**
 * The joined scenes as the final MP4: sound encoded once, with the two extra tracks mixed in.
 * Each music and voice-over clip plays in its own stretch of the video, from its own second of its
 * file (again from the start of the file if it loops), with its fades, and the music is turned
 * down while a voice-over clip that ducks it plays. The same rules as the preview (scripts/audio-mix.ts).
 */
async function finish(state: CanvasState, total: number, joined: string, output: string, loudness: boolean) {
  // Clips whose file is gone are left out.
  const found = async <C extends { src: string }>(clips: C[]) =>
    (await Promise.all(clips.map(async (clip) => ({ clip, file: await audioFileOf(clip.src) })))).filter((m): m is { clip: C; file: string } => m.file !== null);
  const music = await found(state.music);
  const voice = await found(state.voice);
  const inputs: string[] = [];
  const graph: string[] = [];
  const mixed = ['[0:a]'];
  const clean = 'aresample=48000,aformat=channel_layouts=stereo';

  /** The seconds of the video each clip plays in, from the real length of its file. */
  const spans = async <C extends { duration: number; start: number; offset: number; length: number; loop?: boolean }>(clips: { clip: C; file: string }[]) =>
    Promise.all(clips.map(async (m) => ({ ...m, ...musicSpan(m.clip, total, (await audioSeconds(m.file)) || m.clip.duration) })));
  const musicClips = await spans(music);
  const voiceClips = await spans(voice);

  // The music goes down under each voice-over clip that ducks it: the same curve as duckAt() in
  // scripts/audio-mix.ts, written for ffmpeg over the seconds of the video, and the lowest of
  // them where clips meet (as the preview does). Numbers go in brackets: the ramp may start
  // before 0, and "t--0.4" is not an expression.
  const n = (value: number) => `(${value.toFixed(3)})`;
  const r = DUCK_RAMP_SECONDS;
  const curves = voiceClips
    .filter((v) => v.clip.duck && v.until - v.from > 0.01)
    .map(({ clip, from, until }) => {
      const low = clip.duckLevel ?? DUCK_LEVEL;
      const down = `1-${n(1 - low)}*(t-${n(from - r)})/${n(r)}`;
      const up = `${n(low)}+${n(1 - low)}*(t-${n(until)})/${n(r)}`;
      return `if(lte(t,${n(from - r)})+gte(t,${n(until + r)}),1,if(lt(t,${n(from)}),${down},if(gt(t,${n(until)}),${up},${n(low)})))`;
    });
  const duck = curves.length > 0 ? `,volume='${curves.reduce((all, curve) => `min(${all},${curve})`)}':eval=frame` : '';

  /** One clip: cut to its part of the file, faded in its own time, then moved to its second of the video. */
  const place = (
    label: string,
    { clip, file, from, until }: { clip: { offset: number; volume: number; fadeIn?: number; fadeOut?: number; loop?: boolean }; file: string; from: number; until: number },
    fadeOutDefault: number,
    after = '',
  ) => {
    const length = until - from;
    if (length <= 0.01) return;
    // A looping file is read again and again; the part heard starts at `offset` of it.
    inputs.push(...(clip.loop ? ['-stream_loop', '-1'] : []), '-i', file);
    const fadeIn = Math.min(clip.fadeIn ?? 0, length / 2);
    const fadeOut = Math.min(clip.fadeOut ?? fadeOutDefault, length / 2);
    const fades =
      (fadeIn > 0 ? `,afade=t=in:st=0:d=${seconds(fadeIn)}` : '') + (fadeOut > 0 ? `,afade=t=out:st=${seconds(length - fadeOut)}:d=${seconds(fadeOut)}` : '');
    // After adelay, `t` (of the duck) is the second of the video. The samples are numbered again
    // there: adelay leaves wrong times on a clip cut from the middle of its file, and apad would
    // then put it at the start of the video.
    graph.push(
      `[${inputIndex(inputs)}:a]${clean},atrim=start=${seconds(clip.offset)},asetpts=N/SR/TB,atrim=0:${seconds(length)},` +
        `volume=${clip.volume.toFixed(3)}${fades},adelay=${Math.round(from * 1000)}:all=1,asetpts=N/SR/TB,apad${after},atrim=0:${seconds(total)}[${label}]`,
    );
    mixed.push(`[${label}]`);
  };
  musicClips.forEach((m, i) => place(`music${i}`, m, MUSIC_FADE_SECONDS, duck));
  voiceClips.forEach((v, i) => place(`voice${i}`, v, 0));
  if (mixed.length > 1) graph.push(`${mixed.join('')}amix=inputs=${mixed.length}:normalize=0:duration=first[a]`);

  const mix = graph.length > 0 ? ['-filter_complex', graph.join(';')] : [];
  const track = graph.length > 0 ? '[a]' : '0:a';
  const encoded = ['-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', output];
  if (!loudness) {
    await runTool(ffmpegBin(), ['-v', 'error', '-y', '-i', joined, ...inputs, ...mix, '-map', '0:v', '-map', track, ...encoded]);
    return;
  }
  // Mixed once, as floating point: where the tracks together are too loud nothing is cut off yet.
  const sound = path.join(path.dirname(output), 'sound.wav');
  await runTool(ffmpegBin(), ['-v', 'error', '-y', '-i', joined, ...inputs, ...mix, '-map', track, '-c:a', 'pcm_f32le', '-rf64', 'auto', sound]);
  await writeNormalized(sound, output, (filter) => runTool(ffmpegBin(), ['-v', 'error', '-y', '-i', joined, '-i', sound, '-map', '0:v', '-map', '1:a', ...(filter ? ['-af', filter] : []), ...encoded]));
}

/** Join the scene files with the transitions between them. */
async function joinScenes(state: CanvasState, files: string[], lengths: number[], dir: string, output: string) {
  if (files.length === 1) {
    await rename(files[0]!, output);
    return;
  }
  if (!state.slides.some((_, i) => transitionInto(state, i))) {
    // Plain cuts: the scene files are joined as they are, without encoding again.
    const list = path.join(dir, 'scenes.txt');
    await writeFile(list, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
    await runTool(ffmpegBin(), ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', output]);
    return;
  }

  const filters: string[] = [];
  let v = '[0:v]';
  let a = '[0:a]';
  let length = lengths[0]!; // length of what has been joined so far, including a tail kept for a transition
  for (let i = 1; i < files.length; i++) {
    const transition = transitionInto(state, i);
    if (transition) {
      // The transition plays over the previous scene's extra tail.
      const offset = length - TRANSITION_SECONDS;
      filters.push(
        `${v}[${i}:v]xfade=transition=${transition === 'slide' ? 'slideleft' : 'fade'}:duration=${TRANSITION_SECONDS}:offset=${seconds(offset)}[v${i}]`,
        `${a}[${i}:a]acrossfade=d=${TRANSITION_SECONDS}:c1=tri:c2=tri[a${i}]`,
      );
      length = offset + lengths[i]!;
    } else {
      // concat counts time in microseconds; a transition after it needs the scenes' own unit back.
      filters.push(`${v}[${i}:v]concat=n=2:v=1:a=0,settb=1/1000[v${i}]`, `${a}[${i}:a]concat=n=2:v=0:a=1[a${i}]`);
      length += lengths[i]!;
    }
    v = `[v${i}]`;
    a = `[a${i}]`;
  }
  await runTool(ffmpegBin(), [
    '-v', 'error', '-y',
    ...files.flatMap((f) => ['-i', f]),
    '-filter_complex', filters.join(';'),
    '-map', v, '-map', a,
    '-r', String(FPS),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'pcm_s16le',
    output,
  ]);
}

/** The transcripts of every clip in the design and of its voice-over, if subtitles are on. */
async function transcripts(state: CanvasState): Promise<(video: string) => Word[] | undefined> {
  const found = new Map<string, Word[]>();
  if (state.captions) {
    for (const voice of state.voice) if (!found.has(voice.src)) found.set(voice.src, (await readTranscript(voice.src))?.words ?? []);
    for (const slide of state.slides) {
      for (const el of slide.elements) {
        if (el.type !== 'video' || !el.video || found.has(el.video)) continue;
        found.set(el.video, (await readTranscript(el.video))?.words ?? []);
      }
    }
  }
  return (video) => found.get(video);
}

const TEMP_PREFIX = 'mini-canvas-video-';

/** Remove export folders left behind by a server that stopped mid-render (older than 2 hours). */
async function removeStaleFolders(): Promise<void> {
  try {
    for (const name of await readdir(os.tmpdir())) {
      if (!name.startsWith(TEMP_PREFIX)) continue;
      const folder = path.join(os.tmpdir(), name);
      if (Date.now() - (await stat(folder)).mtimeMs > 2 * 60 * 60 * 1000) await rm(folder, { recursive: true, force: true });
    }
  } catch {
    /* best effort */
  }
}

export interface VideoOptions {
  /** Bring the sound to the loudness videos are played at (default true); false = as it was mixed. */
  loudness?: boolean;
}

/**
 * Render the design to an MP4 file in a new temporary folder. The caller removes the folder
 * (`dir`) when done with the file. `onProgress` gets 0..1 as scenes finish.
 */
export async function renderVideo(
  state: CanvasState,
  onProgress: (fraction: number) => void = () => undefined,
  { loudness = true }: VideoOptions = {},
): Promise<{ file: string; dir: string; seconds: number }> {
  const total = videoLength(state);
  if (total > MAX_EXPORT_SECONDS) {
    throw new VideoError(`The video would be ${Math.round(total / 60)} minutes long; the maximum is ${MAX_EXPORT_SECONDS / 60} minutes. Shorten some slides.`);
  }
  await removeStaleFolders();
  const dir = await mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
  try {
    const transitions = state.slides.some((_, i) => transitionInto(state, i));
    const wordsOf = await transcripts(state);
    const measure = state.captions ? await createTextMeasure() : undefined;
    let sceneStart = 0;
    const files: string[] = [];
    const lengths: number[] = [];
    for (const [i, slide] of state.slides.entries()) {
      // A scene followed by a transition runs on under it. Whole frames, so picture and sound
      // of every scene are exactly as long as each other.
      const wanted = slide.duration + (transitionInto(state, i + 1 < state.slides.length ? i + 1 : 0) ? TRANSITION_SECONDS : 0);
      const length = Math.max(1, Math.round(wanted * FPS)) / FPS;
      const file = path.join(dir, `scene-${String(i + 1).padStart(2, '0')}.mkv`);
      const captions = captionElements(state as unknown as Parameters<typeof captionElements>[0], slide as unknown as Parameters<typeof captionElements>[1], sceneStart, wordsOf, measure) as unknown as Element[];
      sceneStart += slide.duration;
      // Scenes that will be encoded once more when joined are kept at a higher quality.
      await renderScene(state, shownSlide(state.slides, i, state), captions, length, transitions ? 14 : 20, dir, file);
      files.push(file);
      lengths.push(length);
      onProgress(((i + 1) / state.slides.length) * (transitions ? 0.8 : 0.95));
    }
    const joined = path.join(dir, 'joined.mkv');
    await joinScenes(state, files, lengths, dir, joined);
    const file = path.join(dir, 'video.mp4');
    // Each transition plays over the tail of the scene before it, so that tail is counted once.
    const overlaps = state.slides.filter((_, i) => transitionInto(state, i)).length;
    const length = lengths.reduce((sum, n) => sum + n, 0) - overlaps * TRANSITION_SECONDS;
    await finish(state, length, joined, file, loudness);
    onProgress(1);
    return { file, dir, seconds: total };
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
}
