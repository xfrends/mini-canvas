/**
 * Music made of the movements in the video. There is no beat and no tune running by itself: when
 * nothing moves only a faint chord is left, and everything else that is heard is something that
 * is seen (lib/cues.ts, gesturesOf), at its own second, as long as it takes:
 *
 * - what comes in is a note that slides the way it moves: up for `rise`, down for `drop`, across for
 *   `slide-…`, a bouncing pair for `pop`, a swell for `fade`. One after another they climb the chord,
 *   so staggered entrances become a melody;
 * - words that appear one by one are an arpeggio, one note a word, from left to right;
 * - letters are the same run, quicker and lighter; something that falls apart into pixels, or comes
 *   together from them, is a handful of glass spread over the room, falling or rising;
 * - a ripple is a few drops that move apart, softer each time;
 * - an element that travels, also from one scene into the next (`morph`), is a tone whose pitch, place and loudness follow its path and speed;
 * - a camera that goes in is a sound that opens and climbs with the zoom, and lands on a deep note;
 * - a change of scene is a rush of air, a deep note, and the next chord;
 * - large things sound low and full, small things high and light; left is left and right is right.
 *
 * All of it is in one key, which is what makes it music and not a row of effects.
 */
import { easeAt } from '../../scripts/animation.ts';
import type { Gesture } from '../cues.ts';
import type { MusicPlan } from './compose.ts';
import { Bus, Filter, RATE, breathe, falling, hz, noise, play, random, reverb, shot, type Instrument } from './dsp.ts';
import { master } from './master.ts';

/** A little softer than music with a beat: it is mostly single sounds with air between them. */
const MOTION_LUFS = -17;

export interface MotionRequest {
  gestures: Gesture[];
  scenes: number[];
  seed: number;
  energy?: number;
  underVoice?: boolean;
}

const SCALES = [
  { scale: [0, 2, 3, 5, 7, 9, 10], chords: [[0, 3, 6, 4], [0, 5, 3, 6], [0, 6, 5, 3]] }, // dorian: cool
  { scale: [0, 2, 4, 6, 7, 9, 11], chords: [[0, 1, 4, 5], [0, 4, 1, 5], [0, 5, 1, 4]] }, // lydian: bright
  { scale: [0, 2, 4, 5, 7, 9, 11], chords: [[0, 5, 3, 4], [3, 0, 4, 5], [0, 4, 5, 3]] }, // major: open
];

const mallet: Instrument = { shape: 'fm', ratio: 3, bend: 1.8, bendTime: 0.05, attack: 0.002, decay: 0.28, sustain: 0, release: 0.2 };
const glass: Instrument = { shape: 'fm', ratio: 3.5, bend: 1, bendTime: 0.35, attack: 0.002, decay: 0.8, sustain: 0, release: 0.5 };
const keys: Instrument = { shape: 'fm', ratio: 1, bend: 1.9, bendTime: 0.3, attack: 0.003, decay: 0.8, sustain: 0, release: 0.3 };
const pluck: Instrument = { shape: 'saw', unison: 3, detune: 8, width: 0.5, attack: 0.002, decay: 0.3, sustain: 0, release: 0.15, cutoff: 1400, sweep: 2.2, sweepTime: 0.08, resonance: 0.2 };
const tick: Instrument = { ...mallet, decay: 0.12, bend: 2.4, bendTime: 0.02 };
const bed: Instrument = { shape: 'saw', unison: 5, detune: 12, width: 1, attack: 0.7, decay: 3, sustain: 0.9, release: 1.2, cutoff: 1100 };
const deep: Instrument = { shape: 'sine', attack: 0.004, decay: 0.9, sustain: 0, release: 0.3, drive: 1.4, drop: 7 };

/** A tone that is moved while it sounds: `at(p)` gives its pitch (MIDI), loudness and place at share `p` of its time. */
function moving(bus: Bus, wet: Bus, start: number, seconds: number, send: number, air: number, rand: () => number, at: (p: number) => { midi: number; amp: number; pan: number }): void {
  const from = Math.max(0, Math.round(start * RATE));
  const total = Math.round(seconds * RATE);
  const to = Math.min(bus.length, from + total);
  const [l, r] = [new Filter(), new Filter()];
  let [phase, amp, pan, step] = [0, 0, 0, 0];
  for (let i = from; i < to; i++) {
    const p = (i - from) / total;
    if (((i - from) & 15) === 0) {
      const now = at(p);
      step = (2 * Math.PI * hz(now.midi)) / RATE;
      // Loudness and place glide too, so nothing clicks.
      amp += (now.amp * Math.min(1, (1 - p) / 0.12) - amp) * 0.12;
      pan += (now.pan - pan) * (i === from ? 1 : 0.2);
      for (const f of [l, r]) f.set(hz(now.midi) * 2, 0.75);
    }
    phase += step;
    // A soft tone in a breath of air tuned to the same note.
    const tone = Math.sin(phase) + 0.22 * Math.sin(2 * phase) + 0.08 * Math.sin(3 * phase);
    l.next(rand() * 2 - 1);
    r.next(rand() * 2 - 1);
    const vl = (tone * (1 - air) + l.band * 2.2 * air) * amp * Math.cos(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
    const vr = (tone * (1 - air) + r.band * 2.2 * air) * amp * Math.sin(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
    bus.left[i]! += vl;
    bus.right[i]! += vr;
    wet.left[i]! += vl * send;
    wet.right[i]! += vr * send;
  }
}

/** How fast something moves at share `p` of its time (1 = its average speed). */
const speed = (g: Gesture, p: number) => (easeAt(g.ease, p + 0.02) - easeAt(g.ease, p - 0.02)) / 0.04;

export async function renderMotion(request: MotionRequest): Promise<{ sound: Bus; plan: MusicPlan }> {
  const { gestures, scenes, seed } = request;
  const energy = Math.min(1, Math.max(0, request.energy ?? 0.5));
  const rand = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
  const seconds = scenes.reduce((sum, s) => sum + s, 0);
  const length = Math.ceil(seconds * RATE);
  const out = new Bus(length);
  const wet = new Bus(length);
  const pad = new Bus(length);

  // ---------- Harmony: one chord per scene, the last one home ----------
  const { scale, chords } = pick(SCALES);
  const progression = pick(chords);
  const key = 53 + Math.floor(rand() * 7);
  const degree = (d: number) => key + scale[((d % 7) + 7) % 7]! + 12 * Math.floor(d / 7);
  const rootOf = (scene: number) => (scene === scenes.length - 1 ? 0 : progression[scene % progression.length]!);
  /** The notes of a scene's chord from low to high, over four octaves. */
  const ladders = scenes.map((_, scene) => {
    const root = rootOf(scene);
    const classes = new Set([0, 2, 4, 8].map((v) => degree(root + v) % 12));
    return Array.from({ length: 49 }, (_, i) => key - 5 + i).filter((m) => classes.has(m % 12));
  });
  const low = (scene: number) => {
    let note = degree(rootOf(scene));
    while (note > 42) note -= 12;
    return note;
  };
  const voices = [pick([mallet, keys, pluck]), pick([glass, keys, mallet])];
  const punch = 0.7 + 0.6 * energy;
  const lead = request.underVoice ? 0.6 : 1;

  // ---------- The bed: each scene's chord, very soft; it breathes with the movement (below) ----------
  let at = 0;
  for (const [scene, long] of scenes.entries()) {
    const notes = ladders[scene]!.filter((n) => n >= key - 5 && n < key + 12);
    const hold = scene === scenes.length - 1 ? long : Math.max(0.2, long - 0.1);
    for (const midi of notes) play(pad, wet, bed, { at, hold, midi, amp: 0.2 / Math.sqrt(notes.length), send: 0.25 }, rand);
    await breathe();
    at += long;
  }

  // ---------- Every movement ----------
  const boom = falling(38, 120, 0.05);
  const hit = shot(1.3, (t) => Math.tanh(boom(t) * Math.exp(-t / 0.3) * 1.5) * Math.min(1, t / 0.0015));
  const snap = noise(rand, 'band', () => 3600, 0.35);
  const press = shot(0.05, (t) => snap(t)[0] * 1.3 * Math.exp(-t / 0.005));
  /** How many things came in in this scene so far: each one a step higher on the chord. */
  let [scene, climb, base] = [-1, 0, 0];
  const turns = [0, 1, 2, 3, 4, 3, 5, 4, 6, 5, 7];

  for (const g of gestures) {
    if (g.scene !== scene) {
      scene = g.scene;
      climb = 0;
      base = 2 + Math.floor(rand() * 2);
    }
    const ladder = ladders[scene]!;
    const note = (i: number) => ladder[Math.max(0, Math.min(ladder.length - 1, Math.round(i)))]!;
    // Large things sit lower and are fuller.
    const big = Math.sqrt(g.size);
    const rung = base + turns[climb % turns.length]! + (big > 0.6 ? -1 : big < 0.25 ? 3 : 1);
    const loud = (0.6 + 0.5 * big) * punch;
    const pan = g.to * 0.75;

    if (g.how === 'pixels') {
      // Every grain a small note: close together where the thing is whole, wide apart where it is dust.
      const comes = g.kind === 'enter';
      const grains = Math.round(12 + 18 * big);
      for (let i = 0; i < grains; i++) {
        const p = comes ? 1 - ((i + rand()) / grains) ** 1.6 : ((i + rand()) / grains) ** 1.6;
        const apart = comes ? 1 - p : p;
        const spread = (rand() * 2 - 1) * apart;
        play(out, wet, tick, { at: g.t + p * g.length, hold: 0.06, midi: note(rung + 4 - 5 * apart + spread * 4) + 12, amp: 0.13 * loud * lead * (1 - 0.6 * apart), pan: Math.max(-1, Math.min(1, pan + spread)), send: 0.7 }, rand);
      }
      moving(out, wet, g.t, g.length, 0.6, 0.95, rand, (p) => ({ midi: note(8) + (comes ? 10 * p : -10 * p), pan, amp: 0.2 * loud * (comes ? p : 1 - p) }));
      if (comes) play(out, wet, voices[0]!, { at: g.t + g.length * 0.75, hold: 0.35, midi: note(rung), amp: 0.28 * loud * lead, pan, send: 0.5 }, rand);
      climb++;
      continue;
    }

    switch (g.kind) {
      case 'enter': {
        const midi = note(rung);
        climb++;
        const long = Math.max(0.15, g.length);
        if (g.how === 'fade') {
          // No direction to follow: it blooms as the picture does.
          moving(out, wet, g.t, long + 0.5, 0.7, 0.25, rand, (p) => ({ midi, pan, amp: 0.13 * loud * lead * Math.min(1, (p * (long + 0.5)) / long) * (1 - p) ** 0.5 }));
          play(out, wet, glass, { at: g.t, hold: 0.3, midi: midi + 12, amp: 0.08 * loud * lead, pan, send: 0.8 }, rand);
          break;
        }
        const across = g.how.startsWith('slide');
        const start = across ? midi - 2 : midi - 7 * g.lift;
        moving(out, wet, g.t, long + 0.12, 0.5, across ? 0.8 : 0.45, rand, (p) => {
          const q = Math.min(1, (p * (long + 0.12)) / long);
          const e = easeAt('out', q);
          return { midi: start + (midi - start) * e, pan: (g.from + (g.to - g.from) * e) * 0.9, amp: (across ? 0.3 : 0.2) * loud * (1 - q) ** 0.7 };
        });
        play(out, wet, voices[0]!, { at: g.t, hold: 0.35, midi, amp: 0.3 * loud * lead, pan, send: 0.45 }, rand);
        if (g.how === 'pop') play(out, wet, voices[0]!, { at: g.t + Math.min(0.12, long * 0.35), hold: 0.3, midi: note(rung + 2), amp: 0.22 * loud * lead, pan, send: 0.5 }, rand);
        if (big > 0.5) play(out, null, deep, { at: g.t, hold: 0.5, midi: low(scene) + 12, amp: 0.22 * loud }, rand);
        break;
      }
      case 'ripple':
        for (let i = 0; i < 4; i++) {
          play(out, wet, glass, { at: g.t + 0.05 + i * i * 0.035 + i * 0.05, hold: 0.2, midi: note(rung + 5 - i), amp: 0.13 * punch * lead * 0.65 ** i, pan: Math.max(-1, Math.min(1, pan + (i % 2 ? 0.28 : -0.28) * i)), send: 0.9 }, rand);
        }
        break;
      case 'word': {
        // On from the note before, so a sentence is one run up the chord.
        play(out, wet, tick, { at: g.t, hold: 0.1, midi: note(rung + 1), amp: (g.how === 'letters' ? 0.15 : 0.24) * punch * lead, pan: g.from * 0.8, send: 0.5 }, rand);
        climb++;
        break;
      }
      case 'swap':
        climb++;
        out.mix(press, g.t, 0.2 * punch, pan);
        play(out, wet, voices[1]!, { at: g.t, hold: 0.3, midi: note(rung + 1), amp: 0.24 * loud * lead, pan, send: 0.5 }, rand);
        break;
      case 'exit': {
        const midi = note(rung);
        moving(out, wet, g.t, g.length + 0.05, 0.6, 0.6, rand, (p) => ({ midi: midi + 7 * g.lift * easeAt('in', p), pan, amp: 0.13 * loud * (0.3 + 0.7 * p) }));
        break;
      }
      case 'glide': {
        const midi = note(rung);
        const steps = Math.max(1, Math.round(Math.abs(g.lift) * 7)) * Math.sign(g.lift);
        const end = note(ladder.indexOf(midi) + steps);
        moving(out, wet, g.t, g.length, 0.5, 0.35, rand, (p) => {
          const e = easeAt(g.ease, p);
          return { midi: midi + (end - midi) * e, pan: (g.from + (g.to - g.from) * e) * 0.9, amp: 0.38 * loud * Math.min(1.3, 0.12 + 0.6 * speed(g, p)) };
        });
        // Where it comes to rest.
        play(out, wet, voices[1]!, { at: g.t + g.length, hold: 0.3, midi: end, amp: 0.28 * loud * lead, pan, send: 0.55 }, rand);
        break;
      }
      case 'zoom': {
        const root = low(scene) + 24;
        const fast = g.length <= 1.2;
        const range = Math.max(-19, Math.min(19, g.lift * 12));
        const amp = fast ? 0.26 * punch : 0.05 + 0.05 * energy;
        for (const [voice, side] of [[0, -0.4], [7, 0.4]] as const) {
          moving(out, wet, g.t, g.length, 0.6, fast ? 0.5 : 0.3, rand, (p) => ({ midi: root + voice + range * easeAt(g.ease, p), pan: side + g.to * 0.3, amp: amp * (fast ? Math.min(1.4, 0.15 + 0.6 * speed(g, p)) : Math.min(1, p * 5)) }));
        }
        if (fast && g.lift > 0.2) {
          // It has arrived: the weight of being close.
          const lands = g.t + g.length * (g.ease === 'out' ? 0.45 : g.ease === 'in' ? 1 : 0.8);
          out.mix(hit, lands, 0.5 * punch);
          for (const midi of [note(3), note(5), note(7)]) play(out, wet, voices[1]!, { at: lands, hold: 0.6, midi, amp: 0.16 * punch * lead, pan: (midi % 3) * 0.4 - 0.4, send: 0.7 }, rand);
        }
        break;
      }
      case 'click':
        out.mix(press, g.t, 0.5 * punch, pan);
        out.mix(press, g.t + Math.min(0.09, g.length), 0.25 * punch, pan);
        play(out, wet, tick, { at: g.t, hold: 0.15, midi: note(rung + 4), amp: 0.26 * punch * lead, pan, send: 0.5 }, rand);
        break;
      case 'scene': {
        const cut = g.length === 0;
        const long = cut ? 0.3 : g.length + 0.15;
        // A morph is no break: what is heard is the things that travel, over a soft step.
        const weight = g.how === 'morph' ? 0.4 : 1;
        // The air rushes across with the picture; before a plain cut it is drawn in.
        const start = cut ? g.t - long : g.t;
        const top = note(9);
        moving(out, wet, start, long, 0.6, 0.92, rand, (p) => ({ midi: top - 12 + 12 * (cut ? p : Math.sin(Math.PI * p)), pan: g.from + (g.to - g.from) * easeAt('in-out', p), amp: 0.42 * weight * punch * (cut ? p ** 2 : Math.sin(Math.PI * Math.min(1, p * 1.05)) ** 1.5) }));
        const lands = cut ? g.t : g.t + g.length * 0.5;
        out.mix(hit, lands, 0.3 * weight * punch);
        play(out, null, deep, { at: lands, hold: 0.9, midi: low(scene) + 12, amp: 0.34 * (0.5 + weight / 2) * punch }, rand);
        play(out, wet, keys, { at: lands, hold: 0.8, midi: note(1), amp: 0.16 * punch * lead, send: 0.6, pan: -0.25 }, rand);
        play(out, wet, keys, { at: lands, hold: 0.8, midi: note(3), amp: 0.13 * punch * lead, send: 0.6, pan: 0.25 }, rand);
        break;
      }
    }
    await breathe();
  }
  // The first picture is a beginning too, whether or not something moves at once.
  play(out, null, deep, { at: 0, hold: 0.9, midi: low(0) + 12, amp: 0.24 * punch }, rand);

  // ---------- The bed swells while things move and falls back when the picture rests ----------
  await reverb(wet, 0.8, 0.3);
  const busy = new Float32Array(Math.ceil(seconds * 50) + 1);
  for (const g of gestures) {
    const [a, b] = [Math.floor(g.t * 50), Math.ceil((g.t + Math.max(0.15, g.length)) * 50)];
    const weight = g.kind === 'zoom' && g.length > 1.2 ? 0.35 : 0.35 + 0.65 * Math.sqrt(g.size);
    for (let i = Math.max(0, a); i <= Math.min(b, busy.length - 1); i++) busy[i] = Math.min(1, busy[i]! + weight);
  }
  const fadeOut = Math.min(1, seconds / 4);
  let level = 0;
  for (let i = 0; i < length; i++) {
    if (i % RATE === 0) await breathe();
    const t = i / RATE;
    const wanted = busy[Math.floor(t * 50)]!;
    level += (wanted - level) * (wanted > level ? 1 / (0.12 * RATE) : 1 / (0.9 * RATE));
    const under = (0.22 + 1.1 * level) * (0.6 + 0.8 * energy);
    const fade = Math.min(1, t / 0.005) * Math.min(1, Math.max(0, (seconds - t) / fadeOut));
    out.left[i] = (out.left[i]! + pad.left[i]! * under + wet.left[i]! * 1.6) * fade;
    out.right[i] = (out.right[i]! + pad.right[i]! * under + wet.right[i]! * 1.6) * fade;
  }
  await master(out, MOTION_LUFS);
  let from = 0;
  const sections = scenes.map((s) => ({ role: 'scene' as const, from, until: (from += s) }));
  return { sound: out, plan: { mood: 'motion', bpm: null, seconds, seed, key, sections } };
}
