/**
 * How the music gives way to the voice-over. No DOM and no Node here: the browser preview
 * (video.ts) and the export (lib/export-video.ts) both use it, so they sound the same.
 */

/** How loud the music stays under a voice-over that ducks it (a share of its own volume). */
export const DUCK_LEVEL = 0.3;
/** Seconds over which the music goes down before, and comes back after, the voice. */
export const DUCK_RAMP_SECONDS = 0.4;

/**
 * Loudness of the music (a share of its own volume) at `t` seconds, given the seconds the voice
 * plays from and until, and how loud the music stays under it (`level`).
 */
export function duckAt(t: number, from: number, until: number, level = DUCK_LEVEL): number {
  const ramp = DUCK_RAMP_SECONDS;
  if (t <= from - ramp || t >= until + ramp) return 1;
  if (t < from) return 1 - (1 - level) * ((t - (from - ramp)) / ramp);
  if (t > until) return level + (1 - level) * ((t - until) / ramp);
  return level;
}

/**
 * Fade in and out of a sound that plays from `from` until `until` seconds: its loudness at `t` as
 * a share of its own volume (1 between the fades).
 */
export function fadeAt(t: number, from: number, until: number, fadeIn: number, fadeOut: number): number {
  const rise = fadeIn > 0 ? (t - from) / fadeIn : 1;
  const fall = fadeOut > 0 ? (until - t) / fadeOut : 1;
  return Math.max(0, Math.min(1, rise, fall));
}

/** What the timing of a music clip needs (see musicSchema in lib/canvas.ts). */
export interface MusicTiming {
  start: number;
  offset: number;
  length: number;
  loop?: boolean;
  /** Length of its file in seconds (0 = not known). */
  duration: number;
}

/**
 * The seconds of the video a music clip plays in, [from, until): from its start for its length
 * (0 = to the end of the video), and no longer than its file has sound after `offset` unless it
 * loops. `fileSeconds` = the real length of the file when known better than `duration`.
 */
export function musicSpan(clip: MusicTiming, total: number, fileSeconds = clip.duration): { from: number; until: number } {
  const from = Math.min(Math.max(0, clip.start), total);
  let until = clip.length > 0 ? from + clip.length : total;
  if (!clip.loop && fileSeconds > 0) until = Math.min(until, from + Math.max(0, fileSeconds - clip.offset));
  return { from, until: Math.max(from, Math.min(total, until)) };
}

/** The second of its file a music clip plays at second `t` of the video. */
export function musicFileTime(clip: MusicTiming, t: number, fileSeconds = clip.duration): number {
  const at = clip.offset + Math.max(0, t - clip.start);
  return clip.loop && fileSeconds > 0 ? at % fileSeconds : at;
}
