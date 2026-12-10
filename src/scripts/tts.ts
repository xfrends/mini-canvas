/**
 * Voice-over from a written script (Sound tab): two buttons, one per engine, and the voice
 * settings of the project (/api/tts). An engine that cannot be used is turned off, with the
 * reason shown under the buttons.
 */
import { onCanvasChange } from './canvas-view.ts';
import { reloadUploads } from './uploads.ts';
import { useVoice } from './video.ts';

type Provider = 'openai' | 'elevenlabs' | 'google';

interface Status {
  project: { id: string; name: string };
  own: boolean;
  engine: 'local' | 'api';
  maxChars: number;
  local: { available: boolean; reason: string; blocked: '' | 'device' | 'install'; voices: string[]; voice: string; requirements: string; device: string };
  dialect: string;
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
const makeButton = $<HTMLButtonElement>('#tts-make');
const engineSelect = $<HTMLSelectElement>('#tts-engine');

/** Only the settings of the chosen way of making it are in the dialog. */
function showEngine(): void {
  for (const part of document.querySelectorAll<HTMLElement>('.tts-engine[data-engine]')) part.hidden = part.dataset.engine !== engineSelect.value;
}
engineSelect.addEventListener('change', showEngine);
const note = $('#tts-note');
const setup = $<HTMLButtonElement>('#tts-setup');

const dialog = $<HTMLDialogElement>('#tts-dialog');
const projectName = $('#tts-project');
const localState = $('#tts-local-state');
const requirements = $('#tts-requirements');
const device = $('#tts-device');
const localVoice = $<HTMLSelectElement>('#tts-local-voice');
const apiState = $('#tts-api-state');
const provider = $<HTMLSelectElement>('#tts-provider');
const key = $<HTMLInputElement>('#tts-key');
const voice = $<HTMLInputElement>('#tts-voice');
const voiceLabel = $('#tts-voice-label');
const model = $<HTMLInputElement>('#tts-model');
const url = $<HTMLInputElement>('#tts-url');
const keyRemove = $<HTMLButtonElement>('#tts-key-remove');
const dialect = $<HTMLInputElement>('#tts-dialect');
const dialectNote = $('#tts-dialect-note');
const dialogError = $('#tts-dialog-error');
const save = $<HTMLButtonElement>('#tts-save');

let status: Status | null = null;
let working: 'local' | 'api' | 'script' | null = null;
let info = '';
let failure = '';
let loadedFor = '';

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
  const empty = script.value.trim() === '';
  const local = status?.local;
  const api = status?.api;
  // One button: the settings say whether this computer or the paid service makes the voice.
  const engine = status?.engine ?? 'local';
  const ready = engine === 'api' ? !!api?.ready : !!local?.available;
  makeButton.disabled = !ready || working !== null || empty;
  writeButton.disabled = working !== null;
  writeButton.textContent = working === 'script' ? 'Writing the script…' : 'Write the script from this video';
  script.readOnly = working === 'script';
  makeButton.textContent = working === 'local' || working === 'api' ? 'Making the voice…' : 'Make the voice-over';
  const how =
    engine === 'api'
      ? api?.ready
        ? `With ${api.providerLabel} (paid): the script is sent there and billed to your account.`
        : `With the API service (paid), but it is off: ${api?.reason ?? ''}`
      : local?.available
        ? `On this computer (free), with the voice ${voiceName(local.voice)}.`
        : `On this computer, but it is off: ${local?.reason ?? ''}`;
  makeButton.title = how;

  const lines: string[] = [];
  if (failure) lines.push(failure);
  else if (status) {
    if (info) lines.push(info);
    lines.push(ready ? how : `${how} Change it in the voice settings below.`);
    if (ready && !empty) lines.push(`${script.value.trim().length} of ${status.maxChars} characters.`);
  }
  note.replaceChildren(
    ...lines.map((line) => {
      const row = document.createElement('span');
      row.textContent = line;
      return row;
    }),
  );
  note.classList.toggle('failed', failure !== '' || (!!status && !ready));
}

async function load(): Promise<void> {
  const { ok, data } = await call();
  if (ok) status = data as unknown as Status;
  render();
}

async function speak(): Promise<void> {
  if (working) return;
  const engine = status?.engine ?? 'local';
  working = engine;
  failure = '';
  render();
  const { ok, data } = await call({ action: 'speak', text: script.value });
  working = null;
  if (!ok) {
    failure = typeof data.error === 'string' ? data.error : 'The voice-over could not be made.';
    render();
    return;
  }
  const made = data as { src: string; name: string; duration: number };
  await useVoice(made.src, made.name, made.duration);
  void reloadUploads();
  render();
}

async function write(): Promise<void> {
  if (working) return;
  if (script.value.trim() && !window.confirm('Replace the script that is written here?')) return;
  working = 'script';
  failure = '';
  info = '';
  render();
  const { ok, data } = await call({ action: 'script' });
  working = null;
  if (!ok || typeof data.script !== 'string') {
    failure = typeof data.error === 'string' ? data.error : 'The script could not be written.';
  } else {
    script.value = data.script;
    info = `Written by ${String(data.agent)}. Read it through and change what you like, then choose a voice.`;
  }
  render();
}

// ---------- Settings dialog ----------

function fillProvider(): void {
  if (!status) return;
  const chosen = provider.value as Provider;
  const defaults = status.api.defaults[chosen];
  const stored = status.api.provider === chosen;
  // What a dialect can and cannot change differs per engine: say it, so nobody waits for an accent that will not come.
  const accent =
    chosen === 'openai'
      ? 'the OpenAI gpt-4o voices also speak with that accent'
      : chosen === 'google'
        ? 'with Google the accent comes from the voice name (id-ID Indonesian, jv-ID Javanese, su-ID Sundanese, en-GB British…)'
        : 'with ElevenLabs the accent comes from the voice you pick in its voice library';
  dialectNote.textContent = `The script is written in this dialect. The sound: ${accent}; the voice on this computer keeps the accent of the installed voice.`;
  voiceLabel.textContent =
    chosen === 'elevenlabs' ? 'Voice id (from your ElevenLabs voices)' : chosen === 'google' ? 'Voice name (it sets the language, e.g. id-ID-Wavenet-A)' : 'Voice';
  // Google picks the kind of voice by its name; there is no model to choose.
  (model.closest('label') as HTMLElement).hidden = chosen === 'google';
  voice.value = stored ? status.api.voice : '';
  voice.placeholder = defaults.voice || 'e.g. JBFqnCBsd6RMkjVDRZzb';
  model.value = stored ? status.api.model : '';
  model.placeholder = defaults.model;
  url.value = stored ? status.api.apiUrl : '';
  url.placeholder = defaults.url;
}

function openSettings(): void {
  if (!status) return;
  const { local, api } = status;
  projectName.textContent = status.project.name;
  $('#tts-own').textContent = status.own ? 'It has its own settings.' : 'It follows the general settings (Settings on the start page) until you save its own here.';
  requirements.textContent = local.requirements;
  device.textContent = local.device;
  localState.textContent = local.available ? 'Ready.' : `Off: ${local.reason}`;
  localState.classList.toggle('off', !local.available);
  localVoice.replaceChildren(
    ...local.voices.map((name) => {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = voiceName(name);
      return option;
    }),
  );
  localVoice.value = local.voice;
  localVoice.disabled = !local.available;
  (localVoice.closest('label') as HTMLElement).hidden = local.voices.length === 0;

  apiState.textContent = api.ready ? `Ready: ${api.providerLabel}, key ${api.keyHint}.` : `Off: ${api.reason}`;
  apiState.classList.toggle('off', !api.ready);
  provider.value = api.provider;
  engineSelect.value = status.engine;
  showEngine();
  dialect.value = status.dialect;
  key.value = '';
  key.placeholder = api.hasKey ? `Stored (${api.keyHint}). Type a new one to replace it.` : 'Paste the key of your account';
  keyRemove.hidden = !api.hasKey;
  fillProvider();
  dialogError.hidden = true;
  dialog.showModal();
}

async function saveSettings(extra: Record<string, unknown> = {}): Promise<void> {
  save.disabled = true;
  const body: Record<string, unknown> = {
    action: 'settings',
    engine: engineSelect.value,
    provider: provider.value,
    voice: voice.value.trim(),
    dialect: dialect.value.trim(),
    model: model.value.trim(),
    apiUrl: url.value.trim(),
    ...(localVoice.value ? { localVoice: localVoice.value } : {}),
    ...(key.value.trim() ? { apiKey: key.value.trim() } : {}),
    ...extra,
  };
  const { ok, data } = await call(body);
  save.disabled = false;
  if (!ok) {
    dialogError.textContent = typeof data.error === 'string' ? data.error : 'The settings could not be saved.';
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
    render();
  });
  makeButton.addEventListener('click', () => void speak());
  setup.addEventListener('click', openSettings);
  provider.addEventListener('change', fillProvider);
  save.addEventListener('click', () => void saveSettings());
  keyRemove.addEventListener('click', () => void saveSettings({ apiKey: '' }));
  render();
}
