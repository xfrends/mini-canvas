/** The styles the music generator knows: tempo, harmony, rhythm and the instruments of each. */
import type { Instrument } from './dsp.ts';

export const MOODS = {
  motion: 'Motion',
  calm: 'Calm',
  upbeat: 'Upbeat',
  corporate: 'Corporate',
  cinematic: 'Cinematic',
  product: 'Product',
  lofi: 'Lo-fi',
  house: 'House',
  trap: 'Trap',
} as const;
export type Mood = keyof typeof MOODS;
/** `motion` has no beat or tune of its own: it is played by what moves in the video (motion.ts). */
export type TunedMood = Exclude<Mood, 'motion'>;
export const MOOD_IDS = Object.keys(MOODS) as [Mood, ...Mood[]];
export const MOOD_HINTS: Record<Mood, string> = {
  motion: 'made from every movement in the video',
  calm: 'soft and slow, no drums',
  upbeat: 'a beat that moves',
  corporate: 'light and steady',
  cinematic: 'slow and deep',
  product: 'minimal and techy, deep bass',
  lofi: 'warm and laid-back',
  house: 'a steady club beat',
  trap: 'heavy bass, fast hats',
};

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const DORIAN = [0, 2, 3, 5, 7, 9, 10];

/**
 * A rhythm: 16 steps to the bar, `x` = loud, `o` = softer, `.` = nothing. More than one pattern
 * = one is picked per piece of music.
 */
type Rhythm = string[];

export interface Style {
  bpm: [number, number];
  scale: number[];
  /** Chords as scale degrees, one per bar. The first list plays in the full parts, the second in the breaks. */
  chords: [number[][], number[][]];
  /** Which notes above the root a chord has, as scale steps. */
  voicing: number[];
  /** How late every second 16th comes, as a share of a step. */
  swing: number;
  kick: Rhythm;
  snare: Rhythm;
  hat: Rhythm;
  open: Rhythm;
  /** Small wooden ticks between the beats. */
  perc: Rhythm;
  bass: Rhythm;
  /** How long a bass note is held: a share of the time to the next one. */
  bassHold: number;
  /** Chords struck in rhythm, on top of the held pad. */
  stab: Rhythm;
  lead: Rhythm;
  /** How far the held sounds step aside for the kick, 0..1. */
  pump: number;
  /** Reverb: size and how dark it is. */
  room: [number, number];
  /** How much wider than played the held sounds and the room are set. */
  width: number;
  /** Octaves the melody sits above the chord. */
  leadUp: number;
  sounds: { pad: Instrument; stab: Instrument; lead: Instrument; bass: Instrument };
  mix: { pad: number; stab: number; lead: number; bass: number; kick: number; snare: number; hat: number; perc: number };
  kickSound: 'soft' | 'deep' | 'club' | 'boom';
  snareSound: 'clap' | 'snare' | 'rim' | 'none';
}

const warmPad: Instrument = { shape: 'saw', unison: 5, detune: 14, width: 0.9, attack: 0.5, decay: 2, sustain: 0.85, release: 0.9, cutoff: 1500, sweep: 0.6, sweepTime: 1.2 };
const glassPad: Instrument = { shape: 'triangle', unison: 4, detune: 9, width: 1, attack: 0.6, decay: 2, sustain: 0.9, release: 1.2, cutoff: 4500 };
const mallet: Instrument = { shape: 'fm', ratio: 3, bend: 2.2, bendTime: 0.06, attack: 0.002, decay: 0.2, sustain: 0, release: 0.12 };
const bell: Instrument = { shape: 'fm', ratio: 3.5, bend: 1.3, bendTime: 0.4, attack: 0.002, decay: 0.7, sustain: 0, release: 0.6 };
const piano: Instrument = { shape: 'fm', ratio: 1, bend: 2.2, bendTime: 0.35, attack: 0.003, decay: 0.9, sustain: 0.08, release: 0.25 };
const pluck: Instrument = { shape: 'saw', unison: 3, detune: 9, width: 0.6, attack: 0.002, decay: 0.22, sustain: 0, release: 0.1, cutoff: 1300, sweep: 2.4, sweepTime: 0.07, resonance: 0.25 };
const strings: Instrument = { shape: 'saw', unison: 7, detune: 18, width: 1, attack: 0.9, decay: 3, sustain: 0.9, release: 1.6, cutoff: 2200, sweep: -0.8, sweepTime: 1.5 };
const roundBass: Instrument = { shape: 'triangle', attack: 0.006, decay: 0.5, sustain: 0.7, release: 0.08, cutoff: 500, sweep: 1, sweepTime: 0.08, drive: 0.8 };
const subBass: Instrument = { shape: 'sine', attack: 0.006, decay: 0.9, sustain: 0.6, release: 0.1, drive: 1.6 };
const sawBass: Instrument = { shape: 'saw', unison: 2, detune: 6, width: 0, attack: 0.004, decay: 0.25, sustain: 0.5, release: 0.06, cutoff: 260, sweep: 1.8, sweepTime: 0.07, resonance: 0.2, drive: 0.7 };
const bass808: Instrument = { shape: 'sine', attack: 0.003, decay: 1.1, sustain: 0.25, release: 0.15, drive: 3, drop: 14 };

const NONE = ['................'];

export const STYLES: Record<TunedMood, Style> = {
  calm: {
    bpm: [66, 86],
    scale: MAJOR,
    chords: [[[0, 5, 3, 4], [0, 3, 5, 4], [5, 3, 0, 4]], [[3, 4, 5, 0], [5, 4, 3, 3]]],
    voicing: [0, 2, 4, 8],
    swing: 0,
    kick: NONE,
    snare: NONE,
    hat: NONE,
    open: NONE,
    perc: NONE,
    bass: ['x...............', 'x.........o.....'],
    bassHold: 0.95,
    stab: ['x...............'],
    lead: ['x...o...x...o...', 'x.....o...x...o.', '..x...o...x.....'],
    pump: 0,
    room: [0.8, 0.45],
    width: 1,
    leadUp: 1,
    sounds: { pad: glassPad, stab: piano, lead: piano, bass: { ...roundBass, attack: 0.05, cutoff: 300, drive: 0.3 } },
    mix: { pad: 0.3, stab: 0.2, lead: 0.34, bass: 0.34, kick: 0, snare: 0, hat: 0, perc: 0 },
    kickSound: 'soft',
    snareSound: 'none',
  },
  upbeat: {
    bpm: [102, 126],
    scale: MAJOR,
    chords: [[[0, 4, 5, 3], [5, 3, 0, 4], [0, 5, 3, 4]], [[3, 4, 5, 5], [3, 0, 4, 5]]],
    voicing: [0, 2, 4],
    swing: 0.06,
    kick: ['x...x...x...x...', 'x...x...x..ox...'],
    snare: ['....x.......x...'],
    hat: ['..x...x...x...x.', 'o.x.o.x.o.x.o.x.'],
    open: ['..............x.', NONE[0]!],
    perc: ['...o..o....o..o.', '......o..o......'],
    bass: ['x..x..x.x..x..x.', 'x.....x.x...x...', '..x...x...x...x.'],
    bassHold: 0.8,
    stab: ['x..x..x.........', 'x..x..x...x..x..', '..x..x....x..x..'],
    lead: ['x.x..x..x.x..x..', 'x..x..x.o.x..x..', 'x...x.x...x.x...'],
    pump: 0.4,
    room: [0.55, 0.3],
    width: 1.9,
    leadUp: 1,
    sounds: { pad: { ...warmPad, cutoff: 1900 }, stab: pluck, lead: mallet, bass: sawBass },
    mix: { pad: 0.13, stab: 0.2, lead: 0.3, bass: 0.42, kick: 0.85, snare: 0.42, hat: 0.2, perc: 0.16 },
    kickSound: 'club',
    snareSound: 'clap',
  },
  corporate: {
    bpm: [88, 110],
    scale: MAJOR,
    chords: [[[0, 3, 5, 4], [0, 4, 5, 3], [3, 0, 4, 5]], [[5, 3, 0, 4], [3, 3, 4, 4]]],
    voicing: [0, 2, 4, 8],
    swing: 0,
    kick: ['x.......x.......', 'x.......x.o.....'],
    snare: ['....x.......x...'],
    hat: ['..o...o...o...o.', 'o...o...o...o...'],
    open: NONE,
    perc: NONE,
    bass: ['x.......x.......', 'x.....o.x.......'],
    bassHold: 0.9,
    stab: ['x...x...x...x...', 'x.....x...x.....'],
    lead: ['x.o.x.o.x.o.x.o.', 'x..o..x..o..x.o.'],
    pump: 0.2,
    room: [0.6, 0.35],
    width: 1.6,
    leadUp: 1,
    sounds: { pad: warmPad, stab: piano, lead: pluck, bass: roundBass },
    mix: { pad: 0.14, stab: 0.17, lead: 0.2, bass: 0.38, kick: 0.6, snare: 0.22, hat: 0.13, perc: 0 },
    kickSound: 'soft',
    snareSound: 'rim',
  },
  cinematic: {
    bpm: [60, 80],
    scale: MINOR,
    chords: [[[0, 5, 2, 6], [0, 5, 3, 4], [0, 2, 6, 5]], [[5, 6, 0, 0], [3, 5, 4, 4]]],
    voicing: [0, 4, 7, 9],
    swing: 0,
    kick: ['x...............', 'x.........o.....', 'x..x............'],
    snare: NONE,
    hat: NONE,
    open: NONE,
    perc: ['o.o.o.o.o.o.o.o.', 'x..o..o.x..o..o.'],
    bass: ['x...............'],
    bassHold: 1,
    stab: NONE,
    lead: ['x.....o.x.......', 'x...o...x...o...', '....x.....o.x...'],
    pump: 0.15,
    room: [0.95, 0.4],
    width: 1.3,
    leadUp: 1,
    sounds: { pad: strings, stab: piano, lead: { ...piano, decay: 1.4 }, bass: { ...sawBass, attack: 0.15, decay: 3, sustain: 0.8, release: 0.4, cutoff: 160, sweep: 0 } },
    mix: { pad: 0.24, stab: 0, lead: 0.27, bass: 0.4, kick: 0.95, snare: 0, hat: 0, perc: 0.2 },
    kickSound: 'boom',
    snareSound: 'none',
  },
  product: {
    bpm: [88, 104],
    scale: DORIAN,
    chords: [[[0, 0, 5, 6], [0, 3, 0, 6], [0, 5, 3, 6]], [[5, 6, 0, 0], [3, 3, 6, 6]]],
    voicing: [0, 4, 6, 8],
    swing: 0.1,
    kick: ['x.....x...x.....', 'x..x......x.....', 'x.........x..o..'],
    snare: ['....x.......x...', '........x.......'],
    hat: ['x.o.x.o.x.o.x.oo', 'o.xoo.x.o.xoo.x.', '..x...x...x.o.x.'],
    open: ['..............x.', NONE[0]!, '......x.........'],
    perc: ['...x..o....x....', '.o....x..o...x..', '......o...x..o..'],
    bass: ['x.....x...x.....', 'x..x......x...o.', 'x.......o.x.....'],
    bassHold: 0.75,
    stab: ['...x......x.....', '......x.......x.', '..x..x..........'],
    lead: ['x..x..x.....x...', '..x..x....x.x...', 'x.....x..x......'],
    pump: 0.55,
    room: [0.6, 0.25],
    width: 2.2,
    leadUp: 1,
    sounds: { pad: { ...warmPad, cutoff: 1200 }, stab: { ...pluck, decay: 0.14 }, lead: mallet, bass: subBass },
    mix: { pad: 0.12, stab: 0.15, lead: 0.26, bass: 0.62, kick: 0.95, snare: 0.36, hat: 0.2, perc: 0.24 },
    kickSound: 'deep',
    snareSound: 'clap',
  },
  lofi: {
    bpm: [72, 90],
    scale: MAJOR,
    chords: [[[1, 4, 0, 5], [3, 2, 1, 0], [5, 1, 4, 0]], [[3, 3, 2, 5], [1, 2, 3, 3]]],
    voicing: [0, 2, 4, 6, 8],
    swing: 0.3,
    kick: ['x......xx.......', 'x.....x...x.....', 'x..x....x.......'],
    snare: ['....x.......x...'],
    hat: ['x.x.x.x.x.x.x.x.', 'x.o.x.oox.o.x.o.'],
    open: NONE,
    perc: ['.......o......o.', NONE[0]!],
    bass: ['x.....o.x.......', 'x......xx...o...'],
    bassHold: 0.85,
    stab: ['x.........o.....', 'x.....o.........', '..x.......x.....'],
    lead: ['....x..x....o...', 'x..o......x.....', '......x.o...x...'],
    pump: 0.3,
    room: [0.5, 0.6],
    width: 1.7,
    leadUp: 1,
    sounds: { pad: { ...warmPad, cutoff: 900 }, stab: piano, lead: { ...bell, ratio: 2, bend: 0.8 }, bass: roundBass },
    mix: { pad: 0.09, stab: 0.2, lead: 0.18, bass: 0.46, kick: 0.75, snare: 0.32, hat: 0.13, perc: 0.12 },
    kickSound: 'soft',
    snareSound: 'snare',
  },
  house: {
    bpm: [118, 126],
    scale: DORIAN,
    chords: [[[0, 0, 3, 3], [0, 6, 5, 6], [0, 2, 3, 6]], [[5, 5, 6, 6], [3, 3, 5, 6]]],
    voicing: [0, 2, 4, 6],
    swing: 0.08,
    kick: ['x...x...x...x...'],
    snare: ['....x.......x...'],
    hat: ['oo.ooo.ooo.ooo.o', '.o...o...o...o..'],
    open: ['..x...x...x...x.'],
    perc: ['...x..x....x..x.', '.x....o..x....o.'],
    bass: ['..x...x...x..xx.', '...x..x....x..x.', 'x..x..x...x..x..'],
    bassHold: 0.7,
    stab: ['x..x..x...x.....', '...x..x...x..x..', '..x..x....x.....'],
    lead: ['x.....x.....x...', '..x..x..x.......'],
    pump: 0.65,
    room: [0.6, 0.3],
    width: 1.9,
    leadUp: 1,
    sounds: { pad: { ...warmPad, cutoff: 1700 }, stab: { ...pluck, decay: 0.26, cutoff: 1700 }, lead: bell, bass: sawBass },
    mix: { pad: 0.13, stab: 0.24, lead: 0.17, bass: 0.48, kick: 1, snare: 0.38, hat: 0.13, perc: 0.16 },
    kickSound: 'club',
    snareSound: 'clap',
  },
  trap: {
    bpm: [68, 78],
    scale: MINOR,
    chords: [[[0, 0, 5, 5], [0, 5, 2, 6], [0, 3, 5, 4]], [[5, 6, 0, 0], [3, 3, 4, 4]]],
    voicing: [0, 2, 4, 8],
    swing: 0,
    kick: ['x.....x...x.....', 'x..x......x.....', 'x......x..x.....'],
    snare: ['........x.......'],
    hat: ['xoxoxoxoxoxoxoxo', 'xooxooxoxooxooxo'],
    open: ['......x.........', NONE[0]!],
    perc: ['............o...', NONE[0]!],
    bass: ['x.....x...x.....', 'x..x......x.....', 'x......x..x.....'],
    bassHold: 0.9,
    stab: NONE,
    lead: ['x...x..x..x.x...', 'x..x..x.x.....x.', 'x.x...x...x.x...'],
    pump: 0.35,
    room: [0.75, 0.4],
    width: 1.9,
    leadUp: 2,
    sounds: { pad: { ...strings, cutoff: 1500 }, stab: pluck, lead: bell, bass: bass808 },
    mix: { pad: 0.13, stab: 0, lead: 0.2, bass: 0.72, kick: 0.8, snare: 0.5, hat: 0.16, perc: 0.16 },
    kickSound: 'deep',
    snareSound: 'clap',
  },
};
