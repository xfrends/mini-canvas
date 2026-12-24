/**
 * Looking at an uploaded video without playing it: still frames spread over its length and the
 * moments the picture cuts. The agent cannot watch a clip, so this (plus the transcript) is how
 * it learns the pacing and look of a reference video or what is in raw footage.
 */
import { ffmpegBin, runTool } from './videos.ts';

/** Longest side of a sampled frame, in px: enough to read on-screen text, small enough to send several. */
const FRAME_SIDE = 640;
/** How different two frames must be (0..1) to count as a cut. */
const CUT_THRESHOLD = 0.3;
/** Cuts closer together than this are one cut (a flash or a fast transition). */
const MIN_SHOT_SECONDS = 0.25;

/** `count` moments spread evenly over [from, to], each in the middle of its stretch. */
export function frameTimes(from: number, to: number, count: number): number[] {
  const span = Math.max(0, to - from);
  return Array.from({ length: count }, (_, i) => Math.round((from + (span * (i + 0.5)) / count) * 100) / 100);
}

/** One JPEG per moment (seconds of the clip), scaled down; a moment that cannot be read gives null. */
export function sampleFrames(file: string, times: number[]): Promise<(Buffer | null)[]> {
  const scale = `scale='if(gt(iw,ih),${FRAME_SIDE},-2)':'if(gt(iw,ih),-2,${FRAME_SIDE})'`;
  return Promise.all(
    times.map((t) =>
      runTool(
        ffmpegBin(),
        ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', scale, '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '5', '-'],
        60_000,
      ).then(
        (bytes) => (bytes.length > 0 ? bytes : null),
        () => null,
      ),
    ),
  );
}

/**
 * Seconds of the clip at which the picture cuts to another shot, within [from, to].
 * Null if the clip could not be analyzed in time (the caller then goes without).
 */
export async function sceneCuts(file: string, from: number, to: number): Promise<number[] | null> {
  try {
    const out = await runTool(
      ffmpegBin(),
      [
        '-v', 'error', '-ss', String(from), '-t', String(Math.max(0.1, to - from)), '-i', file, '-an',
        // Small frames are enough to tell shots apart and much faster to compare.
        '-vf', `scale=320:-2,select='gt(scene,${CUT_THRESHOLD})',metadata=print:file=-`,
        '-f', 'null', '-',
      ],
      120_000,
    );
    const cuts: number[] = [];
    for (const match of out.toString('utf8').matchAll(/pts_time:([\d.]+)/g)) {
      const t = Math.round((from + Number(match[1])) * 100) / 100;
      if (t - (cuts[cuts.length - 1] ?? from) >= MIN_SHOT_SECONDS) cuts.push(t);
    }
    return cuts;
  } catch {
    return null;
  }
}
