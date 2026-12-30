/** The last step: bring a mix to an even loudness, keep its peaks in, and write it as a WAV file. */
import { Bus, RATE, breathe } from './dsp.ts';

/** A second-order filter from its coefficients (a0 = 1). */
function biquad(b0: number, b1: number, b2: number, a1: number, a2: number): (x: number) => number {
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  return (x) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
}

/** Integrated loudness in LUFS (ITU-R BS.1770 at 48 kHz: weighted, in 400 ms blocks, quiet blocks left out). */
export async function loudness(bus: Bus): Promise<number> {
  const weigh = () => {
    const shelf = biquad(1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585);
    const pass = biquad(1, -2, 1, -1.99004745483398, 0.99007225036621);
    return (x: number) => pass(shelf(x));
  };
  const [l, r] = [weigh(), weigh()];
  const hop = RATE / 10;
  const hops: number[] = [];
  let sum = 0;
  for (let i = 0; i < bus.length; i++) {
    if (i % RATE === 0) await breathe();
    sum += l(bus.left[i]!) ** 2 + r(bus.right[i]!) ** 2;
    if ((i + 1) % hop === 0) {
      hops.push(sum / hop);
      sum = 0;
    }
  }
  const blocks: number[] = [];
  for (let i = 0; i + 4 <= hops.length; i++) blocks.push((hops[i]! + hops[i + 1]! + hops[i + 2]! + hops[i + 3]!) / 4);
  const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / (list.length || 1);
  const lufs = (power: number) => -0.691 + 10 * Math.log10(power + 1e-12);
  const heard = blocks.filter((b) => lufs(b) > -70);
  const gate = lufs(mean(heard)) - 10;
  return lufs(mean(heard.filter((b) => lufs(b) > gate)));
}

/** Turn the sound up or down by `gain`, and duck under its peaks so none passes `ceiling`. In place. */
export async function limit(bus: Bus, gain: number, ceiling: number): Promise<void> {
  const ahead = Math.round(0.004 * RATE);
  const release = Math.exp(-1 / (0.12 * RATE));
  const { left, right, length } = bus;
  /** The gain that keeps sample `i` (and the curve just around it) under the ceiling. */
  const needed = (i: number) => {
    const peak = Math.max(Math.abs(left[i]!), Math.abs(right[i]!)) * gain;
    return peak > ceiling ? ceiling / peak : 1;
  };
  // The lowest gain needed within the window ahead (a queue of falling minima), glided into.
  const queue = new Int32Array(ahead + 2);
  const values = new Float32Array(ahead + 2);
  const size = ahead + 2;
  let [head, tail] = [0, 0];
  const window = new Float32Array(ahead).fill(1);
  let total = ahead;
  let held = 1;
  const push = (i: number) => {
    const v = i < length ? needed(i) : 1;
    while (tail !== head && values[(tail + size - 1) % size]! >= v) tail = (tail + size - 1) % size;
    queue[tail] = i;
    values[tail] = v;
    tail = (tail + 1) % size;
  };
  for (let i = 0; i < ahead; i++) push(i);
  for (let i = 0; i < length; i++) {
    if (i % RATE === 0) await breathe();
    push(i + ahead);
    while (queue[head]! < i) head = (head + 1) % size;
    const low = values[head]!;
    held = Math.min(low, 1 - (1 - held) * release);
    total += held - window[i % ahead]!;
    window[i % ahead] = held;
    const g = Math.min(total / ahead, needed(i)) * gain;
    left[i]! *= g;
    right[i]! *= g;
  }
}

/** The highest sample in finished music: -1.5 dB leaves room for the encoder. */
const CEILING = 10 ** (-1.5 / 20);

/** Finish a mix, in place: a little warmth, the loudness asked for, its peaks held in. */
export async function master(bus: Bus, lufs: number): Promise<void> {
  // To its loudness first, so the warmth added to the sum (as a mixing desk would) is the same for
  // every style; then again with the peaks held in.
  const gain = 10 ** (Math.min(40, lufs - (await loudness(bus))) / 20);
  for (let i = 0; i < bus.length; i++) {
    if (i % RATE === 0) await breathe();
    bus.left[i] = Math.tanh(bus.left[i]! * gain * 0.8) / 0.8;
    bus.right[i] = Math.tanh(bus.right[i]! * gain * 0.8) / 0.8;
  }
  for (let pass = 0; pass < 2; pass++) await limit(bus, 10 ** ((lufs - (await loudness(bus))) / 20), CEILING);
}

/** 16-bit stereo WAV bytes. */
export function wavOf(bus: Bus): Buffer {
  const size = bus.length * 4;
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + size, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, bus.length * 2);
  const to16 = (v: number) => Math.round(Math.max(-1, Math.min(1, v)) * 32767);
  for (let i = 0; i < bus.length; i++) {
    pcm[i * 2] = to16(bus.left[i]!);
    pcm[i * 2 + 1] = to16(bus.right[i]!);
  }
  return wav;
}
