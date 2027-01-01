/**
 * Storage for uploaded video clips in data/videos/, and the ffmpeg/ffprobe calls around them.
 *
 * A clip is accepted only if ffprobe finds a video stream in it. Clips a browser can already
 * play (H.264 in MP4, VP8/VP9/AV1 in WebM) are stored as they are; anything else (HEVC from a
 * phone, QuickTime, AVI, ...) is converted to H.264/AAC MP4 once, at upload. Every clip gets a
 * poster frame in the image uploads and a small JSON file with its length and size.
 *
 * ffmpeg and ffprobe come from PATH; FFMPEG_BIN / FFPROBE_BIN override them.
 */
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { imageSize } from './images.ts';
import { dataPath } from './store.ts';
import { saveUpload, uploadSrc } from './uploads.ts';

export const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
/** Longest clip accepted, in seconds. */
export const MAX_VIDEO_SECONDS = 60 * 60;

export const ffmpegBin = () => process.env.FFMPEG_BIN ?? 'ffmpeg';
export const ffprobeBin = () => process.env.FFPROBE_BIN ?? 'ffprobe';

const MIME: Record<string, string> = { mp4: 'video/mp4', webm: 'video/webm' };
/** Valid file names: lowercase letters/digits + a known extension (prevents path traversal). */
const NAME_RE = /^[a-z0-9]+\.(mp4|webm)$/;

const videosDir = () => dataPath('videos');
export const videoSrc = (name: string) => `/api/videos/${name}`;

/** A problem with a clip whose message is safe to show to the user. */
export class VideoError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface VideoInfo {
  /** Path of the clip, as used in a video element's `video` field. */
  video: string;
  /** Path of its poster frame (an uploaded image), as used in the element's `src`. */
  poster: string;
  /** Length in seconds. */
  duration: number;
  /** Size in px as it is shown (after any rotation stored in the file). */
  width: number;
  height: number;
  hasAudio: boolean;
  /** File name it was uploaded with ("" if unknown: clips from before names were kept). */
  name?: string;
}

/** Run a tool without a shell; resolves with stdout, rejects with the tail of stderr. */
export function runTool(bin: string, args: string[], timeoutMs = 10 * 60 * 1000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return reject(new VideoError(`\`${path.basename(bin)}\` is not installed on this computer. Install ffmpeg to work with video.`, 501));
      }
      reject(new Error(`${path.basename(bin)} failed: ${stderr.toString('utf8').trim().split('\n').slice(-3).join(' | ')}`));
    });
  });
}

/** Run a tool whose findings are in its log (ffmpeg's measuring filters); resolves with its stderr. */
export function toolLog(bin: string, args: string[], timeoutMs = 10 * 60 * 1000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err) reject(new Error(`${path.basename(bin)} failed: ${stderr.trim().split('\n').slice(-3).join(' | ')}`));
      else resolve(stderr);
    });
  });
}

/** True if ffmpeg can be run (video upload and export need it). */
export async function videoToolsAvailable(): Promise<boolean> {
  try {
    await runTool(ffmpegBin(), ['-version'], 10_000);
    return true;
  } catch {
    return false;
  }
}

interface Probe {
  duration: number;
  videoCodec: string;
  hasAudio: boolean;
  /** Container names as ffprobe reports them, e.g. "mov,mp4,m4a,3gp,3g2,mj2". */
  format: string;
}

async function probe(file: string): Promise<Probe | null> {
  let parsed: { streams?: { codec_type?: string; codec_name?: string }[]; format?: { duration?: string; format_name?: string } };
  try {
    const out = await runTool(
      ffprobeBin(),
      ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:format=duration,format_name', '-of', 'json', file],
      60_000,
    );
    parsed = JSON.parse(out.toString('utf8'));
  } catch (err) {
    if (err instanceof VideoError) throw err;
    return null; // not a media file ffprobe can read
  }
  // Cover art in an audio file counts as a "video" stream with an image codec; that is not a clip.
  const video = parsed.streams?.find((s) => s.codec_type === 'video' && !['mjpeg', 'png', 'bmp', 'gif'].includes(s.codec_name ?? ''));
  const duration = Number(parsed.format?.duration);
  if (!video || !(duration > 0)) return null;
  return {
    duration,
    videoCodec: video.codec_name ?? '',
    hasAudio: Boolean(parsed.streams?.some((s) => s.codec_type === 'audio')),
    format: parsed.format?.format_name ?? '',
  };
}

/** The container to keep the clip in if a browser plays it as it is; null = convert it. */
function playableAs(info: Probe): 'mp4' | 'webm' | null {
  if (info.format.includes('mp4') && info.videoCodec === 'h264') return 'mp4';
  if (info.format.includes('webm') && ['vp8', 'vp9', 'av1'].includes(info.videoCodec)) return 'webm';
  return null;
}

const metaFile = (name: string) => path.join(videosDir(), `${name}.json`);

/**
 * Save an uploaded clip from a request body. The body is written to disk as it arrives (never
 * held in memory) and cut off at MAX_VIDEO_BYTES.
 */
export async function saveVideo(body: ReadableStream<Uint8Array>, uploadedAs = ''): Promise<VideoInfo> {
  await mkdir(videosDir(), { recursive: true });
  const id = `${Date.now().toString(36)}${randomBytes(8).toString('hex')}`;
  const incoming = path.join(videosDir(), `${id}.upload`);
  let converted: string | null = null;
  try {
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        done(received > MAX_VIDEO_BYTES ? new VideoError('Maximum video size is 500 MB.', 413) : null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), limit, createWriteStream(incoming));
    if (received === 0) throw new VideoError('Empty file.');

    const info = await probe(incoming);
    if (!info) throw new VideoError('This file is not a video that can be read. Use MP4, MOV, or WebM.', 415);
    if (info.duration > MAX_VIDEO_SECONDS) throw new VideoError('Maximum video length is 60 minutes.', 413);

    let ext = playableAs(info);
    if (!ext) {
      // Convert once to what every browser plays: H.264 + AAC in MP4, with even dimensions.
      ext = 'mp4';
      converted = path.join(videosDir(), `${id}.converting.mp4`);
      await runTool(
        ffmpegBin(),
        [
          '-v', 'error', '-y', '-i', incoming,
          '-map', '0:v:0', '-map', '0:a:0?',
          '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-b:a', '160k',
          '-movflags', '+faststart',
          converted,
        ],
        30 * 60 * 1000,
      );
    }
    const name = `${id}.${ext}`;
    const file = path.join(videosDir(), name);
    await rename(converted ?? incoming, file);
    converted = null;

    // Poster: a frame a moment into the clip (the very first frame is often black).
    const at = Math.min(1, info.duration / 2);
    const frame = await runTool(
      ffmpegBin(),
      ['-v', 'error', '-ss', at.toFixed(3), '-i', file, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-'],
      60_000,
    );
    const posterName = await saveUpload(new Uint8Array(frame));
    const size = imageSize(new Uint8Array(frame));
    if (!posterName || !size) {
      await rm(file, { force: true });
      throw new VideoError('Could not read a picture from this video.', 415);
    }
    const result: VideoInfo = {
      video: videoSrc(name),
      poster: uploadSrc(posterName),
      duration: Math.round(info.duration * 100) / 100,
      width: size.width,
      height: size.height,
      hasAudio: info.hasAudio,
      // Control characters out, and short enough to show in a list.
      name: uploadedAs.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120),
    };
    await writeFile(metaFile(name), JSON.stringify(result, null, 2) + '\n', 'utf8');
    return result;
  } finally {
    await rm(incoming, { force: true });
    if (converted) await rm(converted, { force: true });
  }
}

const nameOf = (src: string) => src.slice(src.lastIndexOf('/') + 1);

/** Absolute file path for a clip `src`; null if the src is invalid or the file doesn't exist. */
export async function videoFileOf(src: string): Promise<string | null> {
  const name = nameOf(src);
  if (!NAME_RE.test(name)) return null;
  const file = path.join(path.resolve(videosDir()), name);
  try {
    return (await stat(file)).isFile() ? file : null;
  } catch {
    return null;
  }
}

/** Length, size and poster of an uploaded clip; null if it doesn't exist. */
export async function videoInfo(src: string): Promise<VideoInfo | null> {
  const name = nameOf(src);
  if (!NAME_RE.test(name)) return null;
  try {
    return JSON.parse(await readFile(metaFile(name), 'utf8')) as VideoInfo;
  } catch {
    return null;
  }
}

/** Uploaded clips, newest first. */
export async function listVideos(): Promise<VideoInfo[]> {
  let names: string[];
  try {
    names = (await readdir(videosDir())).filter((n) => NAME_RE.test(n));
  } catch {
    return [];
  }
  const found = await Promise.all(
    names.map(async (name) => ({
      info: await videoInfo(name),
      time: (await stat(path.join(videosDir(), name))).mtimeMs,
    })),
  );
  return found
    .filter((f): f is { info: VideoInfo; time: number } => f.info !== null)
    .sort((a, b) => b.time - a.time)
    .map((f) => f.info);
}

/**
 * A clip as an HTTP response, honoring a `Range` header: the browser's video player asks for
 * byte ranges to seek, and will not seek at all without them.
 */
export async function videoResponse(name: string, rangeHeader: string | null): Promise<Response> {
  if (!NAME_RE.test(name)) return new Response('Not found', { status: 404 });
  return rangeResponse(path.join(videosDir(), name), MIME[name.split('.').pop()!]!, rangeHeader);
}

/** A media file as an HTTP response that honors `Range` (shared with lib/audio.ts). */
export async function rangeResponse(file: string, mime: string, rangeHeader: string | null): Promise<Response> {
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const headers: Record<string, string> = {
    'content-type': mime,
    'accept-ranges': 'bytes',
    // File names are unique per upload, so long caching is safe.
    'cache-control': 'private, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  };
  const range = rangeHeader?.match(/^bytes=(\d*)-(\d*)$/);
  let start = 0;
  let end = size - 1;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), size - 1);
    } else {
      start = Math.max(0, size - Number(range[2])); // "bytes=-N": the last N bytes
    }
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    }
    headers['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['content-length'] = String(end - start + 1);
  const stream = Readable.toWeb(createReadStream(file, { start, end })) as unknown as ReadableStream;
  return new Response(stream, { status: range ? 206 : 200, headers });
}
