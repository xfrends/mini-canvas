/**
 * The sound sources and effects the music and the sound effects are made of. Everything is
 * computed here from sines and noise; there are no samples and nothing is downloaded.
 */
export const RATE = 48000;

/** Small seeded random generator (mulberry32): the same seed gives the same sound. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
/** Let the server answer other requests between two pieces of work. */
export const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A stereo stretch of sound that instruments add themselves to. */
export class Bus {
  readonly left: Float32Array;
  readonly right: Float32Array;
  constructor(readonly length: number) {
    this.left = new Float32Array(length);
    this.right = new Float32Array(length);
  }

  /** Add a finished sound at second `at`. `pan` -1 (left) .. 1 (right) turns one side down. */
  mix(sound: Bus, at: number, gain: number, pan = 0): void {
    const offset = Math.round(at * RATE);
    const l = gain * Math.min(1, 1 - pan);
    const r = gain * Math.min(1, 1 + pan);
    const to = Math.min(sound.length, this.length - offset);
    for (let i = Math.max(0, -offset); i < to; i++) {
      this.left[offset + i]! += sound.left[i]! * l;
      this.right[offset + i]! += sound.right[i]! * r;
    }
  }
}

// ---------- Oscillators ----------

export type Shape = 'saw' | 'square' | 'triangle' | 'sine';
const TABLE = 2048;
const tables = new Map<string, Float32Array>();

/** One period of a wave with no harmonics above the audible range at this pitch (so it never sounds harsh). */
function table(shape: Shape, freq: number): Float32Array {
  const allowed = shape === 'sine' ? 1 : Math.max(1, Math.floor((0.42 * RATE) / freq));
  const harmonics = Math.min(256, 2 ** Math.floor(Math.log2(allowed)));
  const name = `${shape}:${harmonics}`;
  let wave = tables.get(name);
  if (wave) return wave;
  wave = new Float32Array(TABLE + 1);
  for (let h = 1; h <= harmonics; h++) {
    if (shape !== 'saw' && h % 2 === 0) continue;
    // A softer top (sigma factor) keeps the wave from ringing.
    const soft = harmonics > 1 ? Math.sin((Math.PI * h) / (harmonics + 1)) / ((Math.PI * h) / (harmonics + 1)) : 1;
    const amp = soft * (shape === 'triangle' ? (h % 4 === 1 ? 1 : -1) / (h * h) : 1 / h) * (shape === 'saw' ? 0.6 : shape === 'square' ? 0.8 : shape === 'triangle' ? 0.8 : 1);
    for (let i = 0; i <= TABLE; i++) wave[i]! += amp * Math.sin((2 * Math.PI * h * i) / TABLE);
  }
  tables.set(name, wave);
  return wave;
}

/** A state-variable filter (Simper): low, band and high pass from one cell, stable while it moves. */
export class Filter {
  private a = 0;
  private b = 0;
  private g = 0;
  private k = 1;
  private d = 1;
  low = 0;
  band = 0;
  high = 0;
  /** `resonance` 0 (none) .. 1 (nearly whistling). */
  set(cutoff: number, resonance = 0): this {
    this.g = Math.tan((Math.PI * Math.min(RATE * 0.45, Math.max(10, cutoff))) / RATE);
    this.k = 2 - 1.9 * resonance;
    this.d = 1 / (1 + this.g * (this.g + this.k));
    return this;
  }
  next(x: number): number {
    const v3 = x - this.b;
    const v1 = this.d * (this.a + this.g * v3);
    const v2 = this.b + this.g * v1;
    this.a = 2 * v1 - this.a;
    this.b = 2 * v2 - this.b;
    this.low = v2;
    this.band = this.k * v1;
    this.high = x - this.k * v1 - v2;
    return v2;
  }
}

export interface Instrument {
  /** 'fm' = two sines, one bending the other: electric piano, mallets, bells. */
  shape: Shape | 'fm';
  /** How many slightly detuned copies (cents apart, spread over the stereo width 0..1). */
  unison?: number;
  detune?: number;
  width?: number;
  attack: number;
  /** Seconds to fall to `sustain` (0..1). */
  decay: number;
  sustain: number;
  release: number;
  /** Low-pass: rests at `cutoff` Hz and starts `sweep` octaves above it, falling over `sweepTime`. */
  cutoff?: number;
  sweep?: number;
  sweepTime?: number;
  resonance?: number;
  /** fm: pitch of the bending sine (x the note), how much it bends, and how fast that dies away. */
  ratio?: number;
  bend?: number;
  bendTime?: number;
  /** Pushes the sound until it gets warm (0 = clean). */
  drive?: number;
  /** Starts this many semitones higher and falls onto the note (an 808 bass). */
  drop?: number;
}

/** Play one note into `bus`, and a share of it (`send`) into `wet`, the reverb. */
export function play(
  bus: Bus,
  wet: Bus | null,
  tone: Instrument,
  note: { at: number; hold: number; midi: number; amp: number; pan?: number; send?: number; bright?: number },
  rand: () => number,
): void {
  const from = Math.max(0, Math.round(note.at * RATE));
  const to = Math.min(bus.length, Math.round((note.at + note.hold + tone.release) * RATE));
  if (to <= from) return;
  const freq = hz(note.midi);
  const count = tone.shape === 'fm' ? 1 : (tone.unison ?? 1);
  const wave = tone.shape === 'fm' ? null : table(tone.shape, freq * 2 ** ((tone.drop ?? 0) / 12));
  const phase = new Float64Array(count);
  const step = new Float64Array(count);
  const gl = new Float64Array(count);
  const gr = new Float64Array(count);
  for (let u = 0; u < count; u++) {
    const place = count > 1 ? (u / (count - 1)) * 2 - 1 : 0;
    phase[u] = count > 1 ? rand() * TABLE : 0;
    step[u] = (freq * 2 ** ((place * (tone.detune ?? 0)) / 1200) * TABLE) / RATE;
    // Neighbors in pitch go to opposite sides, so neither side sounds out of tune.
    const pan = Math.max(-1, Math.min(1, (note.pan ?? 0) + (count > 1 ? (u % 2 ? 1 : -1) * Math.abs(place || 0.5) * (tone.width ?? 0) : 0)));
    gl[u] = (Math.cos(((pan + 1) * Math.PI) / 4) * Math.SQRT2) / Math.sqrt(count);
    gr[u] = (Math.sin(((pan + 1) * Math.PI) / 4) * Math.SQRT2) / Math.sqrt(count);
  }
  const cutoff = tone.cutoff ? tone.cutoff * (note.bright ?? 1) : 0;
  const fl = new Filter();
  const fr = new Filter();
  const send = wet ? (note.send ?? 0) : 0;
  const drive = tone.drive ?? 0;
  const makeup = drive > 0 ? 1 / Math.tanh(1 + drive) : 1;
  const w = (2 * Math.PI * freq) / RATE;
  let bent = 1;
  for (let i = from; i < to; i++) {
    const n = i - from;
    const t = n / RATE;
    if ((n & 15) === 0) {
      if (cutoff) {
        const c = cutoff * 2 ** ((tone.sweep ?? 0) * Math.exp(-t / (tone.sweepTime ?? 0.1)));
        fl.set(c, tone.resonance);
        fr.set(c, tone.resonance);
      }
      if (tone.drop) bent = 2 ** ((tone.drop * Math.exp(-t / 0.028)) / 12);
    }
    let env = t < tone.attack ? t / tone.attack : tone.sustain + (1 - tone.sustain) * Math.exp(-(t - tone.attack) / tone.decay);
    if (t > note.hold) env *= Math.max(0, 1 - (t - note.hold) / tone.release) ** 2;
    let l = 0;
    let r = 0;
    if (wave) {
      for (let u = 0; u < count; u++) {
        const p = phase[u]!;
        const k = p | 0;
        const v = wave[k]! + (wave[k + 1]! - wave[k]!) * (p - k);
        l += v * gl[u]!;
        r += v * gr[u]!;
        let next = p + step[u]! * bent;
        while (next >= TABLE) next -= TABLE;
        phase[u] = next;
      }
    } else {
      const v = Math.sin(w * n + (tone.bend ?? 1) * Math.exp(-t / (tone.bendTime ?? 0.2)) * Math.sin(w * n * (tone.ratio ?? 1)));
      l = v * gl[0]!;
      r = v * gr[0]!;
    }
    if (cutoff) {
      l = fl.next(l);
      r = fr.next(r);
    }
    l *= env;
    r *= env;
    if (drive > 0) {
      l = Math.tanh(l * (1 + drive)) * makeup;
      r = Math.tanh(r * (1 + drive)) * makeup;
    }
    l *= note.amp;
    r *= note.amp;
    bus.left[i]! += l;
    bus.right[i]! += r;
    if (send > 0) {
      wet!.left[i]! += l * send;
      wet!.right[i]! += r * send;
    }
  }
}

// ---------- One-shot sounds (drums, and the parts of the sound effects) ----------

/** A sound computed sample by sample: `draw` gets the second and returns [left, right] or one value. */
export function shot(seconds: number, draw: (t: number) => number | readonly [number, number]): Bus {
  const bus = new Bus(Math.max(1, Math.round(seconds * RATE)));
  const edge = Math.min(bus.length / 2, 0.004 * RATE);
  for (let i = 0; i < bus.length; i++) {
    const v = draw(i / RATE);
    const end = Math.min(1, (bus.length - i) / edge); // never stops with a click
    bus.left[i] = (typeof v === 'number' ? v : v[0]) * end;
    bus.right[i] = (typeof v === 'number' ? v : v[1]) * end;
  }
  return bus;
}

/** A sine that falls from `high` to `low` Hz: the body of a kick, a boom or a tom. */
export function falling(low: number, high: number, fall: number): (t: number) => number {
  // The phase is the integral of the pitch, so it can be asked for at any second.
  return (t) => Math.sin(2 * Math.PI * (low * t + (high - low) * fall * (1 - Math.exp(-t / fall))));
}

/** Noise through a filter that may move. Each side has its own noise when `wide`. */
export function noise(rand: () => number, part: 'low' | 'band' | 'high', cutoff: (t: number) => number, resonance = 0, wide = false): (t: number) => readonly [number, number] {
  const l = new Filter();
  const r = new Filter();
  let n = 0;
  return (t) => {
    if ((n++ & 15) === 0) {
      const c = cutoff(t);
      l.set(c, resonance);
      r.set(c, resonance);
    }
    const x = rand() * 2 - 1;
    l.next(x);
    if (!wide) return [l[part], l[part]];
    r.next(rand() * 2 - 1);
    return [l[part], r[part]];
  };
}

// ---------- Reverb ----------

const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASSES = [556, 441, 341, 225];

/** Turn what was sent to the reverb into the room's answer, in place. `size` 0..1, `damp` 0..1 (darker). */
export async function reverb(bus: Bus, size: number, damp: number): Promise<void> {
  const feedback = 0.7 + 0.27 * size;
  const scale = RATE / 44100;
  const low = new Filter().set(180);
  const lowR = new Filter().set(180);
  const side = (spread: number) => ({
    combs: COMBS.map((n) => ({ buffer: new Float32Array(Math.round((n + spread) * scale)), at: 0, kept: 0 })),
    passes: ALLPASSES.map((n) => ({ buffer: new Float32Array(Math.round((n + spread) * scale)), at: 0 })),
  });
  const sides = [side(0), side(23)] as const;
  const run = (s: (typeof sides)[number], x: number): number => {
    let out = 0;
    for (const c of s.combs) {
      const y = c.buffer[c.at]!;
      c.kept = y * (1 - damp) + c.kept * damp;
      c.buffer[c.at] = x + c.kept * feedback;
      if (++c.at === c.buffer.length) c.at = 0;
      out += y;
    }
    for (const p of s.passes) {
      const y = p.buffer[p.at]!;
      p.buffer[p.at] = out + y * 0.5;
      out = y - out;
      if (++p.at === p.buffer.length) p.at = 0;
    }
    return out;
  };
  for (let i = 0; i < bus.length; i++) {
    if (i % RATE === 0) await breathe();
    // No low end in the room, or the bass turns to mud.
    low.next(bus.left[i]!);
    lowR.next(bus.right[i]!);
    const [l, r] = [low.high * 0.03, lowR.high * 0.03];
    bus.left[i] = run(sides[0], l * 0.8 + r * 0.2);
    bus.right[i] = run(sides[1], r * 0.8 + l * 0.2);
  }
}
