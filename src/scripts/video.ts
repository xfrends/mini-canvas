/**
 * The video tools of the editor: the design as a video. Every slide is one scene.
 *
 * Where they are: settings live in the Properties panel on the right, for whatever the timeline
 * points at (see `inspect`): the selected element ("Motion in the video"), or the scene, its
 * camera, the subtitles, the voice-over or the music. With nothing selected a video shows its
 * scene. The left rail keeps what adds things: the Scene tab (preview and download) and the
 * Sound tab (make or choose a voice-over, choose music). Sound, motion and the timeline are
 * offered only when the design is used as a video (`body[data-mode]`, see syncMode); a slide
 * design shows one Video tab, whose button opens the slide's length in Properties.
 *
 * - This scene: seconds on screen and the transition it comes in with (saved on the slide), and
 *   the start point / sound of each video clip on it.
 *   Clips are uploaded in the Uploads menu (uploads.ts) and added to the slide from there.
 * - Camera: keyframes that zoom in on a part of the scene and move across it.
 * - Animation: how the selected element comes in and leaves during its scene, and the keyframes
 *   of its own motion in between (animation.ts).
 * - Subtitles: a clip or the voice-over can be transcribed (speech to text, by the server); the
 *   words are then shown while they are said (the word being said can be marked), and a clip can
 *   be cut into scenes at the speaker's pauses.
 * - Music: one background track for the whole video (stored by the server, kept on the design).
 * - Voice-over: a second track, apart from the music; the music is turned down while it plays.
 * - Preview: plays the scenes in the browser. Each scene is stacked the way the export stacks it:
 *   runs of ordinary elements as SVG layers, with <video> elements between them. Animated
 *   elements are moved every frame by the same function the export uses.
 * - Download MP4: the server renders the file with ffmpeg as a background job (lib/video-jobs.ts);
 *   progress is polled here, then the file is downloaded.
 */
import { animationAt, cameraAt, cameraMatrix, cameraTrack, hasCamera, isAnimated, travelFor, wordCount, type CameraKey, type Ease, type Keyframe, type Resolved } from './animation.ts';
import { duckAt } from './audio-mix.ts';
import { captionElements, type Measure, type Word } from './captions.ts';
import { getRenderedCanvas, isVideoDesign, onCanvasChange, postAction, type CanvasElement, type CanvasState, type Slide } from './canvas-view.ts';
import { showCameraGizmo } from './camera-gizmo.ts';
import { showSubtitleGizmo } from './subtitle-gizmo.ts';
import { commitSelected, getSelected, onEditorSync, selectElement } from './editor.ts';
import { FONT_STACKS, applyAnimation, fitTexts, renderAnimated, renderElement, svgEl } from './render.ts';

/** Must match TRANSITION_SECONDS in lib/canvas.ts. */
const TRANSITION_MS = 500;

export interface ClipInfo {
  video: string;
  poster: string;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  /** File name it was uploaded with, if known. */
  name?: string;
}

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

const sceneTitle = $('#video-scene-title');
const durationInput = $<HTMLInputElement>('#video-duration');
const transitionSelect = $<HTMLSelectElement>('#video-transition');
const clipList = $('#video-clips');
const animHint = $('#anim-hint');
const animControls = $('#anim-controls');
const animIn = $<HTMLSelectElement>('#anim-in');
const animStart = $<HTMLInputElement>('#anim-start');
const animDuration = $<HTMLInputElement>('#anim-duration');
const animOut = $<HTMLSelectElement>('#anim-out');
const animEnd = $<HTMLInputElement>('#anim-end');
const capOn = $<HTMLInputElement>('#cap-on');
const capControls = $('#cap-controls');
const capSize = $<HTMLInputElement>('#cap-size');
const capWords = $<HTMLInputElement>('#cap-words');
const capPosition = $<HTMLInputElement>('#cap-position');
const capPlate = $<HTMLInputElement>('#cap-plate');
const capHighlight = $<HTMLSelectElement>('#cap-highlight');
const capHighlightColor = $<HTMLInputElement>('#cap-highlight-color');
const camList = $('#cam-list');
const camAdd = $<HTMLButtonElement>('#cam-add');
const kfSection = $('#kf-section');
const kfList = $('#kf-list');
const kfAdd = $<HTMLButtonElement>('#kf-add');
const animPinned = $<HTMLInputElement>('#anim-pinned');
const voiceSpeech = $('#voice-speech');
const propsEmpty = $('#props-empty');
const propType = $('#prop-type');
const voiceOpen = $<HTMLButtonElement>('#voice-open');
const musicOpen = $<HTMLButtonElement>('#music-open');
const motionSection = $('#motion-section');
const railVideo = $('#rail-video');
const sideTitle = $('#side-title');
const transcriptDialog = $<HTMLDialogElement>('#transcript-dialog');
const transcriptText = $<HTMLTextAreaElement>('#transcript-text');
const transcriptCount = $('#transcript-count');
const transcriptSave = $<HTMLButtonElement>('#transcript-save');
const musicNone = $('#music-none');
const musicRow = $('#music-row');
const musicName = $('#music-name');
const musicVolume = $<HTMLInputElement>('#music-volume');
const musicRemove = $<HTMLButtonElement>('#music-remove');
const voiceNone = $('#voice-none');
const voiceRow = $('#voice-row');
const voiceName = $('#voice-name');
const voiceVolume = $<HTMLInputElement>('#voice-volume');
const voiceStart = $<HTMLInputElement>('#voice-start');
const voiceDuck = $<HTMLInputElement>('#voice-duck');
const voiceRemove = $<HTMLButtonElement>('#voice-remove');
const totalLabel = $('#video-total');
const previewButton = $<HTMLButtonElement>('#video-preview-btn');
const exportButton = $<HTMLButtonElement>('#video-export');
const exportLabel = $('#video-export-label');
const statusLabel = $('#video-status');
const menuButton = $<HTMLButtonElement>('#download-video');
const shareMenu = $('#pop-share');

const dialog = $<HTMLDialogElement>('#video-preview');
const stage = $('#vp-stage');
const playButton = $<HTMLButtonElement>('#vp-play');
const seekInput = $<HTMLInputElement>('#vp-seek');
const timeLabel = $('#vp-time');
const closeButton = $<HTMLButtonElement>('#vp-close');

/** m:ss, or m:ss.s for lengths that are not whole seconds. */
function clock(seconds: number): string {
  const whole = Math.floor(seconds + 1e-6);
  const tenth = Math.round((seconds - whole) * 10);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}${tenth > 0 && tenth < 10 ? `.${tenth}` : ''}`;
}

const isClip = (el: CanvasElement) => el.type === 'video' && Boolean(el.video);
const totalSeconds = (state: CanvasState) => state.slides.reduce((sum, slide) => sum + slide.duration, 0);

// ---------- Transcripts ----------

interface Speech {
  status: 'none' | 'running' | 'done' | 'error';
  progress: number;
  error?: string;
  /** Which speech-to-text the server has, or null if none is set up. */
  engine: 'local' | 'api' | null;
  transcript?: { language: string; words: Word[] };
}

/** What is known about each clip's transcript, by its `video` path. */
const speech = new Map<string, Speech>();
let speechTimer = 0;

export async function fetchSpeech(video: string, full = false): Promise<Speech | null> {
  try {
    const res = await fetch(`/api/videos/transcript?video=${encodeURIComponent(video)}${full ? '&full=1' : ''}`, { cache: 'no-store' });
    return res.ok ? ((await res.json()) as Speech) : null;
  } catch {
    return null;
  }
}

/** Refresh the transcript status of the clips on the active slide; keeps polling while one is running. */
async function loadSpeech(): Promise<void> {
  window.clearTimeout(speechTimer);
  const state = getRenderedCanvas()?.state;
  const clips = state?.slides[state.activeSlide - 1]?.elements.filter(isClip) ?? [];
  const videos = [...new Set([...clips.map((c) => c.video), ...(state?.voice ? [state.voice.src] : [])])];
  let finished = false;
  await Promise.all(
    videos.map(async (video) => {
      const before = speech.get(video)?.status;
      const status = await fetchSpeech(video);
      if (status) speech.set(video, status);
      if (status?.status === 'done' && before !== undefined && before !== 'done') finished = true;
    }),
  );
  // A transcription that just finished: the timeline reads the words now.
  if (finished) document.dispatchEvent(new CustomEvent('mini-canvas:transcript-changed'));
  const now = getRenderedCanvas()?.state;
  if (now) syncPanel(now);
  if (videos.some((video) => speech.get(video)?.status === 'running')) speechTimer = window.setTimeout(() => void loadSpeech(), 2000);
}

async function transcribe(video: string): Promise<void> {
  const res = await fetch('/api/videos/transcript', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ video }) });
  const body = (await res.json().catch(() => ({}))) as Partial<Speech> & { error?: string };
  if (!res.ok) return window.alert(body.error ?? 'Could not start the transcription.');
  speech.set(video, { status: 'running', progress: 0, engine: speech.get(video)?.engine ?? null });
  void loadSpeech();
}

/** The clip whose transcript is open in the dialog, and its words. */
let editing: { video: string; words: Word[] } | null = null;

async function openTranscript(video: string): Promise<void> {
  const status = await fetchSpeech(video, true);
  if (!status?.transcript) return;
  editing = { video, words: status.transcript.words };
  transcriptText.value = editing.words.map((w) => w.text).join(' ');
  countTranscript();
  transcriptDialog.showModal();
}

/** Words typed vs. words there were: saving is possible only when they match. */
function countTranscript(): string[] {
  const typed = transcriptText.value.split(/\s+/).filter(Boolean);
  const wanted = editing?.words.length ?? 0;
  transcriptSave.disabled = typed.length !== wanted;
  transcriptCount.textContent = typed.length === wanted ? `${wanted} words` : `${typed.length} words now, ${wanted} before: put back or take out ${Math.abs(typed.length - wanted)}.`;
  return typed;
}

async function saveTranscript(): Promise<void> {
  if (!editing) return;
  const typed = countTranscript();
  if (typed.length !== editing.words.length) return;
  const words = editing.words.map((w, i) => ({ ...w, text: typed[i]!.slice(0, 80) }));
  const res = await fetch('/api/videos/transcript', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ video: editing.video, words }) });
  if (!res.ok) return window.alert('The transcript could not be saved.');
  transcriptDialog.close();
  document.dispatchEvent(new CustomEvent('mini-canvas:transcript-changed'));
}

/**
 * The line under a clip: transcribe it, or (once transcribed) correct it and cut the clip by it.
 * For the voice-over (`el.id` = '') the same, without the cutting.
 */
function speechRow(el: Pick<CanvasElement, 'id' | 'video'>): HTMLElement {
  const row = document.createElement('div');
  row.className = 'video-speech';
  const status = speech.get(el.video);
  const voice = el.id === '';
  const button = (label: string, title: string, run: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', run);
    return b;
  };
  if (!status) return row;
  if (status.status === 'running') {
    row.textContent = `Transcribing… ${Math.round(status.progress * 100)}%`;
  } else if (status.status === 'done') {
    row.append(
      button('Edit transcript', 'Fix words the speech-to-text got wrong', () => void openTranscript(el.video)),
    );
    if (voice) row.append(getRenderedCanvas()?.state.captions ? 'Shown as subtitles.' : 'Turn on Subtitles above to show the words.');
    else row.append(
      button('Cut at pauses', 'Replace this scene by one scene per sentence, without the silences in between', () => {
        if (window.confirm('Cut this clip into scenes at the pauses of the speaker? The silences are dropped.')) void postAction({ action: 'cut_clip', id: el.id });
      }),
    );
  } else if (!status.engine) {
    row.textContent = 'Subtitles and automatic cuts need speech-to-text: see "Video" in the README to set it up.';
  } else {
    if (status.status === 'error') row.append(status.error ?? 'The clip could not be transcribed.');
    row.append(
      button(voice ? 'Transcribe for subtitles' : 'Transcribe', status.engine === 'local' ? 'Turn the speech into text on this computer (takes about as long as the clip, or longer)' : 'Turn the speech into text with the transcription service', () => void transcribe(el.video)),
    );
  }
  return row;
}

// ---------- This scene ----------

/** One row per clip on the active slide: where it starts and whether its sound plays. */
function clipRow(el: CanvasElement, index: number): HTMLElement {
  const row = document.createElement('div');
  row.className = 'video-clip';

  const thumb = document.createElement('img');
  thumb.src = el.src;
  thumb.alt = '';

  const start = document.createElement('label');
  start.className = 'prop';
  const startText = document.createElement('span');
  startText.textContent = `Clip ${index + 1} starts at (s)`;
  const startInput = document.createElement('input');
  startInput.type = 'number';
  startInput.min = '0';
  startInput.step = 'any';
  startInput.value = String(el.trimStart ?? 0);
  startInput.addEventListener('change', () => {
    const value = Math.max(0, Number(startInput.value) || 0);
    void postAction({ action: 'update_element', id: el.id, patch: { trimStart: value } });
  });
  start.append(startText, startInput);

  const sound = document.createElement('label');
  sound.className = 'video-sound';
  const soundInput = document.createElement('input');
  soundInput.type = 'checkbox';
  soundInput.checked = !el.muted;
  soundInput.addEventListener('change', () => {
    void postAction({ action: 'update_element', id: el.id, patch: { muted: !soundInput.checked } });
  });
  sound.append(soundInput, 'Sound');

  row.append(thumb, start, sound, speechRow(el));
  return row;
}

/** What the clip rows currently show, so polling doesn't rebuild them under the user's cursor. */
let clipKey = '';
/** The clips whose transcript status was last asked for. */
let speechKey = '';

/** Save the subtitle settings as the controls show them (`on` = false turns subtitles off). */
function saveCaptions(on = true): void {
  const state = getRenderedCanvas()?.state;
  if (!state) return;
  if (!on) return void postAction({ action: 'set_captions', captions: null });
  const old = state.captions;
  const number = (input: HTMLInputElement, fallback: number) => (input.value !== '' && input.checkValidity() ? Number(input.value) : fallback);
  void postAction({
    action: 'set_captions',
    captions: old
      ? {
          ...old,
          size: number(capSize, old.size),
          maxWords: number(capWords, old.maxWords),
          position: Number(capPosition.value) / 100,
          plate: capPlate.checked,
          highlight: capHighlight.value,
          highlightColor: capHighlightColor.value,
        }
      : // First time: a line of about 3% of the canvas height, in the lower third.
        { size: Math.round(state.height * 0.03), position: 0.74, color: '#ffffff', maxWords: 4, plate: true, highlight: 'none', highlightColor: '#ffd60a' },
  });
}

/**
 * Video editor or slide editor: tools that only make sense for a video are hidden in a slide
 * design. If the tab that was open is one of those, the scene settings take its place.
 */
function syncMode(state: CanvasState): void {
  const mode = isVideoDesign(state) ? 'video' : 'slides';
  if (document.body.dataset.mode === mode) return;
  document.body.dataset.mode = mode;
  const name = mode === 'video' ? 'Scene' : 'Video';
  railVideo.querySelector('span')!.textContent = name;
  if (railVideo.getAttribute('aria-pressed') === 'true') sideTitle.textContent = name;
  const open = document.querySelector<HTMLElement>('.rail-btn.video-only[aria-pressed="true"]');
  if (mode === 'slides' && open) document.dispatchEvent(new CustomEvent('mini-canvas:show-tab', { detail: 'video' }));
  syncAnimation(getSelected());
}

// ---------- What Properties shows when no element is selected ----------

/** The parts of a video that are not elements, each with its settings in Properties. */
export type Inspect = 'scene' | 'camera' | 'subtitles' | 'voice' | 'music';
const INSPECT_NAMES: Record<Inspect, string> = { scene: 'Scene', camera: 'Camera', subtitles: 'Subtitles', voice: 'Voice-over', music: 'Music' };

/** What the user pointed at last (null = nothing: a video then shows its scene). */
let inspecting: Inspect | null = null;
/** The camera keyframe the frame on the canvas shows. */
let camIndex = 0;

/** Open the settings of a part of the video in Properties (the element selection is dropped). */
export function inspect(kind: Inspect): void {
  selectElement(null);
  inspecting = kind;
  document.dispatchEvent(new CustomEvent('mini-canvas:open-panel'));
  syncInspector();
  document.querySelector('.props')?.scrollTo({ top: 0 });
}

function syncInspector(): void {
  const state = getRenderedCanvas()?.state;
  if (!state) return;
  const selected = getSelected();
  if (selected) inspecting = null;
  let kind: Inspect | null = selected ? null : (inspecting ?? (document.body.dataset.mode === 'video' ? 'scene' : null));
  // A sound that was removed has no settings left.
  if ((kind === 'voice' && !state.voice) || (kind === 'music' && !state.music)) kind = inspecting = document.body.dataset.mode === 'video' ? 'scene' : null;
  for (const block of document.querySelectorAll<HTMLElement>('.insp')) block.hidden = block.dataset.insp !== kind;
  if (kind) {
    propsEmpty.hidden = true;
    propType.textContent = kind === 'scene' ? `Scene ${state.activeSlide}` : INSPECT_NAMES[kind];
  }
  const before = document.body.dataset.inspect ?? '';
  document.body.dataset.inspect = kind ?? '';

  const slide = state.slides[state.activeSlide - 1];
  const keys = (slide?.camera ?? []) as CameraKey[];
  camIndex = Math.max(0, Math.min(camIndex, keys.length - 1));
  [...camList.children].forEach((card, i) => card.classList.toggle('kf-current', i === camIndex));
  showCameraGizmo(kind === 'camera' && keys.length > 0 ? { slide: state.activeSlide, keys, index: camIndex } : null);
  showSubtitleGizmo(kind === 'subtitles' ? state : null);
  if (before !== (kind ?? '')) document.dispatchEvent(new CustomEvent('mini-canvas:inspect-changed'));
}

function syncPanel(state: CanvasState): void {
  syncMode(state);
  const number = state.activeSlide;
  const slide = state.slides[number - 1];
  if (!slide) return;
  sceneTitle.textContent = state.slides.length > 1 ? `Scene ${number} of ${state.slides.length}` : 'This scene';
  // Don't overwrite a field the user is typing in.
  if (document.activeElement !== durationInput) durationInput.value = String(slide.duration);
  transitionSelect.value = slide.transition;
  // The first scene has nothing to come in from.
  transitionSelect.disabled = number === 1;
  transitionSelect.title = number === 1 ? 'The first scene has no transition' : '';

  const clips = slide.elements.filter(isClip);
  const key = JSON.stringify([slide.id, clips.map((c) => [c.id, c.src, c.trimStart, c.muted, speech.get(c.video)])]);
  if (key !== clipKey && !clipList.contains(document.activeElement)) {
    clipKey = key;
    clipList.replaceChildren(...clips.map(clipRow));
  }
  // New clips on screen: find out where their transcripts stand.
  const shown = [...clips.map((c) => c.video), state.voice?.src ?? ''].join('|');
  if (shown !== speechKey) {
    speechKey = shown;
    void loadSpeech();
  }

  capOn.checked = Boolean(state.captions);
  capControls.hidden = !state.captions;
  if (state.captions) {
    if (document.activeElement !== capSize) capSize.value = String(state.captions.size);
    if (document.activeElement !== capWords) capWords.value = String(state.captions.maxWords);
    if (document.activeElement !== capPosition) capPosition.value = String(Math.round(state.captions.position * 100));
    capPlate.checked = state.captions.plate;
    capHighlight.value = state.captions.highlight ?? 'none';
    capHighlightColor.value = state.captions.highlightColor ?? '#ffd60a';
    capHighlightColor.disabled = capHighlight.value === 'none';
  }

  syncKeyframes(camList, (slide.camera ?? []) as unknown as Key[], CAMERA_COLUMNS, `cam:${slide.id}`, slide.duration, (camera) =>
    void postAction({ action: 'set_scene', slide: number, camera }),
  );

  musicRow.hidden = !state.music;
  musicNone.hidden = Boolean(state.music);
  if (state.music) {
    musicName.textContent = state.music.name || 'Music';
    if (document.activeElement !== musicVolume) musicVolume.value = String(Math.round(state.music.volume * 100));
  }
  voiceRow.hidden = !state.voice;
  voiceNone.hidden = Boolean(state.voice);
  if (state.voice) {
    voiceName.textContent = state.voice.name || 'Voice-over';
    if (document.activeElement !== voiceVolume) voiceVolume.value = String(Math.round(state.voice.volume * 100));
    if (document.activeElement !== voiceStart) voiceStart.value = String(state.voice.start);
    voiceDuck.checked = state.voice.duck;
    const spoken = JSON.stringify([state.voice.src, speech.get(state.voice.src), Boolean(state.captions)]);
    if (spoken !== voiceSpeech.dataset.key) {
      voiceSpeech.dataset.key = spoken;
      voiceSpeech.replaceChildren(...speechRow({ id: '', video: state.voice.src }).childNodes);
    }
  }

  voiceOpen.hidden = !state.voice;
  voiceOpen.textContent = `${state.voice?.name || 'Voice-over'}: volume, start, subtitles…`;
  voiceOpen.title = voiceOpen.textContent;
  musicOpen.hidden = !state.music;
  musicOpen.textContent = `${state.music?.name || 'Music'}: volume…`;
  musicOpen.title = musicOpen.textContent;
  syncInspector();

  const scenes = state.slides.length;
  totalLabel.textContent = `${clock(totalSeconds(state))} long · ${scenes} ${scenes === 1 ? 'scene' : 'scenes'} · ${state.width} × ${state.height}`;
}

function saveDuration(): void {
  const state = getRenderedCanvas()?.state;
  const value = Number(durationInput.value);
  if (!state || !durationInput.checkValidity() || !(value > 0)) return;
  void postAction({ action: 'set_scene', slide: state.activeSlide, duration: value });
}

// ---------- Keyframe lists (an element's motion, a scene's camera) ----------

/** One number of a keyframe, as the list shows it. */
interface Column {
  key: string;
  label: string;
  title?: string;
  min?: string;
  max?: string;
  /** Shown value = stored value x this (e.g. 100 for a share shown as a percentage). */
  times: number;
  /** The value a new first keyframe starts with (shown). */
  rest: number;
}

type Key = { t: number; ease?: Ease } & Record<string, number | string | undefined>;

const MOTION_COLUMNS: Column[] = [
  { key: 'dx', label: 'Right (px)', title: 'Distance to the right of where the element is drawn (negative = left)', times: 1, rest: 0 },
  { key: 'dy', label: 'Down (px)', title: 'Distance below where the element is drawn (negative = up)', times: 1, rest: 0 },
  { key: 'scale', label: 'Size (%)', min: '0', max: '2000', times: 100, rest: 100 },
  { key: 'rotate', label: 'Turn (°)', title: 'Clockwise, around its center', times: 1, rest: 0 },
  { key: 'opacity', label: 'Opacity (%)', min: '0', max: '100', times: 100, rest: 100 },
];

const CAMERA_COLUMNS: Column[] = [
  { key: 'zoom', label: 'Zoom (×)', title: '1 = the whole scene, 2 = twice as close', min: '1', max: '8', times: 1, rest: 1 },
  { key: 'x', label: 'Across (%)', title: 'The point in the middle of the picture: 0 = left edge, 50 = middle, 100 = right edge', min: '0', max: '100', times: 100, rest: 50 },
  { key: 'y', label: 'Down (%)', title: 'The point in the middle of the picture: 0 = top, 50 = middle, 100 = bottom', min: '0', max: '100', times: 100, rest: 50 },
];

const EASE_NAMES: [Ease, string][] = [
  ['in-out', 'Smooth'],
  ['linear', 'Even pace'],
  ['in', 'Starts slowly'],
  ['out', 'Lands softly'],
];

const tidyNumber = (n: number) => Math.round(n * 1000) / 1000;

/** The keyframes each list is showing: while the user types in a list, this is the latest version. */
const liveKeys = new Map<HTMLElement, Key[]>();

/**
 * Show a list of keyframes in `host`, one card each. `owner` names what the list belongs to (an
 * element or a slide): the cards are rebuilt only when the owner or its keyframes change, and
 * never under a field the user is typing in. `save` gets the whole list after every change.
 */
function syncKeyframes(host: HTMLElement, keys: Key[], columns: Column[], owner: string, duration: number, save: (keys: Key[]) => void): void {
  const stampOf = (list: Key[]) => JSON.stringify([owner, list, duration]);
  if (host.dataset.key === stampOf(keys)) return;
  if (host.contains(document.activeElement) && host.dataset.owner === owner) return;
  host.dataset.owner = owner;

  const field = (label: string, control: HTMLElement, title?: string) => {
    const wrap = document.createElement('label');
    wrap.className = 'prop';
    if (title) wrap.title = title;
    const text = document.createElement('span');
    text.textContent = label;
    wrap.append(text, control);
    return wrap;
  };
  const numberInput = (value: number | undefined, min?: string, max?: string) => {
    const input = document.createElement('input');
    input.type = 'number';
    input.step = 'any';
    if (min !== undefined) input.min = min;
    if (max !== undefined) input.max = max;
    input.value = value === undefined ? '' : String(tidyNumber(value));
    return input;
  };

  /** Keep `list` as the list, save it, and redraw the cards if their order or number changed. */
  const commit = (list: Key[], redraw: boolean) => {
    const sorted = [...list].sort((a, b) => a.t - b.t);
    const moved = sorted.some((key, i) => key !== list[i]);
    liveKeys.set(host, sorted);
    host.dataset.key = stampOf(sorted);
    save(sorted);
    if (redraw || moved) build();
  };
  const change = (index: number, patch: Record<string, number | string | undefined>) => {
    const list = [...(liveKeys.get(host) ?? [])];
    const next = { ...list[index], ...patch } as Record<string, unknown>;
    for (const name of Object.keys(next)) if (next[name] === undefined) delete next[name];
    list[index] = next as Key;
    commit(list, false);
  };

  const build = () => {
    const list = liveKeys.get(host) ?? [];
    host.replaceChildren(
      ...list.map((key, index) => {
        const card = document.createElement('div');
        card.className = 'kf';

        const at = numberInput(key.t, '0', String(duration));
        at.addEventListener('change', () => {
          const t = Number(at.value);
          if (at.value !== '' && Number.isFinite(t)) change(index, { t: tidyNumber(Math.max(0, Math.min(duration, t))) });
          else at.value = String(liveKeys.get(host)?.[index]?.t ?? key.t);
        });
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn kf-remove';
        remove.textContent = '×';
        remove.title = 'Remove this keyframe';
        remove.setAttribute('aria-label', 'Remove this keyframe');
        remove.addEventListener('click', () => commit((liveKeys.get(host) ?? []).filter((_, i) => i !== index), true));
        const ease = document.createElement('select');
        for (const [value, name] of EASE_NAMES) ease.append(new Option(name, value, false, (key.ease ?? 'in-out') === value));
        ease.addEventListener('change', () => change(index, { ease: ease.value }));

        card.append(field('At second', at));
        for (const column of columns) {
          const stored = key[column.key];
          const input = numberInput(typeof stored === 'number' ? stored * column.times : undefined, column.min, column.max);
          input.placeholder = 'same';
          input.addEventListener('change', () => {
            if (input.value === '') return change(index, { [column.key]: undefined });
            if (!input.checkValidity() || !Number.isFinite(Number(input.value))) {
              const now = liveKeys.get(host)?.[index]?.[column.key];
              input.value = typeof now === 'number' ? String(tidyNumber(now * column.times)) : '';
              return;
            }
            change(index, { [column.key]: tidyNumber(Number(input.value) / column.times) });
          });
          card.append(field(column.label, input, column.title));
        }
        card.append(field('Arrives', ease, 'How it travels to this keyframe from the one before'), remove);
        return card;
      }),
    );
  };

  liveKeys.set(host, keys.map((key) => ({ ...key })));
  host.dataset.key = stampOf(keys);
  build();
}

/** A new keyframe at the end of a list: half a second after the last one, with the same values. */
function nextKeyframe(keys: Key[], columns: Column[], duration: number): Key[] {
  const last = keys.at(-1);
  const fresh: Record<string, number | string | undefined> = last
    ? { ...last, t: tidyNumber(Math.min(duration, last.t + 0.5)) }
    : { t: 0, ...Object.fromEntries(columns.map((c) => [c.key, c.rest / c.times])) };
  delete fresh.ease;
  return [...keys, fresh as Key];
}

// ---------- Animation of the selected element ----------

function syncAnimation(el: CanvasElement | null): void {
  const clip = el ? isClip(el) : false;
  motionSection.hidden = !el || document.body.dataset.mode !== 'video';
  animControls.hidden = !el || clip;
  animHint.hidden = !clip;
  animHint.textContent = clip ? 'A video clip plays for the whole scene; it cannot be animated yet.' : '';
  kfSection.hidden = !el;
  kfList.hidden = kfAdd.hidden = clip;
  if (el) animPinned.checked = Boolean(el.pinned);
  if (!el || clip) return;
  syncKeyframes(kfList, (el.keyframes ?? []) as unknown as Key[], MOTION_COLUMNS, `el:${el.id}`, sceneSeconds(), (keyframes) => void commitSelected({ keyframes: keyframes as unknown as Keyframe[] }));
  // Word by word is only for text.
  animIn.querySelector<HTMLOptionElement>('option[data-for="text"]')!.hidden = el.type !== 'text';
  animIn.value = el.animIn ?? 'none';
  animOut.value = el.animOut ?? 'none';
  if (document.activeElement !== animStart) animStart.value = String(el.animStart ?? 0);
  if (document.activeElement !== animDuration) animDuration.value = String(el.animDuration ?? 0.5);
  if (document.activeElement !== animEnd) animEnd.value = String(el.animEnd ?? 0);
  // Timing only matters once there is something to time.
  const comesIn = animIn.value !== 'none';
  animStart.disabled = animDuration.disabled = !comesIn;
  animOut.disabled = !((el.animEnd ?? 0) > 0);
}

/** Seconds the scene being edited lasts. */
const sceneSeconds = () => {
  const state = getRenderedCanvas()?.state;
  return state?.slides[state.activeSlide - 1]?.duration ?? 600;
};

/** Save one animation field of the selected element, if the input holds a valid number. */
function saveAnimNumber(input: HTMLInputElement, field: 'animStart' | 'animDuration' | 'animEnd'): void {
  const value = Number(input.value);
  if (input.value === '' || !input.checkValidity() || !Number.isFinite(value)) return syncAnimation(getSelected());
  void commitSelected({ [field]: value });
}

// ---------- Music ----------

/** Use an uploaded sound file (Uploads menu) as the video's background music. */
export async function useMusic(src: string, name: string, duration = 0, firstVolume = 0.8): Promise<void> {
  const volume = getRenderedCanvas()?.state.music?.volume ?? firstVolume;
  await postAction({ action: 'set_music', music: { src, volume, name: name.slice(0, 120), duration } });
}

/** Use an uploaded sound file as the video's voice-over: its own track, apart from the music. */
export async function useVoice(src: string, name: string, duration = 0): Promise<void> {
  const now = getRenderedCanvas()?.state.voice;
  await postAction({
    action: 'set_voice',
    voice: { src, volume: now?.volume ?? 1, name: name.slice(0, 120), duration, start: now?.start ?? 0, duck: now?.duck ?? true },
  });
}

/** Take the music or the voice-over off the video (the file stays in Uploads). */
export const removeSound = (track: 'music' | 'voice') =>
  postAction(track === 'music' ? { action: 'set_music', music: null } : { action: 'set_voice', voice: null });

// ---------- Clips: adding and uploading (used by the Uploads menu, uploads.ts) ----------

/** Add a clip to the active slide: its own ratio, as large as fits the canvas, centered. */
export async function addClip(clip: ClipInfo): Promise<void> {
  const state = getRenderedCanvas()?.state;
  if (!state) return;
  const scale = Math.min(state.width / clip.width, state.height / clip.height);
  const width = Math.round(clip.width * scale);
  const height = Math.round(clip.height * scale);
  const slide = state.slides[state.activeSlide - 1]!;
  const firstClip = !slide.elements.some(isClip);
  const added = await postAction({
    action: 'add_element',
    element: {
      type: 'video',
      src: clip.poster,
      video: clip.video,
      x: Math.round((state.width - width) / 2),
      y: Math.round((state.height - height) / 2),
      width,
      height,
    },
  });
  // The first clip on a slide sets the scene to its length, so the whole clip plays by default.
  if (added && firstClip) {
    const duration = Math.min(600, Math.max(0.5, Math.round(clip.duration * 10) / 10));
    await postAction({ action: 'set_scene', slide: state.activeSlide, duration });
  }
}

/** Upload with XMLHttpRequest: fetch cannot report how much of a large file has been sent. */
export function uploadClip(file: File, query = '', onProgress?: (percent: number) => void): Promise<ClipInfo> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    // The file name goes along so the user (and the agent) can tell clips apart by it.
    request.open('POST', `/api/videos${query}${query.includes('?') ? '&' : '?'}name=${encodeURIComponent(file.name)}`);
    request.setRequestHeader('content-type', file.type || 'application/octet-stream');
    request.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return;
      onProgress?.(Math.round((event.loaded / event.total) * 100));
    });
    request.addEventListener('load', () => {
      let body: (Partial<ClipInfo> & { error?: string }) | null = null;
      try {
        body = JSON.parse(request.responseText);
      } catch {
        /* not JSON */
      }
      if (request.status === 401) return location.assign('/login');
      if (request.status >= 200 && request.status < 300 && body?.video) resolve(body as ClipInfo);
      else reject(new Error(body?.error ?? `Failed to upload ${file.name}.`));
    });
    request.addEventListener('error', () => reject(new Error('Could not reach the server.')));
    request.send(file);
  });
}

// ---------- Preview ----------

/** An animated element in the preview: its wrapper is moved every frame. */
interface Part {
  el: CanvasElement;
  wrapper: SVGGElement;
  words: number;
}

interface Scene {
  node: HTMLElement;
  videos: { video: HTMLVideoElement; start: number }[];
  parts: Part[];
  /** The part of the scene the camera moves, and the camera's keyframes; null without a camera. */
  camera: { node: HTMLElement; track: Resolved<'zoom' | 'x' | 'y'>[] } | null;
}

let measureContext: CanvasRenderingContext2D | null | undefined;
/** Text widths for the subtitles, measured the way the browser will draw them. */
const measureText: Measure = (text, size, bold) => {
  measureContext ??= document.createElement('canvas').getContext('2d');
  if (!measureContext) return text.length * size * 0.56;
  measureContext.font = `${bold ? 700 : 400} ${size}px ${FONT_STACKS.sans}`;
  return measureContext.measureText(text).width;
};

/**
 * A slide as stacked layers: SVG for runs of ordinary elements, <video> for each clip. With a
 * camera, what it moves sits in one box that is zoomed and shifted as a whole; pinned elements
 * and the subtitles lie over it. `sceneStart` = the second of the video the scene starts at.
 */
function buildScene(state: CanvasState, slide: Slide, sceneStart: number, wordsOf: (video: string) => Word[] | undefined): Scene {
  const node = document.createElement('div');
  node.className = 'vp-scene';
  const videos: { video: HTMLVideoElement; start: number }[] = [];
  const parts: Part[] = [];
  const moving = hasCamera(slide.camera);
  let camera: Scene['camera'] = null;
  if (moving) {
    const box = document.createElement('div');
    box.className = 'vp-camera';
    node.append(box);
    camera = { node: box, track: cameraTrack(slide.camera ?? []) };
  }

  const stack = (host: HTMLElement, elements: CanvasElement[]) => {
    let layer: SVGSVGElement | null = null;
    for (const el of elements) {
      if (isClip(el)) {
        layer = null;
        const video = document.createElement('video');
        video.src = el.video;
        video.poster = el.src;
        video.muted = Boolean(el.muted);
        video.playsInline = true;
        video.preload = 'auto';
        Object.assign(video.style, {
          left: `${(el.x / state.width) * 100}%`,
          top: `${(el.y / state.height) * 100}%`,
          width: `${(el.width / state.width) * 100}%`,
          height: `${(el.height / state.height) * 100}%`,
          opacity: String(el.opacity ?? 1),
        });
        host.append(video);
        videos.push({ video, start: el.trimStart ?? 0 });
        continue;
      }
      if (!layer) {
        layer = svgEl('svg', { viewBox: `0 0 ${state.width} ${state.height}`, 'aria-hidden': 'true' });
        host.append(layer);
      }
      if (isAnimated(el)) {
        const wrapper = renderAnimated(el, slide.elements);
        layer.append(wrapper);
        parts.push({ el, wrapper, words: el.type === 'text' ? wordCount(el.text ?? '') : 0 });
      } else {
        layer.append(renderElement(el, slide.elements));
      }
    }
  };
  if (camera) {
    stack(camera.node, slide.elements.filter((el) => !el.pinned));
    stack(node, slide.elements.filter((el) => el.pinned));
  } else stack(node, slide.elements);

  // Subtitles: over everything, clips included.
  const captions = captionElements(state, slide, sceneStart, wordsOf, measureText);
  if (captions.length > 0) {
    const top = svgEl('svg', { viewBox: `0 0 ${state.width} ${state.height}`, 'aria-hidden': 'true' });
    for (const el of captions) {
      const wrapper = renderAnimated(el, captions);
      top.append(wrapper);
      parts.push({ el, wrapper, words: 0 });
    }
    node.append(top);
  }
  return { node, videos, parts, camera };
}

interface Playing extends Scene {
  index: number;
}

/** Put a scene's animated elements where they are `seconds` into the video. */
function animate(scene: Playing, seconds: number): void {
  if (!preview) return;
  const t = seconds - preview.starts[scene.index]!;
  const travel = travelFor(preview.state);
  for (const part of scene.parts) applyAnimation(part.wrapper, part.el, animationAt(part.el, t, travel, part.words));
  if (scene.camera) {
    // Shares of the picture, so the same numbers work at any preview size.
    const m = cameraMatrix(cameraAt(scene.camera.track, t), 100, 100);
    scene.camera.node.style.transform = `translate(${m.dx.toFixed(4)}%, ${m.dy.toFixed(4)}%) scale(${m.scale.toFixed(5)})`;
  }
}

let preview: {
  state: CanvasState;
  /** Second at which each scene starts. */
  starts: number[];
  total: number;
  /** Position in the video, in seconds, when the clock was last started or stopped. */
  position: number;
  /** performance.now() when playback last started; null while paused. */
  startedAt: number | null;
  current: Playing | null;
  /** The previous scene while a transition plays over it (it keeps moving underneath). */
  leaving: Playing | null;
  /** The background music, if the design has any. */
  music: HTMLAudioElement | null;
  /** The voice-over, if the design has one: it starts at its own second. */
  voice: HTMLAudioElement | null;
  /** Transcripts of the clips and of the voice-over, for the subtitles. */
  words: Map<string, Word[]>;
  frame: number;
} | null = null;

/**
 * True while the preview plays on the canvas itself instead of in its dialog: that is how it
 * plays when the timeline is open. The timeline's playhead follows it, and pausing ends it, so
 * the editor is back at the moment the video was stopped.
 */
let inline = false;
const editorStage = $('#stage');
const editorCanvas = document.querySelector<SVGSVGElement>('#canvas')!;
const timelinePanel = $('#timeline');

/**
 * True while the canvas shows the moment at the playhead, paused: the playhead was moved by hand
 * (`scrubTo`). The picture is only looked at; a press on the canvas ends it and edits as usual.
 */
let scrubbing = false;
/** The newest moment asked for while the player was still being set up. */
let scrubWanted = 0;
let scrubOpening = false;

export const isPlaying = () => preview !== null && inline && !scrubbing;

/** Tell the timeline where the video is (or that it stopped there). */
function reportPlayback(playing: boolean): void {
  if (!preview || !inline || scrubbing) return;
  const seconds = Math.min(position(), preview.total - 0.001);
  const scene = sceneAt(seconds);
  document.dispatchEvent(new CustomEvent('mini-canvas:playback', { detail: { playing, scene: scene + 1, second: Math.max(0, seconds - preview.starts[scene]!) } }));
}

/** Seconds over which the music fades out at the end (as in the exported file). */
const MUSIC_FADE_SECONDS = 1;

/** The seconds of the video during which the voice-over plays: [from, until). */
function voiceWindow(): { from: number; until: number } | null {
  const voice = preview?.state.voice;
  if (!preview?.voice || !voice) return null;
  const length = Number.isFinite(preview.voice.duration) && preview.voice.duration > 0 ? preview.voice.duration : voice.duration || preview.total;
  return { from: voice.start, until: Math.min(preview.total, voice.start + length) };
}

/**
 * Keep the loudness in step with the position: the music fades out at the end and is turned
 * down while a voice-over that ducks it plays (as in the exported file).
 */
function setMusicVolume(seconds: number): void {
  if (!preview) return;
  const window = voiceWindow();
  if (preview.voice) preview.voice.volume = preview.state.voice?.volume ?? 1;
  if (!preview.music) return;
  const fade = Math.min(MUSIC_FADE_SECONDS, preview.total / 2);
  const left = preview.total - seconds;
  const duck = window && preview.state.voice?.duck ? duckAt(seconds, window.from, window.until) : 1;
  preview.music.volume = Math.max(0, Math.min(1, (preview.state.music?.volume ?? 1) * Math.min(1, left / fade) * duck));
}

/** Move the music and the voice-over to the position; outside their time they stay silent. */
function seekMusic(seconds: number): void {
  const music = preview?.music;
  if (music) {
    const length = Number.isFinite(music.duration) ? music.duration : Infinity;
    if (seconds < length) music.currentTime = seconds;
    else music.pause();
  }
  const window = voiceWindow();
  if (preview?.voice && window) {
    if (seconds >= window.from && seconds < window.until) preview.voice.currentTime = seconds - window.from;
    else {
      preview.voice.pause();
      preview.voice.currentTime = 0;
    }
  }
}

/** While playing: start the voice-over when the position reaches it, stop it at its end. */
function runVoice(seconds: number): void {
  const window = voiceWindow();
  if (!preview?.voice || !window) return;
  const inside = seconds >= window.from && seconds < window.until;
  if (inside && preview.voice.paused) {
    preview.voice.currentTime = seconds - window.from;
    void preview.voice.play().catch(() => undefined);
  } else if (!inside && !preview.voice.paused) preview.voice.pause();
}

const PLAY_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M7 5l12 7-12 7z" fill="currentColor"></path></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"></path></svg>';

const position = () =>
  preview ? Math.min(preview.total, preview.position + (preview.startedAt === null ? 0 : (performance.now() - preview.startedAt) / 1000)) : 0;

function sceneAt(seconds: number): number {
  if (!preview) return 0;
  let index = 0;
  for (let i = 0; i < preview.starts.length; i++) if (seconds >= preview.starts[i]!) index = i;
  return index;
}

/** Show scene `index` at `seconds` into the video; `withTransition` plays its transition over the old scene. */
function enterScene(index: number, seconds: number, withTransition: boolean): void {
  if (!preview) return;
  const slide = preview.state.slides[index]!;
  const old = preview.current;
  const words = preview.words;
  const scene = buildScene(preview.state, slide, preview.starts[index]!, (video) => words.get(video));
  const { node, videos } = scene;
  stage.append(node);
  node.querySelectorAll('svg').forEach((svg) => fitTexts(svg));
  const into = Math.max(0, seconds - preview.starts[index]!);
  for (const { video, start } of videos) {
    video.currentTime = start + into;
    if (preview.startedAt !== null) void video.play().catch(() => undefined);
  }
  preview.current = { ...scene, index };
  animate(preview.current, seconds);

  const transition = withTransition && index > 0 ? slide.transition : 'none';
  preview.leaving?.node.remove();
  preview.leaving = null;
  if (old && transition !== 'none') {
    node.classList.add(transition === 'slide' ? 'vp-in-slide' : 'vp-in-fade');
    if (transition === 'slide') old.node.classList.add('vp-out-slide');
    // The old scene keeps playing under the transition, as in the exported file.
    preview.leaving = old;
    setTimeout(() => {
      old.node.remove();
      if (preview?.leaving === old) preview.leaving = null;
    }, TRANSITION_MS);
  } else {
    old?.node.remove();
  }
}

function showTime(seconds: number): void {
  if (!preview) return;
  timeLabel.textContent = `${clock(Math.floor(seconds))} / ${clock(preview.total)}`;
  if (document.activeElement !== seekInput) seekInput.value = String(Math.round((seconds / preview.total) * 1000));
}

function tick(): void {
  if (!preview) return;
  const seconds = position();
  if (seconds >= preview.total) {
    if (inline) return closePreview();
    pausePreview();
    showTime(preview.total);
    return;
  }
  const index = sceneAt(seconds);
  if (index !== preview.current?.index) enterScene(index, seconds, index === (preview.current?.index ?? -1) + 1);
  else if (preview.current) animate(preview.current, seconds);
  if (preview.leaving) animate(preview.leaving, seconds);
  setMusicVolume(seconds);
  runVoice(seconds);
  showTime(seconds);
  reportPlayback(true);
  preview.frame = requestAnimationFrame(tick);
}

function playPreview(): void {
  if (!preview || preview.startedAt !== null) return;
  if (preview.position >= preview.total) seekPreview(0); // at the end: start over
  preview.startedAt = performance.now();
  for (const { video } of preview.current?.videos ?? []) void video.play().catch(() => undefined);
  if (preview.music) {
    seekMusic(preview.position);
    setMusicVolume(preview.position);
    const length = Number.isFinite(preview.music.duration) ? preview.music.duration : Infinity;
    if (preview.position < length) void preview.music.play().catch(() => undefined);
  } else seekMusic(preview.position);
  runVoice(preview.position);
  playButton.innerHTML = PAUSE_ICON;
  playButton.setAttribute('aria-label', 'Pause');
  preview.frame = requestAnimationFrame(tick);
}

function pausePreview(): void {
  if (!preview) return;
  preview.position = position();
  preview.startedAt = null;
  cancelAnimationFrame(preview.frame);
  stage.querySelectorAll('video').forEach((video) => video.pause());
  preview.music?.pause();
  preview.voice?.pause();
  playButton.innerHTML = PLAY_ICON;
  playButton.setAttribute('aria-label', 'Play');
}

/** Jump to a position; the scene there is shown without its transition. */
function seekPreview(seconds: number): void {
  if (!preview) return;
  const playing = preview.startedAt !== null;
  preview.position = Math.max(0, Math.min(seconds, preview.total));
  if (playing) preview.startedAt = performance.now();
  stage.replaceChildren();
  preview.current = preview.leaving = null;
  seekMusic(preview.position);
  setMusicVolume(preview.position);
  if (playing && preview.music?.paused && preview.position < (preview.music.duration || Infinity)) void preview.music.play().catch(() => undefined);
  enterScene(sceneAt(Math.min(preview.position, preview.total - 0.001)), preview.position, false);
  showTime(preview.position);
}

/** Open the preview; it starts at `at` seconds into the video (default: the scene being edited). */
export async function openPreview(at?: number, paused = false): Promise<void> {
  const state = getRenderedCanvas()?.state;
  if (preview && scrubbing && !paused) {
    // The canvas already shows the moment at the playhead: play on from there.
    scrubbing = false;
    stage.classList.remove('vp-scrub');
    if (at !== undefined) seekPreview(at);
    playPreview();
    return;
  }
  if (!state || preview) return;
  // Subtitles need the transcripts of every clip in the design.
  const words = new Map<string, Word[]>();
  if (state.captions) {
    const videos = [...new Set([...state.slides.flatMap((s) => s.elements.filter(isClip).map((c) => c.video)), ...(state.voice ? [state.voice.src] : [])])];
    await Promise.all(
      videos.map(async (video) => {
        const found = await fetchSpeech(video, true);
        if (found?.transcript) words.set(video, found.transcript.words);
      }),
    );
    if (preview) return; // opened twice while loading
  }
  const starts: number[] = [];
  let total = 0;
  for (const slide of state.slides) {
    starts.push(total);
    total += slide.duration;
  }
  const music = state.music ? new Audio(state.music.src) : null;
  if (music) music.preload = 'auto';
  const voice = state.voice ? new Audio(state.voice.src) : null;
  if (voice) voice.preload = 'auto';
  preview = { state, starts, total, position: 0, startedAt: null, current: null, leaving: null, music, voice, words, frame: 0 };
  inline = !timelinePanel.hidden;
  if (inline) {
    // On the canvas: the player lies exactly over it until the video is stopped.
    selectElement(null);
    const box = editorCanvas.getBoundingClientRect();
    const area = editorStage.getBoundingClientRect();
    stage.classList.add('vp-inline');
    stage.style.aspectRatio = '';
    stage.style.left = `${box.left - area.left + editorStage.scrollLeft}px`;
    stage.style.top = `${box.top - area.top + editorStage.scrollTop}px`;
    stage.style.width = `${box.width}px`;
    stage.style.height = `${box.height}px`;
    stage.title = 'Click to stop here';
    editorStage.append(stage);
  } else {
    stage.style.aspectRatio = `${state.width} / ${state.height}`;
    // As large as the window allows, in the canvas's proportions.
    stage.style.width = `min(92vw, calc((100dvh - 120px) * ${state.width / state.height}))`;
    dialog.showModal();
  }
  // Start from the scene being edited.
  seekPreview(at ?? starts[state.activeSlide - 1] ?? 0);
  scrubbing = paused && inline;
  stage.classList.toggle('vp-scrub', scrubbing);
  if (!paused) playPreview();
}

/**
 * The playhead was moved by hand to `seconds` of the video: show that moment on the canvas,
 * paused, as the video looks there. It stays until the canvas is pressed or the design changes.
 */
export async function scrubTo(seconds: number): Promise<void> {
  if (timelinePanel.hidden || (preview && !scrubbing)) return; // playing: the playhead follows the video
  scrubWanted = seconds;
  if (!preview) {
    if (scrubOpening) return; // the newest moment is shown when the player is ready
    scrubOpening = true;
    await openPreview(seconds, true);
    scrubOpening = false;
  }
  if (!preview || !scrubbing) return;
  const at = Math.max(0, Math.min(scrubWanted, preview.total - 0.001));
  if (preview.current && sceneAt(at) === preview.current.index) {
    // Same scene: only the moment changes.
    preview.position = at;
    const into = at - preview.starts[preview.current.index]!;
    for (const { video, start } of preview.current.videos) video.currentTime = start + into;
    animate(preview.current, at);
  } else seekPreview(at);
}

export function closePreview(): void {
  if (!preview) return;
  pausePreview();
  if (inline) {
    reportPlayback(false);
    inline = false;
    scrubbing = false;
    stage.classList.remove('vp-inline', 'vp-scrub');
    stage.removeAttribute('style');
    stage.removeAttribute('title');
    dialog.prepend(stage);
  }
  preview.music?.removeAttribute('src'); // stop loading the music
  preview.voice?.removeAttribute('src');
  preview = null;
  stage.replaceChildren(); // also stops and frees the <video> elements
  if (dialog.open) dialog.close();
}

// ---------- Download MP4 ----------

let exporting = false;

function setExporting(busy: boolean, label = 'Download MP4'): void {
  exporting = busy;
  exportButton.disabled = menuButton.disabled = busy;
  exportLabel.textContent = label;
}

async function exportVideo(): Promise<void> {
  if (exporting) return;
  setExporting(true, 'Starting…');
  statusLabel.textContent = '';
  try {
    const started = await fetch('/api/export-video', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const job = (await started.json().catch(() => ({}))) as { id?: string; error?: string };
    if (!started.ok || !job.id) throw new Error(job.error ?? 'Could not start the video export.');

    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 700));
      const res = await fetch(`/api/export-video?id=${job.id}`, { cache: 'no-store' });
      const status = (await res.json().catch(() => ({}))) as { status?: string; progress?: number; error?: string };
      if (!res.ok || status.status === 'error') throw new Error(status.error ?? 'The video could not be rendered.');
      if (status.status === 'done') break;
      setExporting(true, `Rendering… ${Math.round((status.progress ?? 0) * 100)}%`);
    }
    // A plain link download: the browser streams the file to disk and names it from the response.
    const link = document.createElement('a');
    link.href = `/api/export-video/file?id=${job.id}`;
    link.download = '';
    document.body.append(link);
    link.click();
    link.remove();
    statusLabel.textContent = 'Video ready: the download has started.';
  } catch (err) {
    statusLabel.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    setExporting(false);
  }
}

export function initVideo(): void {
  playButton.innerHTML = PLAY_ICON;
  onCanvasChange(syncPanel);

  durationInput.addEventListener('change', saveDuration);
  transitionSelect.addEventListener('change', () => {
    const state = getRenderedCanvas()?.state;
    if (state) void postAction({ action: 'set_scene', slide: state.activeSlide, transition: transitionSelect.value });
  });

  onEditorSync((el) => {
    syncAnimation(el);
    syncInspector();
  });
  $('#scene-open').addEventListener('click', () => inspect('scene'));
  voiceOpen.addEventListener('click', () => inspect('voice'));
  musicOpen.addEventListener('click', () => inspect('music'));
  document.addEventListener('mini-canvas:inspect', (event) => inspect((event as CustomEvent<Inspect>).detail));
  // The keyframe being edited is the one the frame on the canvas shows.
  camList.addEventListener('focusin', (event) => {
    const card = (event.target as HTMLElement).closest('.kf');
    const index = card ? [...camList.children].indexOf(card) : -1;
    if (index < 0 || index === camIndex) return;
    camIndex = index;
    syncInspector();
  });
  camList.addEventListener('click', (event) => {
    const card = (event.target as HTMLElement).closest('.kf');
    const index = card ? [...camList.children].indexOf(card) : -1;
    if (index < 0 || index === camIndex) return;
    camIndex = index;
    syncInspector();
  });
  animIn.addEventListener('change', () => void commitSelected({ animIn: animIn.value as CanvasElement['animIn'] }));
  animOut.addEventListener('change', () => void commitSelected({ animOut: animOut.value as CanvasElement['animOut'] }));
  animStart.addEventListener('change', () => saveAnimNumber(animStart, 'animStart'));
  animDuration.addEventListener('change', () => saveAnimNumber(animDuration, 'animDuration'));
  animEnd.addEventListener('change', () => saveAnimNumber(animEnd, 'animEnd'));

  musicVolume.addEventListener('change', () => {
    const music = getRenderedCanvas()?.state.music;
    if (music) void postAction({ action: 'set_music', music: { ...music, volume: Number(musicVolume.value) / 100 } });
  });
  musicRemove.addEventListener('click', () => void removeSound('music'));

  const saveVoice = (change: Record<string, unknown>) => {
    const voice = getRenderedCanvas()?.state.voice;
    if (voice) void postAction({ action: 'set_voice', voice: { ...voice, ...change } });
  };
  voiceVolume.addEventListener('change', () => saveVoice({ volume: Number(voiceVolume.value) / 100 }));
  voiceStart.addEventListener('change', () => {
    const start = Number(voiceStart.value);
    if (Number.isFinite(start) && start >= 0) saveVoice({ start: Math.round(start * 10) / 10 });
  });
  voiceDuck.addEventListener('change', () => saveVoice({ duck: voiceDuck.checked }));
  voiceRemove.addEventListener('click', () => void removeSound('voice'));

  capOn.addEventListener('change', () => saveCaptions(capOn.checked));
  for (const input of [capSize, capWords, capPosition, capPlate, capHighlight, capHighlightColor]) input.addEventListener('change', () => saveCaptions());

  camAdd.addEventListener('click', () => {
    const state = getRenderedCanvas()?.state;
    const slide = state?.slides[state.activeSlide - 1];
    if (!state || !slide) return;
    camList.dataset.key = '';
    camIndex = (slide.camera ?? []).length;
    void postAction({ action: 'set_scene', slide: state.activeSlide, camera: nextKeyframe((slide.camera ?? []) as unknown as Key[], CAMERA_COLUMNS, slide.duration) as unknown as CameraKey[] });
  });
  kfAdd.addEventListener('click', () => {
    const el = getSelected();
    if (!el) return;
    kfList.dataset.key = '';
    void commitSelected({ keyframes: nextKeyframe((el.keyframes ?? []) as unknown as Key[], MOTION_COLUMNS, sceneSeconds()) as unknown as Keyframe[] });
  });
  animPinned.addEventListener('change', () => void commitSelected({ pinned: animPinned.checked }));

  // The timeline points at a keyframe (or at a list, with index -1): show its card and put the cursor in it.
  document.addEventListener('mini-canvas:focus-keyframe', (event) => {
    const { list, index } = (event as CustomEvent<{ list: 'camera' | 'motion'; index: number }>).detail;
    const host = list === 'camera' ? camList : kfList;
    if (list === 'camera') {
      if (index >= 0) camIndex = index;
      inspect('camera');
    } else document.dispatchEvent(new CustomEvent('mini-canvas:open-panel'));
    // The card may still be on its way (a new keyframe, an element just selected).
    let tries = 0;
    const show = () => {
      const card = index < 0 ? null : (host.children[index] as HTMLElement | undefined);
      if (index >= 0 && !card && tries++ < 12) return void window.setTimeout(show, 120);
      const target = card ?? host.parentElement ?? host;
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (!card) return;
      card.classList.add('kf-flash');
      window.setTimeout(() => card.classList.remove('kf-flash'), 1600);
      card.querySelectorAll<HTMLInputElement>('input')[1]?.focus({ preventScroll: true });
    };
    window.setTimeout(show, 60);
  });
  transcriptText.addEventListener('input', countTranscript);
  transcriptSave.addEventListener('click', () => void saveTranscript());

  previewButton.addEventListener('click', () => void openPreview());
  playButton.addEventListener('click', () => (preview?.startedAt === null ? playPreview() : pausePreview()));
  seekInput.addEventListener('input', () => preview && seekPreview((Number(seekInput.value) / 1000) * preview.total));
  closeButton.addEventListener('click', closePreview);
  // Playing on the canvas: a click on the picture, or Esc, stops there.
  stage.addEventListener('click', () => {
    if (inline) closePreview();
  });
  document.addEventListener('keydown', (event) => {
    if (inline && event.key === 'Escape') closePreview();
  });
  // Looking at the moment at the playhead: pressing the canvas goes back to editing (the press
  // itself still selects what is under it), and so does any change to the design.
  editorStage.addEventListener('pointerdown', () => scrubbing && closePreview(), true);
  onCanvasChange((state) => {
    if (scrubbing && preview && state !== preview.state) closePreview();
  });
  dialog.addEventListener('close', closePreview); // Esc
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== ' ' || event.target === closeButton) return;
    event.preventDefault();
    if (preview?.startedAt === null) playPreview();
    else pausePreview();
  });

  exportButton.addEventListener('click', () => void exportVideo());
  menuButton.addEventListener('click', () => {
    shareMenu.hidePopover();
    // The progress and any error are shown in the Scene tab.
    document.dispatchEvent(new CustomEvent('mini-canvas:show-tab', { detail: 'video' }));
    void exportVideo();
  });
}
