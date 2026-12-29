/**
 * Music made on this computer for the video of the active design (lib/music.ts).
 *
 * GET  /api/music -> { moods: [{ id, name }], settings: { mood, volume, engine, provider, model, style, api } }
 *   api: { ready, reason, providerLabel, hasKey, keyHint } (the paid service; its key is never sent back)
 * POST /api/music -> actions:
 *   { mood?, seed?, engine? }  `engine` "local" (composed on this computer) or "api" (the
 *       paid service of the settings; `prompt` in the answer is what it was asked for); left out = the
 *       engine chosen in the settings. Makes music as long as the video, in time with its scenes (mood left out =
 *       the one in the settings); the sound file goes into the Assets folder of the uploads
 *       -> { src, duration, name, folder, bpm, volume } (`volume` = the one in the settings)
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
import { MOODS, MOOD_IDS, generateMusic, generateMusicApi, musicSettingsChangeSchema, publicMusicSettings, readMusicSettings, saveMusicSettings } from '../../lib/music.ts';
import { VideoError } from '../../lib/videos.ts';

export const prerender = false;

const bodySchema = z.union([
  musicSettingsChangeSchema.extend({ action: z.literal('settings') }),
  z.object({ engine: z.enum(['local', 'api']).optional(), mood: z.enum(MOOD_IDS).optional(), seed: z.number().int().min(0).max(2 ** 31).optional() }),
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
    const settings = await readMusicSettings();
    const mood = body.mood ?? settings.mood;
    const engine = body.engine ?? settings.engine;
    const audio = engine === 'api' ? await generateMusicApi(await readCanvas(), mood) : await generateMusic(await readCanvas(), mood, body.seed);
    const folder = await placeUpload(audio.src, 'asset');
    return json({ ...audio, folder, volume: settings.volume, engine }, 201);
  } catch (err) {
    if (err instanceof VideoError) return json({ error: err.message }, err.status);
    throw err;
  } finally {
    busy = false;
  }
};
