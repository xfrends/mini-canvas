/**
 * Music made on this computer for the video of the active design (lib/music.ts).
 *
 * GET  /api/music -> { moods: [{ id, name }], settings: { mood, volume, engine, provider, model, style, api } }
 *   api: { ready, reason, providerLabel, hasKey, keyHint } (the paid service; its key is never sent back)
 * POST /api/music -> actions:
 *   { mood?, seed?, energy?, bpm?, sfx?, engine? }  `engine` "local" (composed on this computer) or "api" (the
 *       paid service of the settings; `prompt` in the answer is what it was asked for); left out = the
 *       engine chosen in the settings. Makes music as long as the video, in time with its scenes (mood left out =
 *       the one in the settings); the sound file goes into the Assets folder of the uploads
 *       -> { src, duration, name, folder, seed, bpm, volume, effects } (`volume` = the one in the settings;
 *       `effects` = the sound effects as a file of their own, or null; not made unless `sfx` is true)
 *   { ..., preview: true }  the same music made on this computer, to listen to: MP3 bytes, nothing is
 *       stored. The header X-Music-Seed has the seed that makes it again.
 *   { action: "settings", mood?, volume?, engine?, provider?, apiKey?, model?, style? }  change the settings (the Settings page) -> as GET
 *
 * The file is not put on the video here: the caller does that with POST /api/canvas
 * { action: "set_music" }.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { requireMainUser } from '../../lib/context.ts';
import { readCanvas } from '../../lib/canvas.ts';
import { json, readJsonBody } from '../../lib/http.ts';
import { placeUpload } from '../../lib/library.ts';
import { MOODS, MOOD_IDS, makeMusic, previewMusic, musicSettingsChangeSchema, publicMusicSettings, readMusicSettings, saveMusicSettings } from '../../lib/music.ts';
import { VideoError } from '../../lib/videos.ts';

export const prerender = false;

const bodySchema = z.union([
  musicSettingsChangeSchema.extend({ action: z.literal('settings') }),
  z.object({
    engine: z.enum(['local', 'api']).optional(),
    mood: z.enum(MOOD_IDS).optional(),
    seed: z.number().int().min(0).max(2 ** 31).optional(),
    energy: z.number().min(0).max(1).optional(),
    bpm: z.number().min(50).max(180).optional(),
    sfx: z.boolean().optional(),
    preview: z.boolean().optional(),
  }),
]);

const status = async () => ({ moods: MOOD_IDS.map((id) => ({ id, name: MOODS[id] })), settings: publicMusicSettings(await readMusicSettings()) });

export const GET: APIRoute = async () => json(await status());

// One at a time: composing keeps a core busy for a moment.
let busy = false;

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid mood or settings.' }, 400);
  const body = parsed.data;
  if ('action' in body) {
    requireMainUser();
    const { action: _action, ...change } = body;
    await saveMusicSettings(change);
    return json(await status());
  }
  if (busy) return json({ error: 'Music is already being made. Wait for it to finish.' }, 409);
  busy = true;
  try {
    const state = await readCanvas();
    const { preview, ...wanted } = body;
    if (preview) {
      const { mood = (await readMusicSettings()).mood, seed, energy, bpm, sfx } = wanted;
      const { mp3, plan } = await previewMusic(state, { mood, seed, energy, bpm, sfx });
      return new Response(new Uint8Array(mp3), { headers: { 'content-type': 'audio/mpeg', 'cache-control': 'no-store', 'x-music-seed': String(plan.seed) } });
    }
    const { audio, effects, plan, prompt, volume, engine } = await makeMusic(state, wanted);
    const folder = await placeUpload(audio.src, 'asset');
    if (effects) await placeUpload(effects.src, 'asset');
    return json({ ...audio, ...(plan ? { seed: plan.seed, bpm: plan.bpm } : { prompt }), effects, folder, volume, engine }, 201);
  } catch (err) {
    if (err instanceof VideoError) return json({ error: err.message }, err.status);
    throw err;
  } finally {
    busy = false;
  }
};
