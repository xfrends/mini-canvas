/**
 * Text to speech for the voice-over track: a written script becomes a sound file in the uploads.
 *
 * Two engines, and a project can use either:
 * - local: Piper (`piper`) with voice files, both installed by scripts/install-piper.sh into
 *   ~/.local/share/mini-canvas/piper/ (PIPER_DIR and PIPER_BIN override the locations). Free, and
 *   nothing leaves this computer. It is offered only when the computer meets the minimum below;
 *   otherwise it is turned off with the reason (localStatus).
 * - api: a paid speech service, with the project's own key: an OpenAI-compatible
 *   `/audio/speech` endpoint, or ElevenLabs. The script is sent to that service.
 *
 * The settings (which local voice, which service, its key) are kept per project, not per
 * design, in data/tts.json. The key never goes back to the browser.
 */
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { access, constants, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { audioSeconds, saveAudio, type AudioInfo } from './audio.ts';
import './env.ts';
import { dataPath } from './store.ts';
import { VideoError, ffmpegBin, runTool } from './videos.ts';

/** Longest script for one voice-over (the services cut off around here too). */
export const MAX_TTS_CHARS = 4000;

// ---------- Minimum computer for the local engine ----------

export const LOCAL_MIN = { cores: 2, memoryGb: 2 } as const;
export const LOCAL_REQUIREMENTS = `64-bit Linux or macOS, ${LOCAL_MIN.cores} CPU cores, ${LOCAL_MIN.memoryGb} GB of memory, 300 MB of disk`;
const SUPPORTED = new Set(['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64']);

const piperDir = () => process.env.PIPER_DIR ?? path.join(os.homedir(), '.local', 'share', 'mini-canvas', 'piper');
const piperBin = () => process.env.PIPER_BIN ?? path.join(piperDir(), 'piper', 'piper');
const voicesDir = () => path.join(piperDir(), 'voices');
const VOICE_NAME_RE = /^[A-Za-z0-9_-]{1,80}$/;

export interface LocalStatus {
  /** True if a voice-over can be made on this computer now. */
  available: boolean;
  /** Why not, in words for the user ('' when available). */
  reason: string;
  /** What is in the way: the computer itself, or only the installation. */
  blocked: '' | 'device' | 'install';
  /** Installed voices, by their Piper name (e.g. "id_ID-news_tts-medium"). */
  voices: string[];
  requirements: string;
  /** This computer, for the settings dialog. */
  device: string;
}

const gb = (bytes: number) => Math.round((bytes / 1024 ** 3) * 10) / 10;

async function installedVoices(): Promise<string[]> {
  try {
    const files = await readdir(voicesDir());
    return files
      .filter((f) => f.endsWith('.onnx') && files.includes(`${f}.json`))
      .map((f) => f.slice(0, -'.onnx'.length))
      .filter((name) => VOICE_NAME_RE.test(name))
      .sort();
  } catch {
    return [];
  }
}

/** Whether this computer can run the local engine, and if not, why. */
export async function localStatus(): Promise<LocalStatus> {
  const cores = os.cpus().length;
  const memory = gb(os.totalmem());
  const base = {
    voices: [] as string[],
    requirements: LOCAL_REQUIREMENTS,
    device: `${os.platform() === 'darwin' ? 'macOS' : os.platform()} ${os.arch()}, ${cores} CPU core${cores === 1 ? '' : 's'}, ${memory} GB of memory`,
  };
  const off = (blocked: 'device' | 'install', reason: string): LocalStatus => ({ ...base, available: false, blocked, reason });

  if (!SUPPORTED.has(`${os.platform()}-${os.arch()}`)) {
    return off('device', `The local voice does not run on this kind of computer (${os.platform()} ${os.arch()}); it needs 64-bit Linux or macOS.`);
  }
  if (cores < LOCAL_MIN.cores) {
    return off('device', `This computer has ${cores} CPU core; the local voice needs at least ${LOCAL_MIN.cores}.`);
  }
  // A little slack: a "2 GB" machine reports slightly less than 2.
  if (memory < LOCAL_MIN.memoryGb - 0.2) {
    return off('device', `This computer has ${memory} GB of memory; the local voice needs at least ${LOCAL_MIN.memoryGb} GB.`);
  }
  const runnable = await access(piperBin(), constants.X_OK).then(() => true, () => false);
  if (!runnable) return off('install', 'The local voice is not installed. Run scripts/install-piper.sh on this computer.');
  const voices = await installedVoices();
  if (voices.length === 0) return off('install', 'No voice is installed. Run scripts/install-piper.sh on this computer.');
  return { ...base, voices, available: true, blocked: '', reason: '' };
}

// ---------- Settings per project ----------

export const PROVIDERS = {
  openai: { label: 'OpenAI or compatible', url: 'https://api.openai.com/v1/audio/speech', model: 'gpt-4o-mini-tts', voice: 'alloy' },
  elevenlabs: { label: 'ElevenLabs', url: 'https://api.elevenlabs.io/v1/text-to-speech', model: 'eleven_multilingual_v2', voice: '' },
  // Google Cloud Text-to-Speech: the voice name carries the language (id-ID-Wavenet-A); it has no model setting.
  google: { label: 'Google Cloud Text-to-Speech', url: 'https://texttospeech.googleapis.com/v1/text:synthesize', model: '', voice: 'id-ID-Wavenet-A' },
} as const;
export type Provider = keyof typeof PROVIDERS;

const text = (max: number) => z.string().trim().max(max).default('');
const settingsSchema = z.object({
  /** Which of the two makes the voice-over: this computer (free) or the paid service. */
  engine: z.enum(['local', 'api']).default('local'),
  /** Piper voice for the local engine ('' = the first one installed). */
  localVoice: text(80),
  provider: z.enum(['openai', 'elevenlabs', 'google']).default('openai'),
  apiKey: text(400),
  /** '' = the provider's own address. */
  apiUrl: text(400),
  /** '' = the provider's default. */
  model: text(120),
  /** Voice name (OpenAI) or voice id (ElevenLabs). */
  voice: text(120),
  /**
   * Dialect or way of speaking, in the user's words ("Logat Jawa", "Jakarta santai"). The script
   * writer follows it in its wording; a service that takes speaking instructions gets it too.
   */
  dialect: text(120),
});
export type TtsSettings = z.infer<typeof settingsSchema>;

/**
 * What a project may set for itself: only which voice speaks (the person you hear). Everything
 * else (how the voice-over is made, the service, its key, model, address and the dialect) comes
 * from the general settings. `provider` = the service the API voice id was chosen for: an id
 * means nothing to another service, so it is used only while the general settings use that one.
 */
const projectVoiceSchema = z.object({
  provider: z.enum(['openai', 'elevenlabs', 'google']).optional(),
  /** API voice (name or id); '' = the general one. */
  voice: text(120),
  /** Piper voice of this computer; '' = the general one. */
  localVoice: text(80),
});
export type ProjectVoice = z.infer<typeof projectVoiceSchema>;

const settingsFile = () => dataPath('tts.json');
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(task: () => Promise<T>): Promise<T> => {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
};

/**
 * The key of the general settings (the Settings page): every project uses them; a project can
 * only choose its own voice.
 */
export const GENERAL = '*';

interface Stored {
  general: TtsSettings;
  projects: Record<string, ProjectVoice>;
}

/**
 * The file: the general settings under GENERAL, a project's voice under its id. Older files kept
 * whole settings per project: of those only the voice is read (and kept when the file is written).
 */
async function loadAll(): Promise<Stored> {
  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(await readFile(settingsFile(), 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object') raw = parsed as Record<string, unknown>;
  } catch {
    /* no settings yet */
  }
  const general = settingsSchema.safeParse(raw[GENERAL] ?? {});
  const projects: Record<string, ProjectVoice> = {};
  for (const [id, value] of Object.entries(raw)) {
    if (id === GENERAL) continue;
    const voice = projectVoiceSchema.safeParse(value);
    if (voice.success && (voice.data.voice || voice.data.localVoice)) projects[id] = voice.data;
  }
  return { general: general.success ? general.data : settingsSchema.parse({}), projects };
}

async function writeAll(stored: Stored): Promise<void> {
  const out: Record<string, unknown> = { [GENERAL]: stored.general, ...stored.projects };
  await writeFile(settingsFile(), JSON.stringify(out, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
}

/** The voice a project chose, as far as it applies with the general settings. */
function voiceOf(general: TtsSettings, own: ProjectVoice | undefined): ProjectVoice {
  return {
    provider: general.provider,
    voice: own?.voice && (!own.provider || own.provider === general.provider) ? own.voice : '',
    localVoice: own?.localVoice ?? '',
  };
}

/** The settings a project works with: the general ones, with the project's own voice if it chose one. */
export async function readSettings(projectId: string): Promise<TtsSettings> {
  const { general, projects } = await loadAll();
  if (projectId === GENERAL) return general;
  const own = voiceOf(general, projects[projectId]);
  return { ...general, voice: own.voice || general.voice, localVoice: own.localVoice || general.localVoice };
}

/** The voice a project chose for itself ('' = it uses the general one). */
export async function readProjectVoice(projectId: string): Promise<ProjectVoice> {
  const { general, projects } = await loadAll();
  return voiceOf(general, projects[projectId]);
}

/** Ids of the projects that chose a voice of their own. */
export async function projectsWithOwnSettings(): Promise<string[]> {
  return Object.keys((await loadAll()).projects);
}

/** Drop a project's own voice, so that it uses the general one again. */
export function forgetSettings(projectId: string): Promise<void> {
  return serial(async () => {
    const stored = await loadAll();
    if (!(projectId in stored.projects)) return;
    delete stored.projects[projectId];
    await writeAll(stored);
  });
}

export const settingsChangeSchema = z.object({
  engine: z.enum(['local', 'api']).optional(),
  localVoice: z.string().max(80).optional(),
  provider: z.enum(['openai', 'elevenlabs', 'google']).optional(),
  /** Left out = keep the stored key; '' = forget it. */
  apiKey: z.string().max(400).optional(),
  apiUrl: z.string().max(400).optional(),
  model: z.string().max(120).optional(),
  voice: z.string().max(120).optional(),
  dialect: z.string().max(120).optional(),
});

/** Change the general settings. */
export function saveSettings(change: z.infer<typeof settingsChangeSchema>): Promise<TtsSettings> {
  return serial(async () => {
    const stored = await loadAll();
    const before = stored.general;
    // A key belongs to one service: never carry it over to another.
    const otherService = change.provider && change.provider !== before.provider && change.apiKey === undefined;
    const next = settingsSchema.parse({ ...before, ...change, ...(otherService ? { apiKey: '' } : {}) });
    if (next.apiUrl && !/^https?:\/\//i.test(next.apiUrl)) throw new VideoError('The service address must start with https://.');
    stored.general = next;
    await writeAll(stored);
    return next;
  });
}

/** Choose the voice of a project ('' = use the general one). Nothing else can be set per project. */
export function saveProjectVoice(projectId: string, change: { voice?: string; localVoice?: string }): Promise<void> {
  return serial(async () => {
    const stored = await loadAll();
    const before = voiceOf(stored.general, stored.projects[projectId]);
    const next = projectVoiceSchema.parse({
      provider: stored.general.provider,
      voice: change.voice ?? before.voice,
      localVoice: change.localVoice ?? before.localVoice,
    });
    if (next.voice || next.localVoice) stored.projects[projectId] = next;
    else delete stored.projects[projectId];
    await writeAll(stored);
  });
}

/** What the browser may know about a project's API voice: everything but the key itself. */
export function apiStatus(settings: TtsSettings) {
  const provider = PROVIDERS[settings.provider];
  const missing = !settings.apiKey
    ? 'No API key yet.'
    : settings.provider === 'elevenlabs' && !settings.voice
      ? 'ElevenLabs needs a voice id.'
      : '';
  return {
    ready: missing === '',
    reason: missing,
    provider: settings.provider,
    providerLabel: provider.label,
    hasKey: settings.apiKey !== '',
    /** The last characters of the key, so the user can tell which one is stored. */
    keyHint: settings.apiKey ? `…${settings.apiKey.slice(-4)}` : '',
    apiUrl: settings.apiUrl,
    model: settings.model,
    voice: settings.voice,
    defaults: PROVIDERS,
  };
}

// ---------- Speaking ----------

/** One line of plain text: Piper speaks line by line, and the services want no control characters. */
const clean = (script: string) => script.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

function runPiper(model: string, script: string, output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const bin = piperBin();
    const child = spawn(bin, ['--model', model, '--output_file', output, '--sentence_silence', '0.3'], {
      cwd: path.dirname(bin),
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 5 * 60 * 1000);
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-2000);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`piper failed (${code}): ${stderr.trim().split('\n').slice(-2).join(' | ')}`));
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(script + '\n');
  });
}

/**
 * The settings `speak` works with: the project's own voice, else the general one, or `voice` (a
 * Piper voice for the local engine, a voice name or id for the service). Throws a VideoError if the
 * engine cannot speak with them, before anything is made.
 */
export async function voiceSettings(projectId: string, wanted: { engine?: 'local' | 'api'; voice?: string } = {}): Promise<TtsSettings> {
  const settings = await readSettings(projectId);
  const engine = wanted.engine ?? settings.engine;
  const next = { ...settings, engine, ...(wanted.voice ? (engine === 'local' ? { localVoice: wanted.voice } : { voice: wanted.voice }) : {}) };
  if (engine === 'local') {
    const { voices } = await requireLocal();
    if (wanted.voice && !voices.includes(wanted.voice)) throw new VideoError(`The voice "${wanted.voice}" is not installed here. Installed: ${voices.join(', ')}.`, 422);
  } else requireApi(next);
  return next;
}

async function requireLocal(): Promise<LocalStatus> {
  const status = await localStatus();
  if (!status.available) throw new VideoError(status.reason, status.blocked === 'device' ? 422 : 501);
  return status;
}

function requireApi(settings: TtsSettings): void {
  const status = apiStatus(settings);
  if (!status.ready) throw new VideoError(status.reason, 422);
}

async function speakLocal(settings: TtsSettings, script: string, output: string): Promise<void> {
  const status = await requireLocal();
  const voice = status.voices.includes(settings.localVoice) ? settings.localVoice : status.voices[0]!;
  try {
    await runPiper(path.join(voicesDir(), `${voice}.onnx`), script, output);
  } catch (err) {
    console.error('[tts]', err);
    throw new VideoError('The local voice could not make this voice-over. Try a shorter script, or install the voice again.', 500);
  }
}

async function speakApi(settings: TtsSettings, script: string, output: string): Promise<void> {
  requireApi(settings);
  const provider = PROVIDERS[settings.provider];
  const model = settings.model || provider.model;
  const base = (settings.apiUrl || provider.url).replace(/\/+$/, '');
  const request: { url: string; headers: Record<string, string>; body: unknown } =
    settings.provider === 'elevenlabs'
      ? {
          url: `${base}/${encodeURIComponent(settings.voice)}?output_format=mp3_44100_128`,
          headers: { 'xi-api-key': settings.apiKey },
          body: { text: script, model_id: model },
        }
      : settings.provider === 'google'
        ? (() => {
            const voice = settings.voice || provider.voice;
            // "id-ID-Wavenet-A" -> language "id-ID".
            const languageCode = voice.split('-').slice(0, 2).join('-');
            return {
              url: base,
              headers: { 'x-goog-api-key': settings.apiKey },
              body: { input: { text: script }, voice: { languageCode, name: voice }, audioConfig: { audioEncoding: 'MP3' } },
            };
          })()
        : {
          url: base,
          headers: { authorization: `Bearer ${settings.apiKey}` },
          body: {
            model,
            voice: settings.voice || provider.voice,
            input: script,
            response_format: 'mp3',
            // Only the gpt-4o voices follow instructions; other models and services are not sent the field.
            ...(settings.dialect && /^gpt-4o/i.test(model) ? { instructions: `Speak in this dialect and accent: ${settings.dialect}.` } : {}),
          },
        };
  let res: Response;
  try {
    res = await fetch(request.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...request.headers },
      body: JSON.stringify(request.body),
      signal: AbortSignal.timeout(3 * 60 * 1000),
    });
  } catch {
    throw new VideoError(`The speech service (${provider.label}) could not be reached. Check the address and the connection.`, 502);
  }
  if (!res.ok) {
    // The service's own words say what is wrong (bad key, no credit, unknown voice).
    const raw = (await res.text().catch(() => '')).slice(0, 2000);
    let said = '';
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: string } | string; detail?: { message?: string } | string; message?: string };
      const from = parsed.error ?? parsed.detail ?? parsed.message;
      said = typeof from === 'string' ? from : (from?.message ?? '');
    } catch {
      said = '';
    }
    throw new VideoError(`The speech service answered ${res.status}${said ? `: ${said.slice(0, 300)}` : '.'}`, 502);
  }
  let bytes: Buffer;
  if (settings.provider === 'google') {
    // Google answers with JSON: the sound as base64 in `audioContent`.
    const answer = (await res.json().catch(() => ({}))) as { audioContent?: string };
    bytes = Buffer.from(answer.audioContent ?? '', 'base64');
  } else bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length === 0) throw new VideoError('The speech service sent back no sound.', 502);
  await writeFile(output, bytes);
}

/** Sound quieter than this is silence; the services' MP3s are not quite silent in their pauses. */
const SILENCE = '-50dB';
/** What is kept of the silence, so that a soft first or last sound is not cut off. */
const SILENCE_KEPT_SECONDS = 0.05;

/** A copy of a recording without the silence at its start and end; pauses inside it stay. */
async function trimSilence(file: string, output: string): Promise<void> {
  const cut = `silenceremove=start_periods=1:start_duration=0.02:start_threshold=${SILENCE}:start_silence=${SILENCE_KEPT_SECONDS}:detection=peak`;
  await runTool(ffmpegBin(), ['-v', 'error', '-y', '-i', file, '-af', `${cut},areverse,${cut},areverse`, output]);
  if ((await audioSeconds(output)) <= SILENCE_KEPT_SECONDS * 2) throw new VideoError('The voice made a recording with nothing in it. Change the text and try again.', 502);
}

/**
 * Speak a script with one of the project's engines and store the result as a sound file
 * (not placed in a folder yet: the caller does that).
 */
export async function speak(projectId: string, engine: 'local' | 'api', script: string): Promise<AudioInfo> {
  return speakWith({ ...(await readSettings(projectId)), engine }, script);
}

/**
 * Speak a script with these settings (voiceSettings). `trim` cuts the silence off both ends;
 * `title` = what the file is named after, if not the words that are said.
 */
export async function speakWith(settings: TtsSettings, script: string, options: { trim?: boolean; title?: string } = {}): Promise<AudioInfo> {
  const said = clean(script);
  if (!said) throw new VideoError('Write what the voice should say first.');
  if (said.length > MAX_TTS_CHARS) throw new VideoError(`The script is too long (${said.length} characters; the most is ${MAX_TTS_CHARS}). Split it in two.`);
  const { engine } = settings;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mini-canvas-tts-'));
  try {
    let output = path.join(dir, engine === 'local' ? 'voice.wav' : 'voice.mp3');
    if (engine === 'local') await speakLocal(settings, said, output);
    else await speakApi(settings, said, output);
    if (options.trim) {
      const trimmed = path.join(dir, 'trimmed.wav');
      await trimSilence(output, trimmed);
      output = trimmed;
    }
    const words = (clean(options.title ?? '') || said).split(' ').slice(0, 6).join(' ');
    const name = `Voice-over: ${words.length > 48 ? `${words.slice(0, 48)}…` : words}`;
    return await saveAudio(Readable.toWeb(createReadStream(output)) as ReadableStream<Uint8Array>, name);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
