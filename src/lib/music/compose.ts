/**
 * Compose background music for a video and render it.
 *
 * The arrangement (arrange.ts) says what part of the music each stretch of the video is; here the
 * instruments of the style (styles.ts) play it. What keeps it from sounding like a loop: the
 * melody is a motif that is answered and varied over four bars, every fourth bar ends in a fill,
 * the breaks have other chords, and the last beat before the music opens up is left silent.
 */
import type { Cue } from '../cues.ts';
import { arrange, type Role, type Section } from './arrange.ts';
import { drumKit, riser } from './drums.ts';
import { Bus, RATE, breathe, play, random, reverb, type Instrument } from './dsp.ts';
import { master } from './master.ts';
import { STYLES, type Mood, type TunedMood } from './styles.ts';

/** Loudness of finished music (LUFS). */
export const MUSIC_LUFS = -15;

export interface MusicRequest {
  /** Length of each scene in seconds. */
  scenes: number[];
  mood: TunedMood;
  seed: number;
  cues?: Cue[];
  /** 0 (hardly there) .. 1 (as full as it gets); 0.5 = as the style is meant. */
  energy?: number;
  bpm?: number;
  /** Someone talks over it: the melody stays back. */
  underVoice?: boolean;
}

export interface MusicPlan {
  mood: Mood;
  /** null = no steady beat. */
  bpm: number | null;
  seconds: number;
  seed: number;
  /** MIDI note of the key the music is in. */
  key: number;
  sections: { role: Role | 'scene'; from: number; until: number }[];
}

/** What plays in each part, as a share of its loudness in the style. */
const LEVELS: Record<Role, { pad: number; stab: number; lead: number; bass: number; kick: number; snare: number; hat: number; perc: number; bright: number }> = {
  intro: { pad: 1, stab: 0, lead: 0.75, bass: 0, kick: 0, snare: 0, hat: 0.35, perc: 0.7, bright: 0.6 },
  build: { pad: 0.9, stab: 0.7, lead: 0.7, bass: 0.7, kick: 0.75, snare: 0, hat: 0.7, perc: 0.9, bright: 0.8 },
  drop: { pad: 1, stab: 1, lead: 1, bass: 1, kick: 1, snare: 1, hat: 1, perc: 1, bright: 1.15 },
  break: { pad: 1.25, stab: 0.6, lead: 0.9, bass: 0.55, kick: 0, snare: 0, hat: 0.3, perc: 0.5, bright: 0.75 },
  outro: { pad: 1, stab: 0.5, lead: 0.7, bass: 0.7, kick: 0.5, snare: 0, hat: 0.35, perc: 0.5, bright: 0.7 },
};

/** The balance between the instruments, the same for every style (their own `mix` is on top of it). */
const DESK = { pad: 2.1, stab: 2, lead: 2.1, bass: 0.62, kick: 0.72, snare: 1.5, hat: 3.4, perc: 2.2 };

const hit = (pattern: string, step: number) => ({ x: 1, o: 0.55 })[pattern[step % 16]!] ?? 0;

export async function renderMusic(request: MusicRequest): Promise<{ sound: Bus; plan: MusicPlan }> {
  const { mood, seed } = request;
  const chosen = STYLES[mood];
  const style = { ...chosen, mix: Object.fromEntries(Object.entries(chosen.mix).map(([k, v]) => [k, v * DESK[k as keyof typeof DESK]])) as typeof DESK };
  const energy = Math.min(1, Math.max(0, request.energy ?? 0.5));
  const rand = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
  const seconds = request.scenes.reduce((sum, s) => sum + s, 0);
  const { bpm, sections } = arrange(request.scenes, style.bpm, request.cues ?? [], request.bpm);

  const key = 53 + Math.floor(rand() * 8); // F .. C
  const [full, other] = [pick(style.chords[0]), pick(style.chords[1])];
  const rhythm = { kick: pick(style.kick), snare: pick(style.snare), hat: pick(style.hat), open: pick(style.open), perc: pick(style.perc), bass: pick(style.bass), stab: pick(style.stab) };
  const leads = [pick(style.lead), pick(style.lead)];
  const kit = drumKit(style, rand);

  const length = Math.ceil(seconds * RATE);
  const body = new Bus(length); // everything that steps aside for the kick
  const drums = new Bus(length);
  const wet = new Bus(length);
  const kicks: number[] = [];

  // ---------- Notes ----------

  const degree = (d: number) => key + style.scale[((d % 7) + 7) % 7]! + 12 * Math.floor(d / 7);
  const chordAt = (section: Section, bar: number) => (section.role === 'break' ? other : full)[bar % 4]!;
  let before = [key, key + 4, key + 7];
  /** The chord as notes, each in the octave closest to the chord before it, so the hands barely move. */
  const voiced = (root: number): number[] => {
    const center = before.reduce((a, b) => a + b, 0) / before.length;
    const notes = style.voicing.map((v) => {
      let note = degree(root + v);
      while (note - center > 7) note -= 12;
      while (center - note > 7) note += 12;
      return Math.max(50, Math.min(76, note));
    });
    const unique = [...new Set(notes)].sort((a, b) => a - b);
    // Drift back to the middle of the keyboard over time.
    before = unique.map((n) => n * 0.75 + (key + 7) * 0.25);
    return unique;
  };
  const low = (root: number) => {
    let note = degree(root);
    while (note > 40) note -= 12;
    while (note < 29) note += 12;
    return note;
  };

  /** The motif: which chord note each hit of the rhythm plays. Four bars: said, said again, answered, turned around. */
  const motif = (pattern: string) => {
    let at = Math.floor(rand() * 3);
    return [...pattern].map((c) => {
      if (c === '.') return -1;
      at = Math.max(0, Math.min(5, at + pick([-2, -1, -1, 1, 1, 2])));
      return at;
    });
  };
  const said = motif(leads[0]!);
  const answer = motif(leads[1]!);
  const turned = said.map((n, i) => (n < 0 || i < 8 ? n : pick([0, 2, 4])));
  const phrase = [said, said, answer, turned];
  const phrasePattern = [leads[0]!, leads[0]!, leads[1]!, leads[0]!];

  const echo = (tone: Instrument, note: Parameters<typeof play>[3], gap: number) => {
    play(body, wet, tone, note, rand);
    for (let k = 1; k <= 3; k++) {
      play(body, wet, tone, { ...note, at: note.at + gap * k, amp: note.amp * 0.36 ** k, pan: (k % 2 ? 0.7 : -0.7) * (note.pan && note.pan < 0 ? -1 : 1), bright: (note.bright ?? 1) * 0.8 ** k }, rand);
    }
  };

  // ---------- Playing it ----------

  const quiet: [number, number][] = [];
  const drumGain = 0.55 + 0.9 * energy;
  const leadGain = request.underVoice ? 0.55 : 1;
  for (const [n, section] of sections.entries()) {
    const { from, until, steps, step, role } = section;
    const level = LEVELS[role];
    const next = sections[n + 1];
    const last = n === sections.length - 1;
    const bar = step * 16;
    const bright = level.bright * (0.7 + 0.6 * energy);
    // The music ends on a chord that rings out: the last bar line with room for it.
    let end = steps;
    if (last) {
      end = Math.max(0, Math.floor((steps - 1) / 16) * 16);
      while (end >= 16 && (steps - end) * step < 1.5) end -= 16;
      if (end === 0 && steps > 8) end = steps - Math.max(4, Math.min(steps - 4, Math.ceil(1.5 / step / 4) * 4));
    }
    // Silence just before the music opens up.
    const opens = next?.role === 'drop' && role !== 'drop';
    const hush = opens && style.mix.kick > 0 ? (steps >= 32 ? 4 : steps >= 16 ? 2 : 0) : 0;
    if (hush) quiet.push([until - hush * step, until]);
    const playing = Math.min(end, steps - hush);

    if (opens || (role === 'drop' && next && next.role !== 'drop')) {
      const rise = Math.min(until - from, bar * (steps >= 32 ? 1.5 : 1)) - hush * step;
      if (rise > 0.3) drums.mix(riser(rise, rand), until - hush * step - rise, opens ? 0.5 : 0.25);
    }
    if (role === 'drop' && n > 0 && style.mix.kick > 0) {
      drums.mix(kit.crash, from, 0.3 * drumGain);
      if (sections[n - 1]!.role !== 'drop') drums.mix(kit.boom, from, 0.5 * drumGain);
      wet.mix(kit.crash, from, 0.1);
    }

    for (let s = 0; s < playing; s += 16) {
      await breathe();
      const barIndex = s / 16;
      const barSteps = Math.min(16, playing - s);
      const at = from + s * step;
      const root = chordAt(section, barIndex);
      const notes = voiced(root);
      const fill = barIndex % 4 === 3 || s + 16 >= playing;

      if (level.pad > 0) {
        for (const midi of notes) play(body, wet, style.sounds.pad, { at, hold: barSteps * step, midi, amp: (style.mix.pad * level.pad) / Math.sqrt(notes.length), send: 0.5, bright }, rand);
      }

      for (let i = 0; i < barSteps; i++) {
        const t = at + i * step + (i % 2 ? style.swing * step : 0);
        const human = 0.88 + 0.24 * rand();
        const heard = (what: keyof typeof level, pattern: string) => (level[what] > 0 ? hit(pattern, i) * level[what] * human : 0);

        const stab = heard('stab', rhythm.stab);
        if (stab > 0) {
          for (const midi of notes) play(body, wet, style.sounds.stab, { at: t, hold: step * 2, midi, amp: (style.mix.stab * stab) / Math.sqrt(notes.length), send: 0.35, bright, pan: (midi % 5) / 5 - 0.4 }, rand);
        }

        // The bass holds until its next note.
        let bass = heard('bass', rhythm.bass);
        if (role === 'break' && i > 0) bass = 0;
        if (bass > 0) {
          let hold = 1;
          while (i + hold < barSteps && (role === 'break' || hit(rhythm.bass, i + hold) === 0)) hold++;
          const jump = i >= 12 && fill && role === 'drop' ? 12 : 0;
          play(body, null, style.sounds.bass, { at: t, hold: hold * step * style.bassHold, midi: low(root) + jump, amp: style.mix.bass * bass * (jump ? 0.7 : 1), bright }, rand);
        }

        const which = phrase[barIndex % 4]!;
        const tone = which[i]!;
        const sparse = (role === 'intro' || role === 'outro') && i % 4 !== 0 && rand() < 0.35;
        if (tone >= 0 && !sparse) {
          const ladder = [...notes, ...notes.map((m) => m + 12)];
          const midi = ladder[Math.min(ladder.length - 1, tone)]! + 12 * style.leadUp;
          const amp = style.mix.lead * level.lead * hit(phrasePattern[barIndex % 4]!, i) * human * leadGain;
          echo(style.sounds.lead, { at: t, hold: step * 1.5, midi: Math.min(midi, 100), amp, send: 0.4, pan: ((i % 5) - 2) * 0.16, bright }, step * 3);
        }

        const kick = energy < 0.15 ? 0 : heard('kick', role === 'outro' ? 'x...............' : rhythm.kick);
        if (kick > 0 && style.mix.kick > 0) {
          drums.mix(kit.kick, t, style.mix.kick * kick * Math.min(1.15, drumGain));
          kicks.push(t);
        }
        const snare = energy < 0.25 ? 0 : heard('snare', rhythm.snare);
        if (snare > 0 && kit.snare) {
          drums.mix(kit.snare, t, style.mix.snare * snare * drumGain);
          wet.mix(kit.snare, t, style.mix.snare * snare * 0.3);
        }
        const hat = heard('hat', rhythm.hat);
        if (hat > 0 && (role !== 'intro' || energy >= 0.4)) {
          // Trap hats roll now and then: one step becomes three.
          const roll = mood === 'trap' && role === 'drop' && i % 4 === 2 && rand() < 0.3 ? 3 : 1;
          for (let k = 0; k < roll; k++) drums.mix(pick(kit.hats), t + (k * step) / roll, style.mix.hat * hat * drumGain * (roll > 1 ? 0.6 + 0.2 * k : 1), i % 4 === 2 ? 0.25 : -0.2);
        }
        if (role === 'drop' && hit(rhythm.open, i) > 0) drums.mix(kit.open, t, style.mix.hat * 0.7 * drumGain, 0.2);
        const perc = heard('perc', rhythm.perc);
        if (perc > 0) {
          const [sound, pan] = [pick(kit.perc), rand() * 1.2 - 0.6];
          drums.mix(sound, t, style.mix.perc * perc * drumGain, pan);
          wet.mix(sound, t, style.mix.perc * perc * 0.35, -pan);
        }
        // Fills: the last beat of every fourth bar, and a roll into the drop.
        if (kit.snare && role === 'drop' && fill && !last && energy >= 0.35 && i >= 13 && rand() < 0.6) drums.mix(kit.snare, t, style.mix.snare * 0.45 * human);
        if (kit.snare && role === 'build' && s + 16 >= playing && energy >= 0.35 && (i % 2 === 0 || i >= 8)) drums.mix(kit.snare, t, style.mix.snare * (0.12 + 0.5 * (i / 16)) * human);
      }
    }

    if (last) {
      // The final chord, on the root, left to ring until the picture ends.
      const at = from + end * step;
      const notes = voiced(0);
      const hold = Math.max(0.2, seconds - at - 0.1);
      for (const midi of notes) {
        play(body, wet, style.sounds.pad, { at, hold, midi, amp: (style.mix.pad * 1.1) / Math.sqrt(notes.length), send: 0.7, bright: 0.8 }, rand);
        play(body, wet, style.sounds.lead, { at, hold: 0.4, midi: midi + 12, amp: (style.mix.lead * 1.1 * leadGain) / Math.sqrt(notes.length), send: 0.8 }, rand);
      }
      play(body, null, style.sounds.bass, { at, hold: Math.min(hold, 1.6), midi: low(0), amp: style.mix.bass * 0.85 }, rand);
      if (style.mix.kick > 0 && energy >= 0.15) {
        drums.mix(kit.boom, at, 0.45 * drumGain);
        kicks.push(at);
      }
    }
  }

  // A change of scene inside a part gets a small bell, at its exact second.
  let cut = 0;
  for (const scene of request.scenes.slice(0, -1)) {
    cut += scene;
    if (sections.some((s) => Math.abs(s.from - cut) < 0.02)) continue;
    const bell: Instrument = { shape: 'fm', ratio: 3.5, bend: 1, bendTime: 0.3, attack: 0.002, decay: 0.5, sustain: 0, release: 0.4 };
    play(body, wet, bell, { at: cut, hold: 0.6, midi: key + 24, amp: 0.05, send: 1 }, rand);
  }

  // ---------- Mixing ----------

  await reverb(wet, style.room[0], style.room[1]);
  kicks.sort((a, b) => a - b);
  const pump = Math.min(0.9, style.pump * (0.6 + 0.8 * energy));
  const recover = Math.min(0.32, 60 / bpm / 2);
  let k = -1;
  let q = 0;
  const out = drums; // mixed in place, to need no fourth stretch of memory
  const fadeOut = Math.min(1.2, seconds / 4);
  for (let i = 0; i < length; i++) {
    if (i % RATE === 0) await breathe();
    const t = i / RATE;
    while (k + 1 < kicks.length && kicks[k + 1]! <= t) k++;
    const since = k >= 0 ? (t - kicks[k]!) / recover : 1;
    // Down within 4 ms of the kick, then back up in time for the next beat.
    const duck = since < 1 ? 1 - pump * (1 - since) ** 1.6 * Math.min(1, (since * recover) / 0.004) : 1;
    while (q < quiet.length && t >= quiet[q]![1]) q++;
    const hush = quiet[q] && t >= quiet[q]![0] ? Math.max(0, 1 - (t - quiet[q]![0]) / 0.04) : 1;
    const room = duck * (hush < 1 ? 0.35 + 0.65 * hush : 1);
    const fade = Math.min(1, t / 0.01) * Math.min(1, Math.max(0, (seconds - t) / fadeOut)) ** 1.5;
    const l = body.left[i]! * duck * hush + wet.left[i]! * room;
    const r = body.right[i]! * duck * hush + wet.right[i]! * room;
    // The bass is the same on both sides, so it stays in the middle whatever the width.
    const mid = (l + r) / 2;
    const side = ((l - r) / 2) * style.width;
    out.left[i] = (out.left[i]! * hush + mid + side) * fade;
    out.right[i] = (out.right[i]! * hush + mid - side) * fade;
  }

  await master(out, MUSIC_LUFS);
  return { sound: out, plan: { mood, bpm, seconds, seed, key, sections: sections.map(({ role, from, until }) => ({ role, from, until })) } };
}
