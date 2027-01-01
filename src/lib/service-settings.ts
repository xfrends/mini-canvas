/**
 * The keys of the services the owner sets in the Settings page, besides those for the voice-over
 * (lib/tts.ts) and the music (lib/music.ts): stock photos, and speech to text.
 *
 * Stored in data/services.json, readable by this user only. What is set there wins; whatever is
 * not falls back to the variables in .env, where these settings used to be. Read on every use, so
 * a change counts at once, also in the agent's tool server. Read synchronously: it is one small file.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { changesOf } from './changes.ts';
import './env.ts';
import { dataPath, writeJsonAtomic } from './store.ts';

const text = (max: number) => z.string().trim().max(max);
/** A key is sent in a header: one word, nothing outside ASCII. */
const key = text(400).regex(/^[\x21-\x7e]*$/, 'A key has no spaces or special characters.');

/** '' = not set here. */
const settingsSchema = z.object({
  pexelsKey: key.default(''),
  unsplashKey: key.default(''),
  /** '' = the one installed on this computer if it is, else the service. */
  transcribeEngine: z.enum(['', 'local', 'api']).default(''),
  transcribeKey: key.default(''),
  /** Address and model of the service `transcribeKey` is for; '' = OpenAI's. */
  transcribeUrl: text(400).regex(/^(https?:\/\/\S+)?$/i, 'The service address must start with https://.').default(''),
  transcribeModel: text(120).default(''),
});
type Settings = z.infer<typeof settingsSchema>;
/** A key left out = keep the stored one; '' = forget it. */
export const serviceChangeSchema = changesOf(settingsSchema);

export const TRANSCRIBE_DEFAULT = { url: 'https://api.openai.com/v1/audio/transcriptions', model: 'whisper-1' };

const file = () => dataPath('services.json');
const env = (name: string) => process.env[name]?.trim() ?? '';

function stored(): Settings {
  try {
    return settingsSchema.parse(JSON.parse(readFileSync(file(), 'utf8')));
  } catch {
    return settingsSchema.parse({});
  }
}

let queue: Promise<unknown> = Promise.resolve();

export function saveServices(change: z.infer<typeof serviceChangeSchema>): Promise<void> {
  const task = queue.then(async () => {
    const before = stored();
    const next = { ...before, ...change };
    // A key belongs to one service: never send it to another.
    if (next.transcribeUrl !== before.transcribeUrl && change.transcribeKey === undefined) next.transcribeKey = '';
    await writeJsonAtomic(file(), next, 0o600);
  });
  queue = task.catch(() => undefined);
  return task;
}

export function stockKeys(): { pexels: string; unsplash: string } {
  const { pexelsKey, unsplashKey } = stored();
  return { pexels: pexelsKey || env('PEXELS_API_KEY'), unsplash: unsplashKey || env('UNSPLASH_ACCESS_KEY') };
}

/** The speech-to-text service. A key comes with its own address and model: one from .env is not sent to an address set in Settings. */
export function transcribeService(): { key: string; url: string; model: string } {
  const { transcribeKey, transcribeUrl, transcribeModel } = stored();
  return transcribeKey
    ? { key: transcribeKey, url: transcribeUrl || TRANSCRIBE_DEFAULT.url, model: transcribeModel || TRANSCRIBE_DEFAULT.model }
    : { key: env('TRANSCRIBE_API_KEY'), url: env('TRANSCRIBE_API_URL') || TRANSCRIBE_DEFAULT.url, model: env('TRANSCRIBE_API_MODEL') || TRANSCRIBE_DEFAULT.model };
}

/** Which engine the owner wants; '' = no preference. */
export function wantedTranscribeEngine(): Settings['transcribeEngine'] {
  const fromEnv = env('TRANSCRIBE_ENGINE').toLowerCase();
  return stored().transcribeEngine || (fromEnv === 'local' || fromEnv === 'api' ? fromEnv : '');
}

/** What the browser may know of a key: where it is set and its last characters. */
const keyStatus = (here: string, name: string) => {
  const value = here || env(name);
  return { from: here ? ('settings' as const) : value ? ('env' as const) : null, hint: value ? `…${value.slice(-4)}` : '' };
};

export function publicServices() {
  const { pexelsKey, unsplashKey, transcribeKey, transcribeUrl, transcribeModel } = stored();
  return {
    pexels: keyStatus(pexelsKey, 'PEXELS_API_KEY'),
    unsplash: keyStatus(unsplashKey, 'UNSPLASH_ACCESS_KEY'),
    transcribe: { ...keyStatus(transcribeKey, 'TRANSCRIBE_API_KEY'), url: transcribeUrl, model: transcribeModel },
  };
}
