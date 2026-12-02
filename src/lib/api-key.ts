/**
 * API key for /api/v1 (used by other applications on this computer).
 *
 * This is the app's own key, not a credential of any agent CLI.
 * Its source: the CANVAS_API_KEY environment variable, or data/api-key.json, which
 * is created automatically the first time it is needed.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { dataPath, readJson, writeJsonAtomic } from './store.ts';
import './env.ts';

const MIN_LENGTH = 16;
const fileSchema = z.object({ key: z.string().min(MIN_LENGTH) });

let cached: Promise<string> | undefined;

/** The API key in effect; created and saved if there isn't one yet. */
export function getApiKey(): Promise<string> {
  cached ??= (async () => {
    const fromEnv = process.env.CANVAS_API_KEY?.trim();
    if (fromEnv && fromEnv.length >= MIN_LENGTH) return fromEnv;
    const file = dataPath('api-key.json');
    const stored = fileSchema.safeParse(await readJson(file));
    if (stored.success) return stored.data.key;
    const key = `mc_${randomBytes(24).toString('base64url')}`;
    await writeJsonAtomic(file, { key });
    return key;
  })();
  return cached;
}

const digest = (value: string) => createHash('sha256').update(value).digest();

/** True if the request carries the correct key (Authorization: Bearer ... or X-API-Key). */
export async function isAuthorized(request: Request): Promise<boolean> {
  const bearer = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  const given = (bearer ?? request.headers.get('x-api-key') ?? '').trim();
  if (!given) return false;
  // Compare the hashes: the length is always the same, and the timing doesn't leak the key's contents.
  return timingSafeEqual(digest(given), digest(await getApiKey()));
}
