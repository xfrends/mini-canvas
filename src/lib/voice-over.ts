/**
 * A voice-over made scene by scene (the API's POST /designs/:id/voice-over): one recording per
 * scene (lib/tts.ts), each put on the voice track where its scene begins, and the scenes made as
 * long as what is said in them.
 *
 * The canvas changes once, after every recording is there: if one fails, it stays as it was.
 */
import { z } from 'zod';
import { removeAudio, type AudioInfo } from './audio.ts';
import { changeCanvas, slideNumberSchema, voiceSchema, type CanvasState } from './canvas.ts';
import { currentDesignId } from './context.ts';
import { placeUpload } from './library.ts';
import { MAX_TTS_CHARS, speakWith, type TtsSettings } from './tts.ts';
import { VideoError } from './videos.ts';
import { saveScript } from './voice-script.ts';

/** Seconds from the start of a scene until its voice begins. */
export const VOICE_LEAD_SECONDS = 0.2;
/** What a fitted scene is longer than its recording, before rounding up to a step. */
const FIT_EXTRA_SECONDS = 0.6;
const FIT_STEP_SECONDS = 0.5;
/** Shortest fitted scene: the first one may be a quick hook. */
const MIN_FIRST_SECONDS = 2.5;
const MIN_OTHER_SECONDS = 4.5;
/** A recording that has to stop before its end goes down over this long, so that it does not click. */
const CUT_FADE_SECONDS = 0.15;

const script = z.string().trim().max(MAX_TTS_CHARS);
export const voiceOverSchema = z.object({
  scenes: z
    .array(
      z.object({
        slide: slideNumberSchema,
        /** The script: what is said, as it is written. */
        text: script.min(1),
        /** The same spelled the way it is pronounced ("toko dot co dot id"), if the voice would read `text` wrongly. */
        say: script.optional(),
      }),
    )
    .min(1)
    .max(50),
  engine: z.enum(['local', 'api']).optional(),
  voice: z.string().trim().max(120).optional(),
  fitScenes: z.boolean().default(true),
});
export type VoiceOverInput = z.infer<typeof voiceOverSchema>;

export interface Recording {
  /** Id of the slide it is for: slides may be moved while the recordings are made. */
  slideId: string;
  audio: AudioInfo;
}

export interface VoiceOverResult {
  /** Length of the whole video in seconds. */
  total: number;
  /** `start` = second of the video; `cut` = seconds at the end that are not heard because the scene is too short. */
  scenes: { slide: number; src: string; duration: number; start: number; sceneDuration: number; cut?: number }[];
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** How long a scene becomes for a recording of `seconds`. */
export function fittedSeconds(seconds: number, first: boolean): number {
  // The small number keeps 2.9 + 0.6 at 3.5 instead of a rounding error over it.
  const steps = Math.ceil((seconds + FIT_EXTRA_SECONDS) / FIT_STEP_SECONDS - 1e-6);
  return Math.max(first ? MIN_FIRST_SECONDS : MIN_OTHER_SECONDS, steps * FIT_STEP_SECONDS);
}

/** Make these recordings the whole voice track of `canvas` (and, with `fit`, its scenes as long as they need). */
export function placeVoiceOver(canvas: CanvasState, recordings: Recording[], fit: boolean): VoiceOverResult {
  const of = new Map(recordings.map((recording) => [recording.slideId, recording.audio]));
  if (recordings.some(({ slideId }) => !canvas.slides.some((slide) => slide.id === slideId))) {
    throw new VideoError('A slide was deleted while its voice-over was being made. Nothing was changed.', 409);
  }
  const scenes: VoiceOverResult['scenes'] = [];
  const voice: CanvasState['voice'] = [];
  let at = 0;
  canvas.slides.forEach((slide, i) => {
    const audio = of.get(slide.id);
    if (audio) {
      if (fit) slide.duration = fittedSeconds(audio.duration, i === 0);
      const start = round(at + VOICE_LEAD_SECONDS);
      // A clip never runs into the next scene, so it cannot overlap the next clip either.
      const room = round(slide.duration - VOICE_LEAD_SECONDS);
      const cut = audio.duration > room;
      voice.push(voiceSchema.parse({ src: audio.src, name: audio.name, duration: audio.duration, start, ...(cut ? { length: room, fadeOut: CUT_FADE_SECONDS } : {}) }));
      scenes.push({ slide: i + 1, src: audio.src, duration: audio.duration, start, sceneDuration: slide.duration, ...(cut ? { cut: round(audio.duration - room) } : {}) });
    }
    at += slide.duration;
  });
  canvas.voice = voice;
  return { total: round(at), scenes };
}

/**
 * Make the voice-over of the design being worked on. `canvas` = the design as it was when this was
 * asked for (it gives the slide numbers their meaning), `settings` = the voice (voiceSettings).
 */
export async function makeVoiceOver(canvas: CanvasState, input: VoiceOverInput, settings: TtsSettings, onProgress: (fraction: number) => void = () => undefined): Promise<VoiceOverResult> {
  const wanted = [...input.scenes].sort((a, b) => a.slide - b.slide);
  const recordings: Recording[] = [];
  let result: VoiceOverResult;
  try {
    for (const [i, scene] of wanted.entries()) {
      const audio = await speakWith(settings, scene.say || scene.text, { trim: true, title: scene.text }).catch((err: unknown) => {
        throw err instanceof VideoError ? new VideoError(`Scene ${scene.slide}: ${err.message}`, err.status) : err;
      });
      recordings.push({ slideId: canvas.slides[scene.slide - 1]!.id, audio });
      onProgress((i + 1) / wanted.length);
    }
    for (const { audio } of recordings) await placeUpload(audio.src, 'asset');
    result = await changeCanvas((now) => placeVoiceOver(now, recordings, input.fitScenes));
  } catch (err) {
    await Promise.all(recordings.map(({ audio }) => removeAudio(audio.src)));
    throw err;
  }
  // The Sound tab shows the script the voice-over was made from.
  await saveScript(currentDesignId(), wanted.map((scene) => scene.text.replace(/\s+/g, ' ')).join('\n')).catch((err) => console.error('[voice-over]', err));
  return result;
}
