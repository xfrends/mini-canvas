/**
 * Sound effects for what moves on screen (lib/cues.ts): a whoosh under a change of scene, a pop
 * when something pops in, a click when the cursor clicks, soft ticks under words that appear one
 * by one, an impact when the camera punches in. Quiet on purpose: they are felt more than heard.
 */
import type { Cue, CueKind } from '../cues.ts';
import { Bus, RATE, breathe, falling, hz, noise, random, shot } from './dsp.ts';

const fall = (t: number, seconds: number) => Math.exp(-t / seconds);

/** Highest sample of the finished track. */
const PEAK = 10 ** (-7 / 20);
/** The least time between two sounds of a kind; those closer are left out. */
const GAP: Record<CueKind, number> = { scene: 0.5, punch: 0.4, click: 0.12, pop: 0.12, move: 0.22, type: 0.07 };
const GAIN: Record<CueKind, number> = { scene: 0.5, punch: 0.9, click: 0.6, pop: 0.4, move: 0.2, type: 0.13 };

/** A sound, and how many seconds into it its moment comes (a whoosh swells before the cut). */
interface Effect {
  sound: Bus;
  moment: number;
}

function whoosh(rand: () => number, before: number, after: number, top: number): Effect {
  const n = noise(rand, 'band', (t) => (t < before ? 300 * (top / 300) ** (t / before) : top * 0.25 ** ((t - before) / after)), 0.3, true);
  const sound = shot(before + after, (t) => {
    const [l, r] = n(t);
    const env = t < before ? (t / before) ** 2.4 : (1 - (t - before) / after) ** 2.2;
    // It passes from left to right.
    const side = t / (before + after);
    return [l * env * (1.2 - 0.7 * side), r * env * (0.5 + 0.7 * side)];
  });
  return { sound, moment: before };
}

function build(kind: CueKind, rand: () => number, key: number): Effect {
  switch (kind) {
    case 'scene':
      return whoosh(rand, 0.32, 0.4, 2600 + 900 * rand());
    case 'move':
      return whoosh(rand, 0.05, 0.22, 1500 + 700 * rand());
    case 'punch': {
      const low = falling(40, 170, 0.045);
      const n = noise(rand, 'low', (t) => 2500 * fall(t, 0.08) + 120, 0, true);
      return {
        moment: 0,
        sound: shot(1.4, (t) => {
          const [l, r] = n(t);
          const deep = Math.tanh(low(t) * fall(t, 0.32) * 1.8) * Math.min(1, t / 0.0015);
          return [deep + l * fall(t, 0.12) * 0.7, deep + r * fall(t, 0.12) * 0.7];
        }),
      };
    }
    case 'click': {
      // Down, and up again a moment later.
      const n = noise(rand, 'band', () => 3400, 0.4);
      const body = falling(420, 1100, 0.004);
      return {
        moment: 0,
        sound: shot(0.16, (t) => {
          const up = t - 0.085;
          const press = (n(t)[0] * 1.1 + body(t) * 0.5) * fall(t, 0.006);
          return press + (up > 0 ? n(t)[0] * 0.6 * fall(up, 0.004) : 0);
        }),
      };
    }
    case 'pop': {
      const f = hz(key + 24 + [0, 7, 12][Math.floor(rand() * 3)]!);
      const tone = falling(f, f * 0.55, 0.022); // starts lower: it jumps up
      return { moment: 0, sound: shot(0.22, (t) => tone(t) * fall(t, 0.045) * Math.min(1, t / 0.002)) };
    }
    case 'type': {
      const f = 1900 + 900 * rand();
      const n = noise(rand, 'band', () => f, 0.55);
      return { moment: 0, sound: shot(0.05, (t) => n(t)[0] * 1.6 * fall(t, 0.007) * Math.min(1, t / 0.0004)) };
    }
  }
}

/** The cues that get a sound: not two of a kind in quick succession, and none in a rush of entrances. */
export function heardCues(cues: Cue[], seconds: number): Cue[] {
  const last: Partial<Record<CueKind, number>> = {};
  return cues.filter((cue) => {
    if (cue.t < 0 || cue.t > seconds - 0.05) return false;
    // A whoosh for the scene covers what slides in with it.
    if (cue.kind === 'move' && cue.t - (last.scene ?? -9) < 0.35) return false;
    if (cue.t - (last[cue.kind] ?? -9) < GAP[cue.kind]) return false;
    last[cue.kind] = cue.t;
    return true;
  });
}

/** The sound effects of the whole video as one sound, or null when nothing in it calls for one. */
export async function renderSfx(cues: Cue[], seconds: number, seed: number, key = 57): Promise<{ sound: Bus; count: number } | null> {
  const heard = heardCues(cues, seconds);
  if (heard.length === 0) return null;
  const rand = random(seed ^ 0x5f3759df);
  const out = new Bus(Math.ceil(seconds * RATE));
  // A few versions of each, so a row of ticks does not sound like a machine.
  const made = new Map<CueKind, Effect[]>();
  for (const cue of heard) {
    if (!made.has(cue.kind)) made.set(cue.kind, Array.from({ length: cue.kind === 'type' ? 6 : 3 }, () => build(cue.kind, rand, key)));
    const effect = made.get(cue.kind)![Math.floor(rand() * made.get(cue.kind)!.length)]!;
    out.mix(effect.sound, cue.t - effect.moment, GAIN[cue.kind] * (0.5 + 0.5 * cue.strength), cue.kind === 'scene' ? 0 : (rand() - 0.5) * 0.4);
  }
  let peak = 0;
  for (let i = 0; i < out.length; i++) {
    if (i % RATE === 0) await breathe();
    peak = Math.max(peak, Math.abs(out.left[i]!), Math.abs(out.right[i]!));
  }
  // Never turned up: a video with only soft ticks keeps them soft.
  const gain = Math.min(1, PEAK / (peak || 1));
  for (let i = 0; i < out.length; i++) {
    out.left[i]! *= gain;
    out.right[i]! *= gain;
  }
  return { sound: out, count: heard.length };
}
