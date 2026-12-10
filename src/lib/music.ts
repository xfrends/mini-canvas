/**
 * Background music made on this computer, for the video it will play under.
 *
 * Nothing is downloaded and no model is used: the music is put together from simple synthesized
 * instruments (a soft pad, a bass, a plucked melody, drums made from sine sweeps and noise). What
 * makes it fit the video:
 * - it is exactly as long as the video and fades out at its end;
 * - the tempo is chosen (within the mood's range) so that the changes of scene fall on bar lines
 *   as well as they can, and every change of scene gets a small swell and a chime at its exact second;
 * - it builds like the video does: a sparse first scene, the full band in the middle, and a calm
 *   last scene.
 *
 * `seed` picks the key, the chords and the melody pattern, so asking again gives another tune.
 *
 * Besides that there is a paid way: a music service (ElevenLabs Music or Stability AI Stable
 * Audio) makes the music from a description of the mood. That sounds like real music, but it
 * costs money, the description leaves this computer, and it cannot follow the changes of scene:
 * only its length and mood fit the video. Its key is set in the Settings page.
 */
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { saveAudio, type AudioInfo } from './audio.ts';
import type { CanvasState } from './canvas.ts';
import { dataPath } from './store.ts';
import { VideoError, ffmpegBin, runTool } from './videos.ts';

export const MOODS = { calm: 'Calm', upbeat: 'Upbeat', corporate: 'Corporate', cinematic: 'Cinematic' } as const;
export type Mood = keyof typeof MOODS;
export const MOOD_IDS = Object.keys(MOODS) as [Mood, ...Mood[]];

// ---------- Settings (the Settings page): what the music generator starts from ----------

const settingsSchema = z.object({
  /** The mood offered first in the Sound tab, and used by the agent when none is asked for. */
  mood: z.enum(MOOD_IDS).default('upbeat'),
  /** Volume (0..1) newly made music gets when the video has no music yet. */
  volume: z.number().min(0).max(1).default(0.6),
  /** Which of the two makes the music: this computer (free) or the paid service. */
  engine: z.enum(['local', 'api']).default('local'),
  /** The paid service. */
  provider: z.enum(['elevenlabs', 'stability']).default('elevenlabs'),
  apiKey: z.string().trim().max(400).default(''),
  /** '' = the service's default. */
  model: z.string().trim().max(120).default(''),
  /** Extra words for the description sent to the service ("acoustic guitar, lo-fi"). */
  style: z.string().trim().max(300).default(''),
});
export type MusicSettings = z.infer<typeof settingsSchema>;
/** `apiKey` left out = keep the stored key; '' = forget it. */
export const musicSettingsChangeSchema = settingsSchema.partial();

/** The paid services: where they are, their default model, and the lengths (seconds) they make. */
export const MUSIC_PROVIDERS = {
  elevenlabs: { label: 'ElevenLabs Music', url: 'https://api.elevenlabs.io/v1/music', model: 'music_v1', min: 3, max: 600 },
  stability: { label: 'Stability AI Stable Audio', url: 'https://api.stability.ai/v2beta/audio/stable-audio-2/text-to-audio', model: 'stable-audio-2.5', min: 1, max: 190 },
} as const;
export type MusicProvider = keyof typeof MUSIC_PROVIDERS;

/** What the browser may know about the settings: everything but the key itself. */
export function publicMusicSettings(settings: MusicSettings) {
  const { apiKey, ...rest } = settings;
  return {
    ...rest,
    api: {
      ready: apiKey !== '',
      reason: apiKey ? '' : 'No API key yet.',
      providerLabel: MUSIC_PROVIDERS[settings.provider].label,
      hasKey: apiKey !== '',
      keyHint: apiKey ? `…${apiKey.slice(-4)}` : '',
    },
  };
}
const settingsFile = () => dataPath('music.json');

export async function readMusicSettings(): Promise<MusicSettings> {
  try {
    return settingsSchema.parse(JSON.parse(await readFile(settingsFile(), 'utf8')));
  } catch {
    return settingsSchema.parse({});
  }
}

export async function saveMusicSettings(change: z.infer<typeof musicSettingsChangeSchema>): Promise<MusicSettings> {
  const before = await readMusicSettings();
  // A key belongs to one service: never carry it over to another.
  const otherService = change.provider && change.provider !== before.provider && change.apiKey === undefined;
  const next = settingsSchema.parse({ ...before, ...change, ...(otherService ? { apiKey: '', model: change.model ?? '' } : {}) });
  await writeFile(settingsFile(), JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  return next;
}

/** Longest video music is made for (the same as the longest video that can be exported). */
export const MAX_MUSIC_SECONDS = 15 * 60;
const MIN_MUSIC_SECONDS = 2;

const RATE = 44100;
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

interface Style {
  bpm: [number, number];
  scale: number[];
  /** Chord progressions as scale degrees, one chord per bar. */
  progressions: number[][];
  /** Melody patterns: which chord tone (0..3, 3 = the root an octave up; -1 = rest) on each step. */
  patterns: number[][];
  /** Steps of the melody per beat. */
  stepsPerBeat: number;
  /** Bass: 1 = play the root on that eighth of the bar. */
  bass: number[];
  /** Drums per eighth of the bar. */
  kick: number[];
  clap: number[];
  hat: number[];
  /** Loudness of the layers. */
  mix: { pad: number; pluck: number; bass: number; drums: number };
}

const STYLES: Record<Mood, Style> = {
  calm: {
    bpm: [68, 86],
    scale: MAJOR,
    progressions: [[0, 5, 3, 4], [0, 3, 5, 4], [5, 3, 0, 4]],
    patterns: [[0, 2, 3, 2], [0, 1, 2, 3], [2, 0, 3, 1]],
    stepsPerBeat: 1,
    bass: [1, 0, 0, 0, 0, 0, 0, 0],
    kick: [0, 0, 0, 0, 0, 0, 0, 0],
    clap: [0, 0, 0, 0, 0, 0, 0, 0],
    hat: [0, 0, 0, 0, 0, 0, 0, 0],
    mix: { pad: 1, pluck: 0.55, bass: 0.6, drums: 0 },
  },
  upbeat: {
    bpm: [104, 126],
    scale: MAJOR,
    progressions: [[0, 4, 5, 3], [5, 3, 0, 4], [0, 5, 3, 4]],
    patterns: [[0, 2, 1, 2, 3, 2, 1, 2], [0, 1, 2, 3, 2, 1, 2, 1], [3, 2, 0, 2, 1, 2, 0, 2]],
    stepsPerBeat: 2,
    bass: [1, 0, 0, 1, 1, 0, 1, 0],
    kick: [1, 0, 1, 0, 1, 0, 1, 0],
    clap: [0, 0, 1, 0, 0, 0, 1, 0],
    hat: [0, 1, 0, 1, 0, 1, 0, 1],
    mix: { pad: 0.7, pluck: 0.6, bass: 0.8, drums: 0.9 },
  },
  corporate: {
    bpm: [88, 108],
    scale: MAJOR,
    progressions: [[0, 3, 5, 4], [0, 4, 5, 3], [3, 0, 4, 5]],
    patterns: [[0, 2, 3, 2, 1, 2, 3, 2], [0, 1, 2, 1, 3, 1, 2, 1]],
    stepsPerBeat: 2,
    bass: [1, 0, 0, 0, 1, 0, 0, 0],
    kick: [1, 0, 0, 0, 1, 0, 0, 0],
    clap: [0, 0, 0, 0, 0, 0, 0, 0],
    hat: [0, 0, 1, 0, 0, 0, 1, 0],
    mix: { pad: 0.85, pluck: 0.6, bass: 0.7, drums: 0.55 },
  },
  cinematic: {
    bpm: [60, 78],
    scale: MINOR,
    progressions: [[0, 5, 2, 6], [0, 3, 5, 4], [0, 5, 3, 4]],
    patterns: [[0, -1, 2, -1, 3, -1, 2, -1], [0, 2, -1, 3, -1, 2, 1, -1]],
    stepsPerBeat: 2,
    bass: [1, 0, 0, 0, 0, 0, 0, 0],
    kick: [1, 0, 0, 0, 0, 0, 0, 0],
    clap: [0, 0, 0, 0, 0, 0, 0, 0],
    hat: [0, 0, 0, 0, 0, 0, 0, 0],
    mix: { pad: 1, pluck: 0.45, bass: 0.9, drums: 0.7 },
  },
};

/** Small seeded random generator (mulberry32): the same seed gives the same tune. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** One period of a tone built from harmonics (amplitudes for the 1st, 2nd, ... harmonic). */
const TABLE = 4096;
function wave(harmonics: number[]): Float32Array {
  const table = new Float32Array(TABLE);
  let peak = 0;
  for (let i = 0; i < TABLE; i++) {
    let v = 0;
    harmonics.forEach((amp, h) => (v += amp * Math.sin((2 * Math.PI * (h + 1) * i) / TABLE)));
    table[i] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  for (let i = 0; i < TABLE; i++) table[i]! /= peak || 1;
  return table;
}
const PAD = wave([1, 0.42, 0.22, 0.1, 0.05]);
const PLUCK = wave([1, 0.5, 0.28, 0.16, 0.08, 0.04]);
const BASS = wave([1, 0.3, 0.08]);

/** A stereo stretch of sound that instruments add themselves to. */
class Bus {
  readonly left: Float32Array;
  readonly right: Float32Array;
  constructor(readonly length: number) {
    this.left = new Float32Array(length);
    this.right = new Float32Array(length);
  }

  /**
   * A note from a wave table. It swells over `attack`, then either holds and lets go over
   * `release`, or (with `decay`) dies away like a plucked string. `pan` -1 (left) .. 1 (right).
   */
  tone(table: Float32Array, start: number, seconds: number, freq: number, amp: number, shape: { attack: number; release: number; decay?: number; pan?: number }): void {
    const from = Math.max(0, Math.round(start * RATE));
    const to = Math.min(this.length, Math.round((start + seconds + shape.release) * RATE));
    const pan = shape.pan ?? 0;
    const l = amp * Math.cos(((pan + 1) * Math.PI) / 4);
    const r = amp * Math.sin(((pan + 1) * Math.PI) / 4);
    const step = (freq * TABLE) / RATE;
    let phase = 0;
    for (let i = from; i < to; i++) {
      const t = (i - from) / RATE;
      let env = t < shape.attack ? t / shape.attack : 1;
      if (shape.decay) env *= Math.exp(-t / shape.decay);
      if (t > seconds) env *= Math.max(0, 1 - (t - seconds) / shape.release);
      const v = table[phase & (TABLE - 1)]! * env;
      this.left[i]! += v * l;
      this.right[i]! += v * r;
      phase += step;
    }
  }

  /** A kick drum: a sine that drops quickly in pitch. `deep` makes it a long low boom. */
  kick(start: number, amp: number, deep = false): void {
    const from = Math.max(0, Math.round(start * RATE));
    const length = deep ? 1.6 : 0.4;
    const to = Math.min(this.length, from + Math.round(length * RATE));
    let phase = 0;
    for (let i = from; i < to; i++) {
      const t = (i - from) / RATE;
      const freq = (deep ? 36 : 46) + (deep ? 60 : 95) * Math.exp(-t / (deep ? 0.06 : 0.03));
      phase += (2 * Math.PI * freq) / RATE;
      const v = Math.sin(phase) * Math.exp(-t / (deep ? 0.5 : 0.16)) * Math.min(1, t / 0.002) * amp;
      this.left[i]! += v;
      this.right[i]! += v;
    }
  }

  /**
   * Noise shaped into a sound. `bright` 0..1 = how much of the low end is taken out (1 = a hi-hat,
   * 0.5 = a clap); `swell` > 0 makes it rise for that many seconds up to `start` instead of dying away.
   */
  noise(rand: () => number, start: number, seconds: number, amp: number, bright: number, pan = 0, swell = 0): void {
    const begin = swell > 0 ? start - swell : start;
    const from = Math.max(0, Math.round(begin * RATE));
    const to = Math.min(this.length, Math.round((start + (swell > 0 ? 0.05 : seconds * 5)) * RATE));
    const l = amp * Math.cos(((pan + 1) * Math.PI) / 4);
    const r = amp * Math.sin(((pan + 1) * Math.PI) / 4);
    let low = 0;
    let previous = 0;
    for (let i = from; i < to; i++) {
      const t = i / RATE - begin;
      const white = rand() * 2 - 1;
      // Split the noise at a moving corner: keep the top for bright sounds, the bottom for soft ones.
      low += (white - low) * (swell > 0 ? 0.05 + 0.35 * (t / swell) ** 2 : 0.35);
      const high = white - previous;
      previous = white;
      const v = (swell > 0 ? low : bright * high * 0.6 + (1 - bright) * low) * (swell > 0 ? Math.min(1, t / swell) ** 2 * Math.max(0, 1 - Math.max(0, t - swell) / 0.05) : Math.exp(-t / seconds));
      this.left[i]! += v * l;
      this.right[i]! += v * r;
    }
  }

  /** An echo that bounces between left and right, `seconds` apart. */
  echo(seconds: number, feedback: number): void {
    const d = Math.max(1, Math.round(seconds * RATE));
    for (let i = d; i < this.length; i++) {
      this.left[i]! += this.right[i - d]! * feedback;
      this.right[i]! += this.left[i - d]! * feedback;
    }
  }

  add(other: Bus, gain: number): void {
    for (let i = 0; i < this.length; i++) {
      this.left[i]! += other.left[i]! * gain;
      this.right[i]! += other.right[i]! * gain;
    }
  }
}

/** The tempo in the mood's range at which the changes of scene are closest to bar lines. */
function chooseTempo(style: Style, cuts: number[], rand: () => number): number {
  const [min, max] = style.bpm;
  if (cuts.length === 0) return Math.round(min + (max - min) * rand());
  let best = min;
  let bestScore = Infinity;
  for (let bpm = min; bpm <= max; bpm += 0.25) {
    const beat = 60 / bpm;
    const bar = beat * 4;
    let score = 0;
    for (const cut of cuts) {
      const toBar = Math.abs(cut - Math.round(cut / bar) * bar);
      const toBeat = Math.abs(cut - Math.round(cut / beat) * beat);
      // In beats, so that a slow tempo is not judged harder than a fast one.
      score += Math.min(toBar / beat, 1 + toBeat / beat);
    }
    if (score < bestScore - 1e-9) {
      bestScore = score;
      best = bpm;
    }
  }
  return best;
}

export interface MusicPlan {
  mood: Mood;
  bpm: number;
  seconds: number;
  /** Seconds at which a scene changes (not the start or the end of the video). */
  cuts: number[];
}

/**
 * Compose and render the music for scenes of these lengths (seconds).
 * Returns the sound as 16-bit stereo WAV bytes, and what was decided.
 */
export function renderMusic(scenes: number[], mood: Mood, seed: number): { wav: Buffer; plan: MusicPlan } {
  const style = STYLES[mood];
  const rand = random(seed);
  const seconds = scenes.reduce((sum, s) => sum + s, 0);
  const cuts: number[] = [];
  scenes.slice(0, -1).reduce((at, s) => (cuts.push(at + s), at + s), 0);

  const bpm = chooseTempo(style, cuts, rand);
  const beat = 60 / bpm;
  const bar = beat * 4;
  const eighth = beat / 2;
  const key = [53, 55, 57, 58, 60, 62][Math.floor(rand() * 6)]!; // F .. D
  const progression = style.progressions[Math.floor(rand() * style.progressions.length)]!;
  const pattern = style.patterns[Math.floor(rand() * style.patterns.length)]!;
  const bars = Math.ceil(seconds / bar);

  // How full the music is at a moment: 1 = sparse, 2 = with bass and beat, 3 = everything.
  const introEnd = cuts.length >= 2 ? cuts[0]! : seconds * 0.15;
  const fullFrom = cuts.length >= 3 ? cuts[1]! : seconds * 0.3;
  const outroFrom = cuts.length >= 2 ? cuts.at(-1)! : seconds * 0.85;
  const level = (t: number) => (t < introEnd - 0.01 ? 1 : t >= outroFrom - 0.01 ? 1 : t < fullFrom - 0.01 ? 2 : 3);

  /** The notes (MIDI) of the chord in a bar: root, third, fifth, and the root an octave up. */
  const chord = (index: number): number[] => {
    const degree = progression[index % progression.length]!;
    const note = (d: number) => key + style.scale[d % 7]! + 12 * Math.floor(d / 7);
    return [note(degree), note(degree + 2), note(degree + 4), note(degree) + 12];
  };

  const length = Math.ceil(seconds * RATE);
  const pad = new Bus(length);
  const pluck = new Bus(length);
  const bass = new Bus(length);
  const drums = new Bus(length);

  for (let b = 0; b < bars; b++) {
    const start = b * bar;
    const notes = chord(b);
    // Pad: the chord, each note twice (a little apart in pitch and place) so it sounds wide.
    for (const [i, midi] of notes.slice(0, 3).entries()) {
      for (const side of [-1, 1]) {
        pad.tone(PAD, start, bar, hz(midi) * (1 + side * 0.003), 0.16, { attack: bar * 0.3, release: bar * 0.45, pan: side * (0.35 + i * 0.2) });
      }
    }
    for (let e = 0; e < 8; e++) {
      const t = start + e * eighth;
      if (t >= seconds) break;
      const lv = level(t);
      if (style.bass[e] && (lv >= 2 || mood === 'cinematic')) {
        const hold = mood === 'upbeat' ? eighth * 0.8 : mood === 'corporate' ? beat * 1.6 : bar * 0.95;
        bass.tone(BASS, t, hold, hz(notes[0]! - (notes[0]! - 24 >= 29 ? 24 : 12)), 0.5, { attack: 0.01, release: 0.08 });
      }
      if (lv >= 2 && style.kick[e]) drums.kick(t, 0.8, mood === 'cinematic');
      if (lv >= 3 && style.clap[e]) drums.noise(rand, t, 0.07, 0.5, 0.55);
      if (lv >= 3 && style.hat[e]) drums.noise(rand, t, 0.025, 0.22, 1, e % 4 === 1 ? 0.3 : -0.3);
    }
    // Melody: plucked notes of the chord. Sparse scenes get every other note.
    const steps = style.stepsPerBeat * 4;
    for (let s = 0; s < steps; s++) {
      const t = start + (s * beat) / style.stepsPerBeat;
      if (t >= seconds) break;
      const lv = level(t);
      const tone = pattern[s % pattern.length]!;
      if (tone < 0 || (lv === 1 && (mood !== 'calm' ? s % 4 !== 0 : s % 2 !== 0))) continue;
      const accent = s % style.stepsPerBeat === 0 ? 1 : 0.7;
      pluck.tone(PLUCK, t, 0.05, hz(notes[tone]! + 12), 0.3 * accent * (lv === 3 ? 1 : 0.8), { attack: 0.004, release: 0.9, decay: mood === 'calm' || mood === 'cinematic' ? 0.6 : 0.28, pan: ((s % 4) - 1.5) * 0.3 });
    }
  }

  // Every change of scene: a swell into it and a chime (or a boom) on it, at its exact second.
  for (const cut of cuts) {
    const notes = chord(Math.floor(cut / bar));
    drums.noise(rand, cut, 0, 0.16, 0, 0, Math.min(0.9, cut));
    if (mood === 'cinematic') drums.kick(cut, 0.9, true);
    pluck.tone(PLUCK, cut, 0.05, hz(notes[0]! + 24), 0.26, { attack: 0.004, release: 1.6, decay: 0.9 });
    pluck.tone(PLUCK, cut, 0.05, hz(notes[2]! + 12), 0.2, { attack: 0.004, release: 1.6, decay: 0.9, pan: 0.4 });
  }

  pluck.echo(beat * 0.75, 0.32);
  const out = new Bus(length);
  out.add(pad, style.mix.pad);
  out.add(pluck, style.mix.pluck);
  out.add(bass, style.mix.bass);
  out.add(drums, style.mix.drums);

  // Fade in and out, then bring the loudest moment to a fixed level.
  const fadeIn = Math.min(0.4, seconds / 10) * RATE;
  const fadeOut = Math.min(3, seconds / 3) * RATE;
  let peak = 0;
  for (let i = 0; i < length; i++) {
    const gain = Math.min(1, i / fadeIn) * Math.min(1, (length - 1 - i) / fadeOut);
    out.left[i]! *= gain;
    out.right[i]! *= gain;
    peak = Math.max(peak, Math.abs(out.left[i]!), Math.abs(out.right[i]!));
  }
  const gain = 0.7 / (peak || 1);

  const wav = Buffer.alloc(44 + length * 4);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + length * 4, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(length * 4, 40);
  for (let i = 0; i < length; i++) {
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, out.left[i]! * gain)) * 32767), 44 + i * 4);
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, out.right[i]! * gain)) * 32767), 46 + i * 4);
  }
  return { wav, plan: { mood, bpm, seconds, cuts } };
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;

/** Length of the video, or an error in words for the user if no music can be made for it. */
function videoSeconds(state: CanvasState): number {
  const seconds = state.slides.reduce((sum, slide) => sum + slide.duration, 0);
  if (seconds < MIN_MUSIC_SECONDS) throw new VideoError('The video is too short for music. Make it at least 2 seconds long.');
  if (seconds > MAX_MUSIC_SECONDS) throw new VideoError(`The video is too long for music to be made (the most is ${MAX_MUSIC_SECONDS / 60} minutes).`);
  return seconds;
}

/**
 * Make music for this video on this computer and store it as a sound file (not placed in a
 * folder and not put on the video yet: the caller does that).
 */
export async function generateMusic(state: CanvasState, mood: Mood, seed = Math.floor(Math.random() * 2 ** 31)): Promise<AudioInfo & { bpm: number }> {
  const seconds = videoSeconds(state);
  const { wav, plan } = renderMusic(state.slides.map((slide) => slide.duration), mood, seed);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mini-canvas-music-'));
  try {
    const file = path.join(dir, 'music.wav');
    await writeFile(file, wav);
    const audio = await saveAudio(Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>, `Music: ${MOODS[mood]} (${clock(seconds)}, made here)`);
    return { ...audio, bpm: plan.bpm };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------- The paid way: a music service ----------

/** What each mood asks the service for. */
const MOOD_PROMPTS: Record<Mood, string> = {
  calm: 'calm, soft and slow ambient music with warm pads and gentle plucked notes, no drums',
  upbeat: 'upbeat, energetic and positive music with a driving beat, bass and a bright catchy melody',
  corporate: 'light, steady and optimistic corporate music with soft piano, muted guitar and a gentle beat',
  cinematic: 'slow, deep and cinematic music with low strings, wide pads and big soft drums',
};

/** The description sent to the service (also shown to the user, so they know what was asked). */
export function musicPrompt(mood: Mood, style: string, seconds: number): string {
  return `Instrumental background music for a short video, ${Math.round(seconds)} seconds long: ${MOOD_PROMPTS[mood]}.${style ? ` Style: ${style}.` : ''} No vocals, no lyrics, no spoken words. It sits under a voice-over, so keep the melody unobtrusive. Start right away and come to a clear ending.`;
}

/**
 * Make music for this video with the paid service of the settings, cut it to the length of the
 * video (with a fade-out) and store it as a sound file.
 */
export async function generateMusicApi(state: CanvasState, mood: Mood): Promise<AudioInfo & { prompt: string }> {
  const seconds = videoSeconds(state);
  const settings = await readMusicSettings();
  const provider = MUSIC_PROVIDERS[settings.provider];
  if (!settings.apiKey) throw new VideoError('No API key for the music service yet. Add it in Settings (start page), under Music generator.', 422);
  if (seconds > provider.max) {
    throw new VideoError(`${provider.label} makes at most ${clock(provider.max)} of music and this video is ${clock(seconds)} long. Make the music on this computer, or shorten the video.`, 422);
  }
  const model = settings.model || provider.model;
  const prompt = musicPrompt(mood, settings.style, seconds);
  // A little more than the video: the end is cut and faded here, so it never stops short.
  const asked = Math.min(provider.max, Math.max(provider.min, Math.ceil(seconds) + 1));

  let res: Response;
  try {
    if (settings.provider === 'elevenlabs') {
      res = await fetch(`${provider.url}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'xi-api-key': settings.apiKey },
        body: JSON.stringify({ prompt, music_length_ms: asked * 1000, model_id: model, force_instrumental: true }),
        signal: AbortSignal.timeout(5 * 60 * 1000),
      });
    } else {
      const form = new FormData();
      form.set('prompt', prompt);
      form.set('duration', String(asked));
      form.set('model', model);
      form.set('output_format', 'mp3');
      res = await fetch(provider.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${settings.apiKey}`, accept: 'audio/*' },
        body: form,
        signal: AbortSignal.timeout(5 * 60 * 1000),
      });
    }
  } catch {
    throw new VideoError(`The music service (${provider.label}) could not be reached, or took longer than 5 minutes.`, 502);
  }
  if (!res.ok) {
    // The service's own words say what is wrong (bad key, no credit, unknown model).
    const raw = (await res.text().catch(() => '')).slice(0, 2000);
    let said = raw;
    try {
      const data = JSON.parse(raw) as { detail?: unknown; errors?: unknown; message?: unknown; error?: unknown };
      const detail = data.detail ?? data.errors ?? data.message ?? data.error;
      said = typeof detail === 'string' ? detail : JSON.stringify(detail ?? data);
    } catch {
      // not JSON: use the text as it is
    }
    throw new VideoError(`${provider.label} refused (${res.status}): ${said.replace(/\s+/g, ' ').slice(0, 300) || 'no reason given'}`, 502);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length === 0) throw new VideoError('The music service sent back no sound.', 502);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'mini-canvas-music-'));
  try {
    const got = path.join(dir, 'got.mp3');
    const file = path.join(dir, 'music.wav');
    await writeFile(got, bytes);
    const fade = Math.min(3, seconds / 3);
    try {
      await runTool(ffmpegBin(), ['-v', 'error', '-y', '-i', got, '-t', String(seconds), '-af', `afade=t=out:st=${(seconds - fade).toFixed(2)}:d=${fade.toFixed(2)}`, '-ar', '44100', '-ac', '2', file]);
    } catch {
      throw new VideoError('The music service sent back something that is not sound.', 502);
    }
    const audio = await saveAudio(Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>, `Music: ${MOODS[mood]} (${clock(seconds)}, ${provider.label})`);
    return { ...audio, prompt };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
