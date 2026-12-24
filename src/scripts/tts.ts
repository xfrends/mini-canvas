/**
 * Voice-over from a written script (Sound tab), made the way the general settings say (Settings
 * page, /api/tts). An engine that cannot be used is turned off, with the reason shown under the
 * button. A project can only choose its own voice (the dialog "Voice for this project").
 *
 * The script is kept on the server for each design: it fills in by itself when the tab opens (the
 * one written before, else what the voice-over on the video says) and is saved while it is typed.
 */
import { onCanvasChange } from './canvas-view.ts';
import { reloadUploads } from './uploads.ts';
import { clock, soundGenerator, videoLength, type MadeSound } from './sound-gen.ts';

type Provider = 'openai' | 'elevenlabs' | 'google';

interface Status {
  project: { id: string; name: string };
  own: boolean;
  projectVoice: { voice: string; localVoice: string };
  engine: 'local' | 'api';
  maxChars: number;
  local: { available: boolean; reason: string; blocked: '' | 'device' | 'install'; voices: string[]; voice: string; requirements: string; device: string };
  dialect: string;
  script?: { designId: string; text: string; from: 'saved' | 'voice' | '' };
  api: {
    ready: boolean;
    reason: string;
    provider: Provider;
    providerLabel: string;
    hasKey: boolean;
    keyHint: string;
    apiUrl: string;
    model: string;
    voice: string;
    defaults: Record<Provider, { label: string; url: string; model: string; voice: string }>;
  };
}

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

const script = $<HTMLTextAreaElement>('#tts-text');
const writeButton = $<HTMLButtonElement>('#tts-write');
const lengthNote = $('#tts-length');
const countNote = $('#tts-count');
const infoText = $('#tts-info-text');
const undoButton = $<HTMLButtonElement>('#tts-undo');
const engineBox = $('#tts-engine');
const voiceNow = $('#tts-voice-now');
const howNow = $('#tts-how-now');
const settingsLink = $<HTMLAnchorElement>('#tts-settings');
const setup = $<HTMLButtonElement>('#tts-setup');

const dialog = $<HTMLDialogElement>('#tts-dialog');
const projectName = $('#tts-project');
const how = $('#tts-how');
const localVoice = $<HTMLSelectElement>('#tts-local-voice');
const voice = $<HTMLInputElement>('#tts-voice');
const voiceLabel = $('#tts-voice-label');
const voiceReset = $<HTMLButtonElement>('#tts-voice-reset');
const ownNote = $('#tts-own');
const dialogError = $('#tts-dialog-error');
const save = $<HTMLButtonElement>('#tts-save');
/** The dialog the script is in, opened from the Sound tab: make, listen, use. */
const generator = soundGenerator('voice', { make: 'Make the voice-over', idle: 'Generate a voice-over', ready: 'Voice-over ready: listen', what: 'voice-over' });
/** Words a voice speaks per second at a calm pace (as in lib/voice-script.ts). */
const WORDS_PER_SECOND = 2.2;

let status: Status | null = null;
let working: 'voice' | 'script' | null = null;
/** The script the AI's one took the place of, to bring back. */
let replaced: string | null = null;
let info = '';
let failure = '';
let loadedFor = '';
/** The design the script on screen belongs to, and the text last read from or saved to the server. */
let scriptDesign = '';
let synced = '';
let saveTimer: ReturnType<typeof setTimeout> | undefined;

/** Keep the script on the server for its design (soon after typing stops). */
function saveSoon(): void {
  clearTimeout(saveTimer);
  const designId = scriptDesign;
  const text = script.value;
  if (!designId || text === synced) return;
  saveTimer = setTimeout(() => {
    void call({ action: 'save_script', designId, text }).then(({ ok }) => {
      if (ok && designId === scriptDesign) synced = text;
    });
  }, 700);
}

/** Show the script kept for the design (or what its voice-over says), unless one is being typed for it. */
function fillScript(found: Status['script']): void {
  if (!found || working === 'script') return;
  const otherDesign = found.designId !== scriptDesign;
  // Same design and edited since: what is typed wins (it is being saved).
  if (!otherDesign && script.value !== synced) return;
  if (otherDesign) replaced = null;
  scriptDesign = found.designId;
  script.value = found.text;
  synced = found.from === 'saved' ? found.text : '';
  if (otherDesign || found.from === 'voice') {
    failure = '';
    info = found.from === 'voice' ? 'Filled in from the voice-over on the video.' : '';
  }
}

async function call(body?: Record<string, unknown>): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  try {
    const res = await fetch('/api/tts', body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    return { ok: res.ok, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  } catch {
    return { ok: false, data: { error: 'Mini Canvas could not be reached.' } };
  }
}

/** A voice name as people read it: "id_ID-news_tts-medium" -> "Indonesian (ID) · news tts · medium". */
function voiceName(name: string): string {
  const [locale = '', speaker = '', quality = ''] = name.split('-');
  const [language = '', region = ''] = locale.split('_');
  let spoken = language;
  try {
    spoken = new Intl.DisplayNames(['en'], { type: 'language' }).of(language) ?? language;
  } catch {
    // An unknown code: show it as it is.
  }
  return [`${spoken}${region ? ` (${region})` : ''}`, speaker.replace(/_/g, ' '), quality].filter(Boolean).join(' · ');
}

function render(): void {
  const text = script.value.trim();
  const local = status?.local;
  const api = status?.api;
  // The settings say whether this computer or the paid service makes the voice.
  const usesApi = status?.engine === 'api';
  const available = usesApi ? !!api?.ready : !!local?.available;

  writeButton.disabled = working !== null;
  writeButton.classList.toggle('busy', working === 'script');
  writeButton.textContent = working === 'script' ? 'Writing the script…' : text ? 'Rewrite it from this video' : 'Write the script from this video';
  script.readOnly = working !== null;

  // How long it takes to say, against the length of the video.
  const words = text ? text.split(/\s+/).length : 0;
  const spoken = words / WORDS_PER_SECOND;
  const total = videoLength();
  const over = spoken > total + 1;
  lengthNote.textContent = words === 0 ? `The video is ${clock(total)} long.` : `About ${clock(spoken)} spoken, the video is ${clock(total)}.${over ? ' Shorten it, or the end is cut off.' : ''}`;
  lengthNote.classList.toggle('over', over);
  countNote.textContent = status && script.value.length > status.maxChars * 0.8 ? `${script.value.length} / ${status.maxChars}` : '';
  infoText.textContent = info;
  undoButton.hidden = replaced === null || working !== null;

  if (!status) {
    voiceNow.textContent = 'Loading the voice…';
    howNow.textContent = '';
  } else if (!available) {
    voiceNow.textContent = usesApi ? `${api!.providerLabel} is not ready` : 'The voice on this computer is not ready';
    howNow.textContent = (usesApi ? api?.reason : local?.reason) ?? '';
  } else if (usesApi) {
    voiceNow.textContent = `Voice: ${status.projectVoice.voice || api!.voice || api!.defaults[api!.provider].voice || 'standard'}`;
    howNow.textContent = `${api!.providerLabel}, paid: billed to your account each time.`;
  } else {
    voiceNow.textContent = `Voice: ${voiceName(local!.voice)}`;
    howNow.textContent = 'On this computer, free.';
  }
  const off = status !== null && !available;
  engineBox.classList.toggle('off', off);
  setup.hidden = off;
  setup.disabled = !status;
  settingsLink.hidden = !off;

  generator.render({ working: working === 'voice', ready: available && text !== '' && working === null, error: failure });
}

async function load(): Promise<void> {
  const { ok, data } = await call();
  if (ok) {
    status = data as unknown as Status;
    fillScript(status.script);
  }
  render();
}

async function speak(): Promise<void> {
  if (working) return;
  working = 'voice';
  failure = '';
  info = '';
  const designId = scriptDesign;
  const text = script.value;
  render();
  const { ok, data } = await call({ action: 'speak', text });
  working = null;
  if (ok) void reloadUploads();
  // Another design was opened in the meantime: the file waits in the Uploads.
  if (designId !== scriptDesign) return void load();
  if (ok) {
    synced = text; // the server kept the script the voice was made from
    replaced = null;
    generator.setResult(data as unknown as MadeSound);
  } else failure = typeof data.error === 'string' ? data.error : 'The voice-over could not be made.';
  render();
}

async function write(): Promise<void> {
  if (working) return;
  working = 'script';
  failure = '';
  info = '';
  const designId = scriptDesign;
  const before = script.value;
  render();
  const { ok, data } = await call({ action: 'script' });
  working = null;
  if (designId !== scriptDesign) return void load();
  if (!ok || typeof data.script !== 'string') {
    failure = typeof data.error === 'string' ? data.error : 'The script could not be written.';
  } else {
    script.value = data.script;
    synced = data.script; // kept on the server already
    replaced = before.trim() ? before : null;
    info = `Written by ${String(data.agent)}. Read it through and change what you like.`;
  }
  render();
}

// ---------- Voice of the project ----------

/** The dialog: only the voice, for the way the general settings make the voice-over. */
function openSettings(): void {
  if (!status) return;
  const { local, api, engine } = status;
  projectName.textContent = status.project.name;
  const usesApi = engine === 'api';
  for (const part of dialog.querySelectorAll<HTMLElement>('[data-engine]')) part.hidden = part.dataset.engine !== engine;
  how.textContent = usesApi
    ? api.ready
      ? `Made with ${api.providerLabel} (paid).`
      : `Made with ${api.providerLabel}, but it is off: ${api.reason}`
    : local.available
      ? 'Made on this computer (free).'
      : `Made on this computer, but it is off: ${local.reason}`;
  how.classList.toggle('off', usesApi ? !api.ready : !local.available);

  // The general voice, as the choice that is there when the project has none of its own.
  const generalLocal = status.projectVoice.localVoice ? '' : local.voice;
  localVoice.replaceChildren(
    new Option(`General voice${generalLocal ? ` (${voiceName(generalLocal)})` : ''}`, ''),
    ...local.voices.map((name) => new Option(voiceName(name), name)),
  );
  localVoice.value = status.projectVoice.localVoice;
  localVoice.disabled = !local.available || local.voices.length === 0;

  const provider = api.provider;
  voiceLabel.textContent =
    provider === 'elevenlabs' ? 'Voice id (from your ElevenLabs voices)' : provider === 'google' ? 'Voice name (it sets the language, e.g. id-ID-Wavenet-A)' : 'Voice';
  voice.value = status.projectVoice.voice;
  // Empty = the general voice; show which one that is.
  const generalApi = status.projectVoice.voice ? '' : api.voice || api.defaults[provider].voice;
  voice.placeholder = generalApi ? `General voice: ${generalApi}` : 'e.g. JBFqnCBsd6RMkjVDRZzb';

  const mine = usesApi ? status.projectVoice.voice : status.projectVoice.localVoice;
  ownNote.textContent = mine ? 'This project has its own voice.' : 'This project uses the general voice. Pick another to give it its own.';
  voiceReset.hidden = !mine;
  dialogError.hidden = true;
  dialog.showModal();
}

async function saveVoice(change?: { voice: string; localVoice: string }): Promise<void> {
  if (!status) return;
  save.disabled = true;
  const body = change ?? (status.engine === 'api' ? { voice: voice.value.trim() } : { localVoice: localVoice.value });
  const { ok, data } = await call({ action: 'project_voice', ...body });
  save.disabled = false;
  if (!ok) {
    dialogError.textContent = typeof data.error === 'string' ? data.error : 'The voice could not be saved.';
    dialogError.hidden = false;
    return;
  }
  status = data as unknown as Status;
  failure = '';
  dialog.close();
  render();
}

export function initTts(): void {
  // The settings belong to the project: read them when the page opens and when the Sound tab does.
  onCanvasChange(() => {
    const project = document.querySelector<HTMLElement>('#topbar-project')?.dataset.project ?? 'project';
    if (project === loadedFor) return;
    loadedFor = project;
    void load();
  });
  document.querySelector('.rail-btn[data-tab="sound"]')?.addEventListener('click', () => void load());

  writeButton.addEventListener('click', () => void write());
  script.addEventListener('input', () => {
    failure = '';
    info = '';
    replaced = null;
    render();
    saveSoon();
  });
  undoButton.addEventListener('click', () => {
    if (replaced === null) return;
    script.value = replaced;
    replaced = null;
    info = '';
    render();
    saveSoon();
    script.focus();
  });
  // The settings may have been changed in another tab in the meantime.
  window.addEventListener('focus', () => void load());
  onCanvasChange(render); // the length of the video
  // Another design opened: its own script.
  document.addEventListener('mini-canvas:design-changed', () => void load());
  generator.make.addEventListener('click', () => void speak());
  setup.addEventListener('click', openSettings);
  $('#voice-generate').addEventListener('click', () => {
    generator.open();
    void load(); // the script kept for this design, and the settings as they are now
  });
  save.addEventListener('click', () => void saveVoice());
  voiceReset.addEventListener('click', () => void saveVoice({ voice: '', localVoice: '' }));
  render();
}
