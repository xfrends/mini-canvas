/**
 * How the music is laid out over the video: which stretch is the intro, where it opens up, where
 * it holds back, and a tempo at which those stretches begin exactly on the changes of scene.
 */
import type { Cue } from '../cues.ts';

export type Role = 'intro' | 'build' | 'drop' | 'break' | 'outro';

export interface Section {
  role: Role;
  /** Seconds of the video. */
  from: number;
  until: number;
  /** 16th notes in it, and the seconds of one: the tempo bends a little per section to land on the next. */
  steps: number;
  step: number;
}

export interface Arrangement {
  bpm: number;
  sections: Section[];
}

/** The most the tempo of a section may differ from the tempo of the piece. */
const BEND = 0.05;

/** 16ths a stretch of `seconds` gets at `bpm` (whole half-beats), and how badly that fits. */
function fit(seconds: number, bpm: number): { steps: number; cost: number } {
  const exact = (seconds * bpm * 4) / 60;
  let best = { steps: Math.max(2, Math.round(exact / 2) * 2), cost: Infinity };
  for (let steps = Math.max(2, Math.floor(exact / 2) * 2 - 4); steps <= exact + 8; steps += 2) {
    const bend = Math.abs(steps / exact - 1);
    // Whole bars are best, then half bars and beats; a loose half beat only if nothing else fits.
    const shape = steps % 16 === 0 ? 0 : steps % 8 === 0 ? 0.008 : steps % 4 === 0 ? 0.016 : 0.045;
    const cost = bend + shape + (bend > BEND ? 1 + bend * 4 : 0);
    if (cost < best.cost) best = { steps, cost };
  }
  return best;
}

/** The parts of the video the music treats as one: scenes, with the very short ones taken together. */
function stretches(scenes: number[], shortest: number): number[] {
  const total = scenes.reduce((a, b) => a + b, 0);
  const starts = [0];
  let at = 0;
  for (const scene of scenes.slice(0, -1)) {
    at += scene;
    if (at - starts.at(-1)! >= shortest && total - at >= shortest * 0.75) starts.push(at);
  }
  return starts.map((from, i) => (starts[i + 1] ?? total) - from);
}

/** Long stretches are cut in phrases, so that a video of one scene has a course too. */
function phrases(steps: number, few: boolean): number[] {
  const bars = steps / 16;
  if (few && bars >= 6) {
    const edge = Math.max(1, Math.min(4, Math.round(bars / 5))) * 16;
    return [edge, ...phrases(steps - edge * 2, false), edge];
  }
  if (bars <= 12) return [steps];
  return [128, ...phrases(steps - 128, false)];
}

function roles(count: number, punch: number): Role[] {
  if (count === 1) return ['drop'];
  if (count === 2) return ['intro', 'drop'];
  const list: Role[] = Array.from({ length: count }, (_, i): Role => {
    if (i === 0) return 'intro';
    if (i === count - 1) return 'outro';
    if (count >= 6 || count === 4) {
      if (i === 1) return 'build';
      return (i - 2) % 3 === 2 && i < count - 2 ? 'break' : 'drop';
    }
    return count === 5 && i === 2 ? 'break' : 'drop';
  });
  // The moment the camera goes in on is where the music should be full.
  if (punch > 0 && punch < count - 1) {
    list[punch] = 'drop';
    if (punch > 1 && list[punch - 1] === 'drop') list[punch - 1] = 'break';
  }
  return list;
}

export function arrange(scenes: number[], range: [number, number], cues: Cue[], wantedBpm?: number): Arrangement {
  const middle = wantedBpm ?? (range[0] + range[1]) / 2;
  const parts = stretches(scenes, (60 / middle) * 6);

  let bpm = middle;
  if (!wantedBpm) {
    let best = Infinity;
    for (let b = range[0]; b <= range[1]; b += 0.25) {
      const cost = parts.reduce((sum, s) => sum + fit(s, b).cost, 0) / parts.length + (Math.abs(b - middle) / middle) * 0.03;
      if (cost < best - 1e-9) [best, bpm] = [cost, b];
    }
  }

  const sections: Section[] = [];
  let from = 0;
  for (const seconds of parts) {
    const { steps } = fit(seconds, bpm);
    const step = seconds / steps;
    for (const part of phrases(steps, parts.length < 3)) {
      if (part <= 0) continue;
      sections.push({ role: 'drop', from, until: from + part * step, steps: part, step });
      from += part * step;
    }
  }
  const punches = cues.filter((c) => c.kind === 'punch').sort((a, b) => b.strength - a.strength);
  const punch = punches[0] ? sections.findIndex((s) => punches[0]!.t >= s.from && punches[0]!.t < s.until) : -1;
  roles(sections.length, punch).forEach((role, i) => (sections[i]!.role = role));
  return { bpm, sections };
}
