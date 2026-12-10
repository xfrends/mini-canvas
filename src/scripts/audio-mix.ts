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
 * plays from and until.
 */
export function duckAt(t: number, from: number, until: number): number {
  const ramp = DUCK_RAMP_SECONDS;
  if (t <= from - ramp || t >= until + ramp) return 1;
  if (t < from) return 1 - (1 - DUCK_LEVEL) * ((t - (from - ramp)) / ramp);
  if (t > until) return DUCK_LEVEL + (1 - DUCK_LEVEL) * ((t - until) / ramp);
  return DUCK_LEVEL;
}
