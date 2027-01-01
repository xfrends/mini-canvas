/**
 * Storage for background music in data/audio/.
 *
 * Any file ffprobe finds an audio stream in is accepted (MP3, WAV, M4A, OGG, or the sound of a
 * video) and converted once to AAC in an .m4a file, which every browser plays and ffmpeg mixes.
 */
import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dataPath } from './store.ts';
import { VideoError, ffmpegBin, ffprobeBin, rangeResponse, runTool } from './videos.ts';

export const MAX_AUDIO_BYTES = 100 * 1024 * 1024;

/** Valid file names: lowercase letters/digits + .m4a (prevents path traversal). */
const NAME_RE = /^[a-z0-9]+\.m4a$/;
const audioDir = () => dataPath('audio');

export interface AudioInfo {
  /** Path of the file, as used in the canvas's `music.src`. */
  src: string;
  /** Length in seconds (0 = not known). */
  duration: number;
  /** Name of the file the user uploaded, without its extension. */
  name: string;
}

const metaFile = (name: string) => path.join(audioDir(), `${name}.json`);

/** Save uploaded music from a request body (written to disk as it arrives, cut off at 100 MB). */
export async function saveAudio(body: ReadableStream<Uint8Array>, name = ''): Promise<AudioInfo> {
  await mkdir(audioDir(), { recursive: true });
  const id = `${Date.now().toString(36)}${randomBytes(8).toString('hex')}`;
  const incoming = path.join(audioDir(), `${id}.upload`);
  const file = path.join(audioDir(), `${id}.m4a`);
  try {
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        done(received > MAX_AUDIO_BYTES ? new VideoError('Maximum music size is 100 MB.', 413) : null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), limit, createWriteStream(incoming));
    if (received === 0) throw new VideoError('Empty file.');

    let hasAudio = false;
    try {
      const out = await runTool(ffprobeBin(), ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', incoming], 60_000);
      hasAudio = out.toString('utf8').trim() !== '';
    } catch (err) {
      if (err instanceof VideoError) throw err;
    }
    if (!hasAudio) throw new VideoError('This file has no sound that can be read. Use MP3, WAV, M4A, or OGG.', 415);

    await runTool(ffmpegBin(), ['-v', 'error', '-y', '-i', incoming, '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', file]);
    const length = await runTool(ffprobeBin(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], 60_000);
    const info: AudioInfo = {
      src: `/api/audio/${id}.m4a`,
      duration: Math.round(Number(length.toString('utf8')) * 100) / 100,
      name: name.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120),
    };
    await writeFile(metaFile(`${id}.m4a`), JSON.stringify(info, null, 2) + '\n', 'utf8');
    return info;
  } catch (err) {
    await rm(file, { force: true });
    throw err;
  } finally {
    await rm(incoming, { force: true });
  }
}

/** Remove a stored sound file that turned out not to be needed. */
export async function removeAudio(src: string): Promise<void> {
  const name = src.slice(src.lastIndexOf('/') + 1);
  if (!NAME_RE.test(name)) return;
  await Promise.all([rm(path.join(audioDir(), name), { force: true }), rm(metaFile(name), { force: true })]);
}

/** Length of a sound file in seconds (0 if it cannot be read). */
export async function audioSeconds(file: string): Promise<number> {
  try {
    const out = await runTool(ffprobeBin(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], 60_000);
    const length = Number(out.toString('utf8'));
    return length > 0 ? length : 0;
  } catch {
    return 0;
  }
}

/** Uploaded music, newest first. Files saved before names were kept have an empty name. */
export async function listAudio(): Promise<AudioInfo[]> {
  let names: string[];
  try {
    names = (await readdir(audioDir())).filter((n) => NAME_RE.test(n));
  } catch {
    return [];
  }
  const found = await Promise.all(
    names.map(async (name) => {
      let info: AudioInfo = { src: `/api/audio/${name}`, duration: 0, name: '' };
      try {
        info = { ...info, ...(JSON.parse(await readFile(metaFile(name), 'utf8')) as Partial<AudioInfo>), src: info.src };
      } catch {
        /* no details saved for this file */
      }
      return { info, time: (await stat(path.join(audioDir(), name))).mtimeMs };
    }),
  );
  return found.sort((a, b) => b.time - a.time).map((f) => f.info);
}

/** Absolute file path for a music `src`; null if the src is invalid or the file doesn't exist. */
export async function audioFileOf(src: string): Promise<string | null> {
  const name = src.slice(src.lastIndexOf('/') + 1);
  if (!NAME_RE.test(name)) return null;
  const file = path.join(path.resolve(audioDir()), name);
  try {
    return (await stat(file)).isFile() ? file : null;
  } catch {
    return null;
  }
}

/** A music file as an HTTP response, with byte ranges so the preview can seek. */
export function audioResponse(name: string, rangeHeader: string | null): Promise<Response> | Response {
  if (!NAME_RE.test(name)) return new Response('Not found', { status: 404 });
  return rangeResponse(path.join(audioDir(), name), 'audio/mp4', rangeHeader);
}
