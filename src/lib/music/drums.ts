/** The drums, and the sounds that lead from one part of the music to the next. */
import { Bus, falling, noise, shot } from './dsp.ts';
import type { Style } from './styles.ts';

const fall = (t: number, seconds: number) => Math.exp(-t / seconds);
const tanh = Math.tanh;

function kick(kind: Style['kickSound'], rand: () => number): Bus {
  const [low, high, bend, body, click] = {
    soft: [48, 130, 0.025, 0.14, 0.12],
    deep: [43, 190, 0.028, 0.24, 0.25],
    club: [49, 260, 0.022, 0.17, 0.35],
    boom: [36, 110, 0.05, 0.6, 0.1],
  }[kind] as [number, number, number, number, number];
  const tone = falling(low, high, bend);
  const top = noise(rand, 'band', () => 3200, 0.1);
  return shot(kind === 'boom' ? 2 : 0.6, (t) => tanh(tone(t) * fall(t, body) * 1.7) * Math.min(1, t / 0.0012) + top(t)[0] * fall(t, 0.004) * click);
}

function snare(kind: Style['snareSound'], rand: () => number): Bus {
  if (kind === 'rim') {
    const a = falling(820, 1700, 0.004);
    const n = noise(rand, 'band', () => 2600, 0.3);
    return shot(0.12, (t) => (a(t) * 0.5 + n(t)[0] * 0.6) * fall(t, 0.016));
  }
  if (kind === 'snare') {
    const a = falling(175, 330, 0.018);
    const n = noise(rand, 'band', () => 2300, 0, true);
    return shot(0.35, (t) => {
      const [l, r] = n(t);
      const body = a(t) * fall(t, 0.07) * 0.7;
      return [tanh(body + l * fall(t, 0.09) * 1.5), tanh(body + r * fall(t, 0.09) * 1.5)];
    });
  }
  // Clap: a few hands just apart, then the room.
  const n = noise(rand, 'band', () => 1500, 0.15, true);
  const h = noise(rand, 'high', () => 4200, 0, true);
  return shot(0.4, (t) => {
    let env = 0;
    for (const at of [0, 0.011, 0.021]) if (t >= at) env = Math.max(env, fall(t - at, 0.006));
    if (t >= 0.03) env = Math.max(env, fall(t - 0.03, 0.075));
    const [a, b] = [n(t), h(t)];
    return [tanh((a[0] * 2 + b[0] * 0.35) * env), tanh((a[1] * 2 + b[1] * 0.35) * env)];
  });
}

/** Six square waves out of tune with each other: the metal in a hi-hat. */
function hat(rand: () => number, length: number, cutoff: number): Bus {
  const n = noise(rand, 'high', () => cutoff, 0.1, true);
  const pitches = [2050, 3040, 3690, 5220, 5400, 8000];
  return shot(length * 6, (t) => {
    const metal = pitches.reduce((sum, f) => sum + (Math.sin(2 * Math.PI * f * 1.37 * t) > 0 ? 1 : -1), 0) / 6;
    const [l, r] = n(t);
    const env = fall(t, length) * Math.min(1, t / 0.0006);
    return [(l + metal * 0.12) * env, (r + metal * 0.12) * env];
  });
}

export interface Kit {
  kick: Bus;
  snare: Bus | null;
  hats: Bus[];
  open: Bus;
  perc: Bus[];
  crash: Bus;
  boom: Bus;
}

export function drumKit(style: Style, rand: () => number): Kit {
  const wood = (f: number) => {
    const tone = falling(f, f * 1.8, 0.006);
    const n = noise(rand, 'band', () => f * 2.4, 0.4);
    return shot(0.15, (t) => (tone(t) * 0.8 + n(t)[0] * 0.4) * fall(t, 0.022) * Math.min(1, t / 0.0008));
  };
  const air = noise(rand, 'high', (t) => 3500 + 2500 * fall(t, 0.5), 0, true);
  const low = falling(38, 120, 0.05);
  return {
    kick: kick(style.kickSound, rand),
    snare: style.snareSound === 'none' ? null : snare(style.snareSound, rand),
    hats: [7600, 8400, 7000].map((f) => hat(rand, 0.02, f)),
    open: hat(rand, 0.11, 7000),
    perc: [980, 1310, 760].map(wood),
    crash: shot(2.4, (t) => {
      const [l, r] = air(t);
      const env = fall(t, 0.55) * Math.min(1, t / 0.002);
      return [l * env, r * env];
    }),
    boom: shot(1.8, (t) => tanh(low(t) * fall(t, 0.45) * 1.5) * Math.min(1, t / 0.002)),
  };
}

/** Noise that opens up over `seconds`, for the end of a part. */
export function riser(seconds: number, rand: () => number): Bus {
  const n = noise(rand, 'band', (t) => 350 * 2 ** (4.3 * (t / seconds)), 0.35, true);
  return shot(seconds, (t) => {
    const [l, r] = n(t);
    const env = (t / seconds) ** 2.2;
    return [l * env, r * env];
  });
}
