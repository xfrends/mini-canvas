/**
 * Speech to text for video clips and sound files (the voice-over): the words spoken, each with
 * its time. Wherever a `video` path is taken below, the path of a sound file works too.
 *
 * Two engines, chosen in the Settings page or with TRANSCRIBE_ENGINE (`local` or `api`); by default the
 * local one is used when it is installed, otherwise the API when a key is set.
 * - local: whisper.cpp (`whisper-cli`) with a model file, both installed by
 *   scripts/install-whisper.sh into ~/.local/share/mini-canvas/whisper/ (WHISPER_BIN and
 *   WHISPER_MODEL override the locations). Nothing leaves this computer.
 * - api: an OpenAI-compatible transcription endpoint (key, address and model: lib/service-settings.ts). The clip's sound is uploaded to that service.
 *
 * A transcript is stored next to the clip as <clip>.words.json and can be corrected by the user
 * or the agent. Transcribing runs in the background, one clip at a time.
 */
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { Word } from '../scripts/captions.ts';
import './env.ts';
import { transcribeService, wantedTranscribeEngine } from './service-settings.ts';
import { alignWords, type Silence } from './speech.ts';
import { audioFileOf, audioSeconds } from './audio.ts';
import { AUDIO_SRC_RE } from './canvas.ts';
import { VideoError, ffmpegBin, runTool, videoFileOf, videoInfo } from './videos.ts';

export type { Word };

export const wordsSchema = z
  .array(z.object({ text: z.string().trim().min(1).max(80), start: z.number().finite().min(0), end: z.number().finite().min(0) }))
  .max(20000);

const silencesSchema = z.array(z.tuple([z.number().finite().min(0), z.number().finite().min(0)])).max(20000);

export interface Transcript {
  /** Language as the engine reported it (e.g. "id"), or "" if unknown. */
  language: string;
  words: Word[];
  /** The silences in the clip's sound, [start, end] each (lib/speech.ts). */
  silences: Silence[];
}

export interface TranscriptStatus {
  /** none = not transcribed yet. */
  status: 'none' | 'running' | 'done' | 'error';
  /** 0..1 while running. */
  progress: number;
  error?: string;
  transcript?: Transcript;
}

const whisperDir = () => process.env.WHISPER_DIR ?? path.join(os.homedir(), '.local', 'share', 'mini-canvas', 'whisper');
const whisperBin = () => process.env.WHISPER_BIN ?? path.join(whisperDir(), 'whisper-cli');
const whisperModel = () => process.env.WHISPER_MODEL ?? path.join(whisperDir(), 'model.bin');
/** Spoken language as a two-letter code, or "auto" to let the engine detect it. */
const language = () => (process.env.TRANSCRIBE_LANGUAGE ?? 'auto').trim().toLowerCase() || 'auto';

const exists = (file: string) => access(file).then(() => true, () => false);

/** True if whisper.cpp and its model are installed here. */
export const whisperInstalled = async () => (await exists(whisperBin())) && (await exists(whisperModel()));

/** The engine that will be used, or null if none is set up. */
export async function transcribeEngine(): Promise<'local' | 'api' | null> {
  const wanted = wantedTranscribeEngine();
  const local = await whisperInstalled();
  const hasKey = transcribeService().key !== '';
  if (wanted === 'local') return local ? 'local' : null;
  if (wanted === 'api') return hasKey ? 'api' : null;
  return local ? 'local' : hasKey ? 'api' : null;
}

const NOT_SET_UP =
  'Speech-to-text is not set up. The owner can add the key of a transcription service in Settings, under Subtitles, or run scripts/install-whisper.sh (local, free).';

const transcriptFile = (videoFile: string) => `${videoFile}.words.json`;

const isSound = (src: string) => AUDIO_SRC_RE.test(src);
/**
 * Marks a clip as being transcribed, with the id of the process doing it. The web server and the
 * agent's tool server are separate processes; without this both would transcribe the same clip.
 */
const busyFile = (videoFile: string) => `${videoFile}.transcribing`;

/** True while another live process is transcribing this file. */
async function busyElsewhere(file: string): Promise<boolean> {
  try {
    const pid = Number(await readFile(busyFile(file), 'utf8'));
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
    process.kill(pid, 0); // throws if that process is gone
    return true;
  } catch {
    return false;
  }
}

/** The file of a clip or of a sound file, by its path; null if it does not exist. */
const mediaFileOf = (src: string) => (isSound(src) ? audioFileOf(src) : videoFileOf(src));
/** Length in seconds and whether there is sound, of a clip or a sound file; null if not known. */
async function mediaInfo(src: string, file: string): Promise<{ duration: number; hasAudio: boolean } | null> {
  if (!isSound(src)) return videoInfo(src);
  const duration = await audioSeconds(file);
  return duration > 0 ? { duration, hasAudio: true } : null;
}

/** The stored transcript of a clip (by its `video` path), or null. */
export async function readTranscript(video: string): Promise<Transcript | null> {
  const file = await mediaFileOf(video);
  if (!file) return null;
  try {
    const raw = JSON.parse(await readFile(transcriptFile(file), 'utf8')) as Transcript;
    return { language: String(raw.language ?? ''), words: wordsSchema.parse(raw.words), silences: silencesSchema.parse(raw.silences ?? []) };
  } catch {
    return null;
  }
}

/** Replace a clip's words (after a correction). Words are kept in time order. */
export async function writeTranscript(video: string, words: Word[], lang?: string, silences?: Silence[]): Promise<Transcript> {
  const file = await mediaFileOf(video);
  if (!file) throw new VideoError(isSound(video) ? 'This sound file does not exist.' : 'This video clip does not exist.', 404);
  const previous = await readTranscript(video);
  const transcript: Transcript = {
    language: lang ?? previous?.language ?? '',
    silences: silences ?? previous?.silences ?? [],
    words: wordsSchema
      .parse(words)
      .map((w) => ({ text: w.text, start: round(w.start), end: round(Math.max(w.end, w.start)) }))
      .sort((a, b) => a.start - b.start),
  };
  await writeFile(transcriptFile(file), JSON.stringify(transcript) + '\n', 'utf8');
  return transcript;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

// ---------- Engines ----------

/** Pieces whisper.cpp reports that are not speech: [_BEG_], [_TT_123], [BLANK_AUDIO], (music) ... */
const NOT_SPEECH = /^\s*(\[[^\]]*\]|\([^)]*\)|♪+)\s*$/;

interface WhisperToken {
  text: string;
  offsets: { from: number; to: number };
}

/** whisper.cpp reports word pieces; a piece that starts with a space starts a new word. */
function wordsFromTokens(segments: { tokens?: WhisperToken[] }[]): Word[] {
  const words: Word[] = [];
  for (const segment of segments) {
    let fresh = true; // the first piece of a segment always starts a word
    for (const token of segment.tokens ?? []) {
      if (NOT_SPEECH.test(token.text) || token.text === '') continue;
      const text = token.text.trim();
      const last = words.at(-1);
      // Punctuation and pieces without a leading space belong to the word before them.
      if (last && !fresh && (!/^\s/.test(token.text) || /^[.,!?;:%)\]…]+$/.test(text))) {
        last.text += text;
        last.end = Math.max(last.end, token.offsets.to / 1000);
      } else if (text) {
        words.push({ text, start: token.offsets.from / 1000, end: token.offsets.to / 1000 });
      }
      fresh = false;
    }
  }
  return words;
}

type Heard = Pick<Transcript, 'language' | 'words'>;

/**
 * The silences in a clip's sound. "Silent" is measured against the clip's own loudness, so a
 * quiet recording and a loud one are treated alike.
 */
async function detectSilences(file: string): Promise<Silence[]> {
  const run = (filter: string) =>
    new Promise<string>((resolve, reject) => {
      const child = spawn(ffmpegBin(), ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', filter, '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
      let log = '';
      child.stderr.on('data', (chunk: Buffer) => (log += chunk.toString('utf8')));
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve(log) : reject(new Error('ffmpeg could not read the sound of the clip'))));
    });
  const mean = Number((await run('volumedetect')).match(/mean_volume:\s*(-?[\d.]+) dB/)?.[1] ?? -20);
  const threshold = Math.max(-55, Math.min(-28, mean - 22));
  const log = await run(`silencedetect=noise=${threshold.toFixed(1)}dB:d=0.3`);
  const silences: Silence[] = [];
  let start: number | null = null;
  for (const [, kind, value] of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    if (kind === 'start') start = Math.max(0, Number(value));
    else if (start !== null) {
      silences.push([round(start), round(Number(value))]);
      start = null;
    }
  }
  // Silent to the very end: ffmpeg reports no end for it.
  if (start !== null) silences.push([round(start), Number.MAX_SAFE_INTEGER]);
  return silences;
}

async function transcribeLocal(wav: string, dir: string, onProgress: (fraction: number) => void): Promise<Heard> {
  const out = path.join(dir, 'out');
  // One thread per real core: the second thread of a core only slows the model down.
  const threads = Math.max(1, Math.min(8, Math.floor(os.cpus().length / 2)));
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      whisperBin(),
      // -ojf: JSON with a time for every word piece; -pp: progress on stderr.
      ['-m', whisperModel(), '-f', wav, '-l', language(), '-t', String(threads), '-ojf', '-of', out, '-pp', '-np'],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let tail = '';
    child.stderr.on('data', (chunk: Buffer) => {
      tail = (tail + chunk.toString('utf8')).slice(-2000);
      const seen = [...tail.matchAll(/progress\s*=\s*(\d+)%/g)].at(-1);
      if (seen) onProgress(Number(seen[1]) / 100);
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`whisper-cli failed: ${tail.trim().split('\n').slice(-2).join(' | ')}`))));
  });
  const result = JSON.parse(await readFile(`${out}.json`, 'utf8')) as {
    result?: { language?: string };
    transcription?: { tokens?: WhisperToken[] }[];
  };
  return { language: result.result?.language ?? '', words: wordsFromTokens(result.transcription ?? []) };
}

async function transcribeApi(audio: string): Promise<Heard> {
  const { key, url, model } = transcribeService();
  const form = new FormData();
  form.append('file', new Blob([await readFile(audio)], { type: 'audio/mp4' }), 'audio.m4a');
  form.append('model', model);
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'word');
  if (language() !== 'auto') form.append('language', language());
  const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(15 * 60 * 1000) });
  const body = (await res.json().catch(() => null)) as {
    language?: string;
    words?: { word?: string; start?: number; end?: number }[];
    error?: { message?: string };
  } | null;
  if (!res.ok) throw new VideoError(`The transcription service answered ${res.status}: ${body?.error?.message ?? 'no details'}`, 502);
  if (!Array.isArray(body?.words)) throw new VideoError('The transcription service did not return word times. Use a model that supports word timestamps.', 502);
  const words = body.words
    .filter((w) => typeof w.word === 'string' && w.word.trim() && Number.isFinite(w.start) && Number.isFinite(w.end))
    .map((w) => ({ text: w.word!.trim(), start: w.start!, end: w.end! }));
  return { language: body.language ?? '', words };
}

// ---------- Jobs ----------

const jobs = new Map<string, { progress: number; error?: string; done: boolean }>();
/** Clips wait their turn: speech-to-text uses every processor core. */
let queue: Promise<unknown> = Promise.resolve();

async function run(video: string, file: string, engine: 'local' | 'api', onProgress: (fraction: number) => void): Promise<void> {
  const info = await mediaInfo(video, file);
  if (info && !info.hasAudio) throw new VideoError('This clip has no sound to transcribe.');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mini-canvas-speech-'));
  await writeFile(busyFile(file), String(process.pid), 'utf8').catch(() => {});
  try {
    let transcript: Heard;
    if (engine === 'local') {
      const wav = path.join(dir, 'audio.wav');
      await runTool(ffmpegBin(), ['-v', 'error', '-y', '-i', file, '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav]);
      transcript = await transcribeLocal(wav, dir, onProgress);
    } else {
      // Small enough for the usual 25 MB upload limit: about 4 hours of speech.
      const audio = path.join(dir, 'audio.m4a');
      await runTool(ffmpegBin(), ['-v', 'error', '-y', '-i', file, '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'aac', '-b:a', '24k', audio]);
      if ((await stat(audio)).size > 24 * 1024 * 1024) throw new VideoError('This clip is too long for the transcription service. Use the local engine (scripts/install-whisper.sh).', 413);
      transcript = await transcribeApi(audio);
    }
    // The engine's word times are rough; the silences in the sound put them right.
    const length = info?.duration ?? Infinity;
    const silences = (await detectSilences(file)).map(([start, end]): Silence => [start, Math.min(end, Number.isFinite(length) ? length : end)]);
    const words = Number.isFinite(length) ? alignWords(transcript.words, silences, length) : transcript.words;
    await writeTranscript(video, words, transcript.language, silences);
  } finally {
    await rm(busyFile(file), { force: true });
    await rm(dir, { recursive: true, force: true });
  }
}

/** Start transcribing a clip in the background (no-op if it is already running). */
export async function startTranscript(video: string): Promise<TranscriptStatus> {
  const file = await mediaFileOf(video);
  if (!file) throw new VideoError(isSound(video) ? 'This sound file does not exist.' : 'This video clip does not exist.', 404);
  const engine = await transcribeEngine();
  if (!engine) throw new VideoError(NOT_SET_UP, 501);
  const running = jobs.get(video);
  if (running && !running.done) return { status: 'running', progress: running.progress };
  if (await busyElsewhere(file)) return { status: 'running', progress: 0 };

  const job: { progress: number; error?: string; done: boolean } = { progress: 0, done: false };
  jobs.set(video, job);
  queue = queue
    .then(() => run(video, file, engine, (fraction) => (job.progress = Math.max(job.progress, Math.min(0.99, fraction)))))
    .then(
      () => jobs.delete(video),
      (err: unknown) => {
        job.done = true;
        job.error = err instanceof VideoError ? err.message : 'The clip could not be transcribed.';
        if (!(err instanceof VideoError)) console.error('[transcribe]', err);
      },
    );
  return { status: 'running', progress: 0 };
}

/** Where a clip's transcript stands; with `full`, a finished transcript is included. */
export async function transcriptStatus(video: string, full = false): Promise<TranscriptStatus> {
  const job = jobs.get(video);
  if (job && !job.done) return { status: 'running', progress: job.progress };
  if (job?.error) return { status: 'error', progress: 0, error: job.error };
  const transcript = await readTranscript(video);
  if (!transcript) {
    const file = await mediaFileOf(video);
    return { status: file && (await busyElsewhere(file)) ? 'running' : 'none', progress: 0 };
  }
  return { status: 'done', progress: 1, ...(full ? { transcript } : {}) };
}

/**
 * Transcribe the reference videos that have no transcript yet, in the background: the agent reads
 * what is said in a reference (watch_video), and a transcript takes minutes, so it has to be under
 * way before the agent asks. They run one after another; at most `limit` are lined up per call. Never throws.
 */
export async function prepareTranscripts(videos: string[], limit = 4): Promise<void> {
  let started = 0;
  for (const video of videos) {
    if (started >= limit) return;
    try {
      const status = await transcriptStatus(video);
      if (status.status === 'running') started++;
      if (status.status !== 'none') continue;
      await startTranscript(video);
      started++;
    } catch {
      return; // no engine set up, or the file is gone: nothing to prepare
    }
  }
}

/** Transcribe a clip and wait for it (used by the agent's tool); returns the stored transcript. */
export async function ensureTranscript(video: string): Promise<Transcript> {
  const stored = await readTranscript(video);
  if (stored) return stored;
  await startTranscript(video);
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const status = await transcriptStatus(video, true);
    if (status.status === 'done' && status.transcript) return status.transcript;
    if (status.status === 'error') throw new VideoError(status.error ?? 'The clip could not be transcribed.');
    if (status.status === 'none') throw new VideoError('The clip could not be transcribed.');
  }
}
