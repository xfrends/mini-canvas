/**
 * Background music for the video it will play under, and sound effects for what moves in it.
 *
 * The usual way is on this computer: composed and synthesized here (lib/music/), nothing is
 * downloaded and no model is used. What makes it fit the video:
 * - it is exactly as long as the video, and ends on a chord that rings out;
 * - its parts (intro, build, drop, break, outro) begin exactly on changes of scene: the tempo is
 *   chosen for that within the style's range, and bends a little where needed;
 * - the sound effects are placed on what the canvas says happens when (lib/cues.ts), in a file of
 *   their own, so they are a clip that can be turned down or taken off without the music.
 * The mood `motion` goes further: it has no beat or tune of its own, every sound in it is a movement
 * in the video (lib/music/motion.ts). It is always made here, and needs no separate effects.
 *
 * The same `seed` gives the same music, so a piece can be heard first and stored later.
 *
 * Besides that there is a paid way: a music service (ElevenLabs Music or Stability AI Stable
 * Audio) makes the music from a description. That sounds like real music, but it costs money and
 * the description leaves this computer. ElevenLabs is also told the parts and their lengths, so
 * its music follows the video roughly; Stable Audio only gets the length and the mood. Its key is
 * set in the Settings page.
 */
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { saveAudio, type AudioInfo } from './audio.ts';
import type { CanvasState } from './canvas.ts';
import { changesOf } from './changes.ts';
import { cuesOf, gesturesOf } from './cues.ts';
import { arrange, type Role } from './music/arrange.ts';
import { renderMusic, type MusicPlan } from './music/compose.ts';
import { Bus } from './music/dsp.ts';
import { wavOf } from './music/master.ts';
import { renderMotion } from './music/motion.ts';
import { renderSfx } from './music/sfx.ts';
import { MOODS, MOOD_HINTS, MOOD_IDS, STYLES, type Mood, type TunedMood } from './music/styles.ts';
import { dataPath } from './store.ts';
import { VideoError, ffmpegBin, runTool } from './videos.ts';

export { MOODS, MOOD_HINTS, MOOD_IDS, type Mood };

// ---------- Settings (the Settings page): what the music generator starts from ----------

const settingsSchema = z.object({
  /** The mood offered first in the Sound tab, and used by the agent when none is asked for. */
  mood: z.enum(MOOD_IDS).default('motion'),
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
export const musicSettingsChangeSchema = changesOf(settingsSchema);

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

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;

/** Length of the video, or an error in words for the user if no music can be made for it. */
function videoSeconds(state: CanvasState): number {
  const seconds = state.slides.reduce((sum, slide) => sum + slide.duration, 0);
  if (seconds < MIN_MUSIC_SECONDS) throw new VideoError('The video is too short for music. Make it at least 2 seconds long.');
  if (seconds > MAX_MUSIC_SECONDS) throw new VideoError(`The video is too long for music to be made (the most is ${MAX_MUSIC_SECONDS / 60} minutes).`);
  return seconds;
}

export interface MusicOptions {
  mood: Mood;
  seed?: number;
  /** 0 (hardly there) .. 1 (as full as it gets). */
  energy?: number;
  bpm?: number;
  /** Also make sound effects for what moves. */
  sfx?: boolean;
}

export const newSeed = () => Math.floor(Math.random() * 2 ** 31);

/** The music, and the sound effects if asked for and the video has something to put them on. */
async function compose(state: CanvasState, options: MusicOptions): Promise<{ music: Bus; effects: { sound: Bus; count: number } | null; plan: MusicPlan }> {
  const seconds = videoSeconds(state);
  const cues = cuesOf(state);
  const { mood, energy, bpm, seed = newSeed() } = options;
  if (mood === 'motion') {
    const gestures = gesturesOf(state);
    if (gestures.length === 0) throw new VideoError('Nothing moves or changes in this video, so there is nothing to make Motion music from. Add animations or more scenes, or choose another mood.', 422);
    const { sound, plan } = await renderMotion({ gestures, scenes: state.slides.map((slide) => slide.duration), seed, energy, underVoice: state.voice.length > 0 });
    return { music: sound, effects: null, plan };
  }
  const { sound, plan } = await renderMusic({ scenes: state.slides.map((slide) => slide.duration), mood, seed, cues, energy, bpm, underVoice: state.voice.length > 0 });
  return { music: sound, effects: options.sfx ? await renderSfx(cues, seconds, seed, plan.key) : null, plan };
}

async function store(sound: Bus, name: string): Promise<AudioInfo> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mini-canvas-music-'));
  try {
    const file = path.join(dir, 'music.wav');
    await writeFile(file, wavOf(sound));
    return await saveAudio(Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>, name);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Sound effects are a clip on the music track; the start of its name tells it from the music. */
export const EFFECTS_NAME = 'Sound effects';

/** Make the sound effects of this video and store them; null when nothing in it calls for one. */
export async function generateEffects(state: CanvasState, seed = newSeed(), key?: number): Promise<(AudioInfo & { count: number }) | null> {
  const seconds = videoSeconds(state);
  const made = await renderSfx(cuesOf(state), seconds, seed, key);
  return made && { ...(await store(made.sound, `${EFFECTS_NAME} (${clock(seconds)}, made here)`)), count: made.count };
}

/**
 * Make music for this video on this computer and store it as a sound file, and the sound effects
 * as another (not placed in a folder and not put on the video yet: the caller does that).
 */
export async function generateMusic(state: CanvasState, options: MusicOptions): Promise<AudioInfo & { plan: MusicPlan; effects: (AudioInfo & { count: number }) | null }> {
  const { music, effects, plan } = await compose(state, options);
  const audio = await store(music, `Music: ${MOODS[options.mood]} (${clock(plan.seconds)}, made here)`);
  return { ...audio, plan, effects: effects && { ...(await store(effects.sound, `${EFFECTS_NAME} (${clock(plan.seconds)}, made here)`)), count: effects.count } };
}

export interface MusicMade {
  mood: Mood;
  engine: 'local' | 'api';
  /** The one in the settings, for a video that has no music yet. */
  volume: number;
  audio: AudioInfo;
  effects: (AudioInfo & { count: number }) | null;
  /** Made here: its tempo, seed and parts. */
  plan?: MusicPlan;
  /** Made by the service: what it was asked for. */
  prompt?: string;
}

export type MusicRequest = Omit<MusicOptions, 'mood'> & { mood?: Mood; engine?: 'local' | 'api' };

/** Who makes the music that is asked for: what is left out comes from the settings. */
async function choose(wanted: Pick<MusicRequest, 'mood' | 'engine'>) {
  const settings = await readMusicSettings();
  const mood = wanted.mood ?? settings.mood;
  // Motion music follows the canvas move by move: only this computer can make it.
  return { settings, mood, engine: mood === 'motion' ? ('local' as const) : (wanted.engine ?? settings.engine) };
}

/** Throws a VideoError when it is clear beforehand that this music cannot be made. */
export async function requireMusic(state: CanvasState, wanted: Pick<MusicRequest, 'mood' | 'engine'>): Promise<void> {
  videoSeconds(state);
  const { settings, engine } = await choose(wanted);
  if (engine === 'api') requireKey(settings);
}

/**
 * Make the music that is asked for, here or with the paid service, and its sound effects if `sfx`,
 * and store them (the caller puts them in a folder and on the video).
 */
export async function makeMusic(state: CanvasState, wanted: MusicRequest): Promise<MusicMade> {
  const { settings, mood, engine } = await choose(wanted);
  const { seed, energy, bpm, sfx } = wanted;
  const by = { mood, engine, volume: settings.volume };
  if (engine === 'api' && mood !== 'motion') {
    const { prompt, ...audio } = await generateMusicApi(state, mood);
    return { ...by, audio, effects: sfx ? await generateEffects(state, seed) : null, prompt };
  }
  const { plan, effects, ...audio } = await generateMusic(state, { mood, seed, energy, bpm, sfx });
  return { ...by, audio, effects, plan };
}

/** The same music with its effects mixed in, as MP3 bytes to listen to: nothing is stored. */
export async function previewMusic(state: CanvasState, options: MusicOptions): Promise<{ mp3: Buffer; plan: MusicPlan }> {
  const { music, effects, plan } = await compose(state, options);
  if (effects) music.mix(effects.sound, 0, 1);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mini-canvas-music-'));
  try {
    const [wav, mp3] = [path.join(dir, 'music.wav'), path.join(dir, 'music.mp3')];
    await writeFile(wav, wavOf(music));
    await runTool(ffmpegBin(), ['-v', 'error', '-y', '-i', wav, '-b:a', '160k', mp3]);
    return { mp3: await readFile(mp3), plan };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------- The paid way: a music service ----------

/** What each mood asks the service for. */
const MOOD_PROMPTS: Record<TunedMood, string> = {
  calm: 'calm, soft and slow ambient music with warm pads and gentle plucked notes, no drums',
  upbeat: 'upbeat, energetic and positive music with a driving beat, bass and a bright catchy melody',
  corporate: 'light, steady and optimistic corporate music with soft piano, muted guitar and a gentle beat',
  cinematic: 'slow, deep and cinematic music with low strings, wide pads and big soft drums',
  product: 'minimal, modern electronic music for a product film, with deep sub bass, crisp claps, small percussive ticks and short mallet notes',
  lofi: 'warm, laid-back lo-fi hip hop with electric piano, soft dusty drums and a round bass',
  house: 'clean, melodic house music with a steady four-on-the-floor beat, plucked chords and a rolling bass',
  trap: 'modern instrumental trap with a deep 808 bass, fast rolling hi-hats, a half-time clap and a sparse bell melody',
};

/** What each part of the video asks the service for (ElevenLabs: a composition plan). */
const ROLE_PROMPTS: Record<Role, string[]> = {
  intro: ['sparse intro', 'few instruments', 'starts right away'],
  build: ['building up', 'rising energy', 'adding layers'],
  drop: ['full arrangement', 'high energy', 'strong groove'],
  break: ['breakdown', 'drums drop out', 'atmospheric'],
  outro: ['outro', 'calmer', 'clear final ending'],
};
const NOT_WANTED = ['vocals', 'lyrics', 'spoken words'];

/**
 * The parts of the video as an ElevenLabs composition plan, in the form its model takes; null for
 * a model that is not known here (it then gets the description in words).
 */
export function compositionPlan(state: CanvasState, mood: TunedMood, style: string, model: string, asked: number): Record<string, unknown> | null {
  const form = /^music_v1$/.test(model) ? 'sections' : /^music_v2(_\d+)?$/.test(model) ? 'chunks' : null;
  if (!form) return null;
  const { sections } = arrange(state.slides.map((slide) => slide.duration), STYLES[mood].bpm, cuesOf(state));
  // The service takes parts of 3 to 120 seconds.
  const parts: { role: Role; ms: number }[] = [];
  for (const { role, from, until } of sections) {
    const ms = Math.round(until * 1000) - Math.round(from * 1000);
    const last = parts.at(-1);
    if (last && (last.ms < 3000 || ms < 3000)) {
      last.ms += ms;
      if (ms >= 3000) last.role = role;
    } else parts.push({ role, ms });
  }
  parts.at(-1)!.ms += asked * 1000 - parts.reduce((sum, p) => sum + p.ms, 0);
  if (parts.some((p) => p.ms < 3000 || p.ms > 120_000)) return null;
  const global = [MOOD_PROMPTS[mood], ...(style ? [style] : []), 'instrumental', 'great production quality', 'unobtrusive melody', 'background music for a short video'];
  if (form === 'sections') {
    return {
      positive_global_styles: global,
      negative_global_styles: NOT_WANTED,
      sections: parts.map((p, i) => ({ section_name: `${p.role} ${i + 1}`, positive_local_styles: ROLE_PROMPTS[p.role], negative_local_styles: [], duration_ms: p.ms, lines: [] })),
    };
  }
  return { chunks: parts.map((p, i) => ({ text: `[${p.role} ${i + 1}]`, duration_ms: p.ms, positive_styles: [...(i === 0 ? global : ['instrumental']), ...ROLE_PROMPTS[p.role]], negative_styles: NOT_WANTED })) };
}

/** The description sent to the service (also shown to the user, so they know what was asked). */
export function musicPrompt(mood: TunedMood, style: string, seconds: number): string {
  return `Instrumental background music for a short video, ${Math.round(seconds)} seconds long: ${MOOD_PROMPTS[mood]}.${style ? ` Style: ${style}.` : ''} No vocals, no lyrics, no spoken words. It sits under a voice-over, so keep the melody unobtrusive. Start right away and come to a clear ending.`;
}

function requireKey(settings: MusicSettings): void {
  if (!settings.apiKey) throw new VideoError('No API key for the music service yet. Add it in Settings (start page), under Music generator.', 422);
}

/**
 * Make music for this video with the paid service of the settings, cut it to the length of the
 * video (with a fade-out) and store it as a sound file.
 */
export async function generateMusicApi(state: CanvasState, mood: TunedMood): Promise<AudioInfo & { prompt: string }> {
  const seconds = videoSeconds(state);
  const settings = await readMusicSettings();
  const provider = MUSIC_PROVIDERS[settings.provider];
  requireKey(settings);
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
      const ask = (body: object) =>
        fetch(`${provider.url}?output_format=mp3_44100_128`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'xi-api-key': settings.apiKey },
          body: JSON.stringify({ ...body, model_id: model }),
          signal: AbortSignal.timeout(5 * 60 * 1000),
        });
      const inWords = { prompt, music_length_ms: asked * 1000, force_instrumental: true };
      const plan = compositionPlan(state, mood, settings.style, model, asked);
      res = await ask(plan ? { composition_plan: plan } : inWords);
      // The plan was not understood (nothing was made): ask in words, as for any other model.
      if (plan && res.status === 422) res = await ask(inWords);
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
      await runTool(ffmpegBin(), ['-v', 'error', '-y', '-i', got, '-t', String(seconds), '-af', `afade=t=out:st=${(seconds - fade).toFixed(2)}:d=${fade.toFixed(2)}`, '-ar', '48000', '-ac', '2', file]);
    } catch {
      throw new VideoError('The music service sent back something that is not sound.', 502);
    }
    const audio = await saveAudio(Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>, `Music: ${MOODS[mood]} (${clock(seconds)}, ${provider.label})`);
    return { ...audio, prompt };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
