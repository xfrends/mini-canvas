/**
 * Music made for a design and put on it in one go (the API's POST /designs/:id/music): as long as
 * the whole video, in place of everything that was on the music track.
 */
import { z } from 'zod';
import { changeCanvas, musicListSchema, musicSchema, readCanvas } from './canvas.ts';
import { placeUpload } from './library.ts';
import { MOOD_IDS, makeMusic } from './music.ts';

export const musicRequestSchema = z.object({
  mood: z.enum(MOOD_IDS),
  energy: z.number().min(0).max(1).optional(),
  bpm: z.number().min(50).max(180).optional(),
  seed: z.number().int().min(0).max(2 ** 31).optional(),
  sfx: z.boolean().default(false),
  /** Left out = the volume in the settings. */
  volume: musicSchema.shape.volume.removeDefault().optional(),
  lowerUnderVoice: z.boolean().default(true),
  fadeIn: musicSchema.shape.fadeIn,
  fadeOut: musicSchema.shape.fadeOut,
  engine: z.enum(['local', 'api']).optional(),
});
export type MusicTrackInput = z.infer<typeof musicRequestSchema>;

/** Make the music for the design being worked on and make it its whole music track. */
export async function makeMusicTrack(input: MusicTrackInput) {
  const { volume: wanted, lowerUnderVoice, fadeIn, fadeOut, ...request } = input;
  const made = await makeMusic(await readCanvas(), request);
  const { audio, effects, plan } = made;
  const volume = wanted ?? made.volume;
  await placeUpload(audio.src, 'asset');
  if (effects) await placeUpload(effects.src, 'asset');
  const clip = ({ src, name, duration }: typeof audio, fades: { fadeIn: number; fadeOut: number }) => ({ src, name, duration, volume, ...fades });
  const total = await changeCanvas((canvas) => {
    canvas.music = musicListSchema.parse([clip(audio, { fadeIn, fadeOut }), ...(effects ? [clip(effects, { fadeIn: 0, fadeOut: 0 })] : [])]);
    for (const voice of canvas.voice) voice.duck = lowerUnderVoice;
    return canvas.slides.reduce((sum, slide) => sum + slide.duration, 0);
  });
  return {
    total,
    src: audio.src,
    duration: audio.duration,
    volume,
    mood: made.mood,
    engine: made.engine,
    ...(plan ? { seed: plan.seed, ...(plan.bpm ? { bpm: plan.bpm } : {}) } : {}),
    effects: effects && { src: effects.src, duration: effects.duration, sounds: effects.count },
  };
}
