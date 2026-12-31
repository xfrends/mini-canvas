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
import { saveExport } from './native-app.ts';
import { animationAt, cameraAt, cameraMatrix, cameraTrack, hasCamera, isAnimated, travelFor, wordCount, type CameraKey, type Ease, type Keyframe, type Resolved } from './animation.ts';
import { shownSlide } from './morph.ts';
import { duckAt, fadeAt, musicFileTime, musicSpan } from './audio-mix.ts';
import { captionElements, type Measure, type Word } from './captions.ts';
import { getRenderedCanvas, isVideoDesign, onCanvasChange, postAction, type CanvasElement, type CanvasState, type Slide } from './canvas-view.ts';
import { showCameraGizmo } from './camera-gizmo.ts';
import { showSubtitleGizmo } from './subtitle-gizmo.ts';
import { commitSelected, getSelected, getSelectedId, onEditorSync, selectElement } from './editor.ts';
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
const animColor = $<HTMLSelectElement>('#anim-color');
const animMatch = $<HTMLInputElement>('#anim-match');
const animEnd = $<HTMLInputElement>('#anim-end');
const capOn = $<HTMLInputElement>('#cap-on');
const capControls = $('#cap-controls');
const capSize = $<HTMLInputElement>('#cap-size');
const capWords = $<HTMLInputElement>('#cap-words');
const capPosition = $<HTMLInputElement>('#cap-position');
const capPlate = $<HTMLInputElement>('#cap-plate');
const capHighlight = $<HTMLSelectElement>('#cap-highlight');
const capHighlightColor = $<HTMLInputElement>('#cap-highlight-color');
const capX = $<HTMLInputElement>('#cap-x');
const capFont = $<HTMLSelectElement>('#cap-font');
const capColor = $<HTMLInputElement>('#cap-color');
const capBold = $<HTMLInputElement>('#cap-bold');
const capUpper = $<HTMLInputElement>('#cap-upper');
const capPlateColor = $<HTMLInputElement>('#cap-plate-color');
const capPlateOpacity = $<HTMLInputElement>('#cap-plate-opacity');
const voiceDuckLevel = $<HTMLInputElement>('#voice-duck-level');
const voiceFadeIn = $<HTMLInputElement>('#voice-fade-in');
const voiceFadeOut = $<HTMLInputElement>('#voice-fade-out');
const musicFadeIn = $<HTMLInputElement>('#music-fade-in');
const musicFadeOut = $<HTMLInputElement>('#music-fade-out');
const musicLoop = $<HTMLInputElement>('#music-loop');
const musicStart = $<HTMLInputElement>('#music-start');
const musicFile = $<HTMLSelectElement>('#music-file');
const musicSplit = $<HTMLButtonElement>('#music-split');
/** Seconds from a number field, within 0..10; null if it does not hold one. */
const fadeSeconds = (input: HTMLInputElement): number | null => {
  const value = Number(input.value);
  return input.value !== '' && Number.isFinite(value) ? Math.round(Math.min(10, Math.max(0, value)) * 10) / 10 : null;
};
const camList = $('#cam-list');
const camAdd = $<HTMLButtonElement>('#cam-add');
const kfSection = $('#kf-section');
const kfList = $('#kf-list');
const kfAdd = $<HTMLButtonElement>('#kf-add');
const animPinned = $<HTMLInputElement>('#anim-pinned');
const voiceSpeech = $('#voice-speech');
const propsEmpty = $('#props-empty');
const propType = $('#prop-type');
const motionSection = $('#motion-section');
const railVideo = $('#rail-video');
const sideTitle = $('#side-title');
const transcriptDialog = $<HTMLDialogElement>('#transcript-dialog');
const transcriptText = $<HTMLTextAreaElement>('#transcript-text');
const transcriptCount = $('#transcript-count');
const transcriptSave = $<HTMLButtonElement>('#transcript-save');
const musicRow = $('#music-row');
const musicName = $('#music-name');
const musicVolume = $<HTMLInputElement>('#music-volume');
const musicRemove = $<HTMLButtonElement>('#music-remove');
const voiceRow = $('#voice-row');
const voiceName = $('#voice-name');
const voiceVolume = $<HTMLInputElement>('#voice-volume');
const voiceStart = $<HTMLInputElement>('#voice-start');
const voiceDuck = $<HTMLInputElement>('#voice-duck');
const voiceRemove = $<HTMLButtonElement>('#voice-remove');
const voiceFile = $<HTMLSelectElement>('#voice-file');
const voiceSplit = $<HTMLButtonElement>('#voice-split');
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
  const videos = [...new Set([...clips.map((c) => c.video), ...(state?.voice ?? []).map((v) => v.src)])];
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
  start.title = 'Second of the clip at which it starts to play';
  startText.textContent = `Clip ${index + 1} from (s)`;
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
          x: Number(capX.value) / 100,
          font: capFont.value,
          color: capColor.value,
          bold: capBold.checked,
          uppercase: capUpper.checked,
          plateColor: capPlateColor.value,
          plateOpacity: Number(capPlateOpacity.value) / 100,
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
/** The two sound tracks made of clips: background music and voice-over. */
export type Track = 'music' | 'voice';
/** The clip of each track whose settings Properties shows (when it shows that track). */
const soundClip: Record<Track, string> = { music: '', voice: '' };
/** The sound clip whose settings are open, if any (the timeline marks it; S splits it). */
export const selectedSoundClip = (): { track: Track; id: string } | null =>
  inspecting === 'music' || inspecting === 'voice' ? { track: inspecting, id: soundClip[inspecting] } : null;
/** Open the settings of one music or voice-over clip in Properties (the timeline's sound rows). */
export function inspectSound(track: Track, id: string): void {
  soundClip[track] = id;
  inspect(track);
  // Another clip of the same track: the timeline marks it, though Properties shows the same kind.
  document.dispatchEvent(new CustomEvent('mini-canvas:inspect-changed'));
}
/** The clip of `track` Properties shows, if it is still there. */
function currentClip<T extends Track>(state: CanvasState, track: T): CanvasState[T][number] | null {
  return (state[track] as CanvasState[T][number][]).find((clip) => clip.id === soundClip[track]) ?? null;
}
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

/** Fill the settings of the music and voice-over clips that are open (another clip = other values). */
function syncSounds(state: CanvasState): void {
  const clip = currentClip(state, 'music');
  musicRow.hidden = !clip;
  if (clip) {
    const index = state.music.indexOf(clip);
    musicName.textContent = `${state.music.length > 1 ? `${index + 1}. ` : ''}${clip.name || 'Music'}`;
    if (document.activeElement !== musicVolume) musicVolume.value = String(Math.round(clip.volume * 100));
    if (document.activeElement !== musicFadeIn) musicFadeIn.value = String(clip.fadeIn ?? 0);
    if (document.activeElement !== musicFadeOut) musicFadeOut.value = String(clip.fadeOut ?? 1);
    if (document.activeElement !== musicStart) musicStart.value = String(clip.start);
    musicLoop.checked = clip.loop ?? false;
    void fillSoundFiles(musicFile, clip.src);
  }
  const voice = currentClip(state, 'voice');
  voiceRow.hidden = !voice;
  if (voice) {
    const index = state.voice.indexOf(voice);
    voiceName.textContent = `${state.voice.length > 1 ? `${index + 1}. ` : ''}${voice.name || 'Voice-over'}`;
    if (document.activeElement !== voiceVolume) voiceVolume.value = String(Math.round(voice.volume * 100));
    if (document.activeElement !== voiceStart) voiceStart.value = String(voice.start);
    voiceDuck.checked = voice.duck;
    if (document.activeElement !== voiceDuckLevel) voiceDuckLevel.value = String(Math.round((voice.duckLevel ?? 0.3) * 100));
    voiceDuckLevel.disabled = !voice.duck;
    if (document.activeElement !== voiceFadeIn) voiceFadeIn.value = String(voice.fadeIn ?? 0);
    if (document.activeElement !== voiceFadeOut) voiceFadeOut.value = String(voice.fadeOut ?? 0);
    void fillSoundFiles(voiceFile, voice.src);
    const spoken = JSON.stringify([voice.src, speech.get(voice.src), Boolean(state.captions)]);
    if (spoken !== voiceSpeech.dataset.key) {
      voiceSpeech.dataset.key = spoken;
      voiceSpeech.replaceChildren(...speechRow({ id: '', video: voice.src }).childNodes);
    }
  }
}

function syncInspector(): void {
  const state = getRenderedCanvas()?.state;
  if (!state) return;
  const selected = getSelected();
  if (selected) inspecting = null;
  let kind: Inspect | null = selected ? null : (inspecting ?? (document.body.dataset.mode === 'video' ? 'scene' : null));
  // A sound that was removed has no settings left.
  if ((kind === 'voice' && !currentClip(state, 'voice')) || (kind === 'music' && !currentClip(state, 'music'))) kind = inspecting = document.body.dataset.mode === 'video' ? 'scene' : null;
  for (const block of document.querySelectorAll<HTMLElement>('.insp')) block.hidden = block.dataset.insp !== kind;
  if (kind) {
    propsEmpty.hidden = true;
    propType.textContent = kind === 'scene' ? `Scene ${state.activeSlide}` : INSPECT_NAMES[kind];
  }
  syncSounds(state);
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
  const shown = [...clips.map((c) => c.video), ...state.voice.map((v) => v.src)].join('|');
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
    const cap = state.captions;
    if (document.activeElement !== capX) capX.value = String(Math.round((cap.x ?? 0.5) * 100));
    capFont.value = cap.font ?? 'sans';
    capColor.value = cap.color;
    capBold.checked = cap.bold ?? (cap.highlight ?? 'none') !== 'none';
    capUpper.checked = cap.uppercase ?? false;
    capPlateColor.value = cap.plateColor ?? '#000000';
    if (document.activeElement !== capPlateOpacity) capPlateOpacity.value = String(Math.round((cap.plateOpacity ?? 0.55) * 100));
    capPlateColor.disabled = capPlateOpacity.disabled = !cap.plate;
  }

  syncKeyframes(camList, (slide.camera ?? []) as unknown as Key[], CAMERA_COLUMNS, `cam:${slide.id}`, slide.duration, (camera) =>
    void postAction({ action: 'set_scene', slide: number, camera }),
  );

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
  // Word by word and letter by letter are only for text.
  for (const option of animControls.querySelectorAll<HTMLOptionElement>('option[data-for="text"]')) option.hidden = el.type !== 'text';
  animIn.value = el.animIn ?? 'none';
  animOut.value = el.animOut ?? 'none';
  if (document.activeElement !== animStart) animStart.value = String(el.animStart ?? 0);
  if (document.activeElement !== animDuration) animDuration.value = String(el.animDuration ?? 0.5);
  if (document.activeElement !== animEnd) animEnd.value = String(el.animEnd ?? 0);
  syncAnimColor(el);
  if (document.activeElement !== animMatch) animMatch.value = el.match ?? '';
  // Timing only matters once there is something to time.
  const comesIn = animIn.value !== 'none';
  animStart.disabled = animDuration.disabled = !comesIn;
  animOut.disabled = !((el.animEnd ?? 0) > 0);
}

/** The color letters start in, or pixels have: the element's own or one of the design's. */
function syncAnimColor(el: CanvasElement): void {
  const pixels = el.animIn === 'pixels' || el.animOut === 'pixels';
  $('#anim-color-field').hidden = !pixels && el.animIn !== 'letters';
  $('#anim-color-label').textContent = pixels ? 'Pixel color' : 'Starts in';
  const colors = getRenderedCanvas()?.state.designSystem?.colors;
  const own = el.animColor ?? '';
  const options: [string, string][] = [['', 'Its own color'], ...(colors ? (['accent', 'primary', 'secondary', 'text'] as const).map((role): [string, string] => [colors[role], role[0]!.toUpperCase() + role.slice(1)]) : [])];
  if (!options.some(([value]) => value === own)) options.push([own, own]);
  animColor.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
  animColor.value = own;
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

const newClipId = () => `m${Date.now().toString(36).slice(-6)}${Math.random().toString(36).slice(2, 6)}`;
const videoSeconds = (state: CanvasState) => state.slides.reduce((sum, s) => sum + s.duration, 0);
/** Replace the clips of a track. */
const saveTrack = (track: Track, clips: object[]) =>
  postAction(track === 'music' ? { action: 'set_music', music: clips } : { action: 'set_voice', voice: clips });
/** What a new clip of `track` starts with, apart from its file and timing. */
function newClipLooks(state: CanvasState, track: Track, firstVolume?: number): Record<string, unknown> {
  if (track === 'music') return { volume: state.music.at(-1)?.volume ?? firstVolume ?? 0.8 };
  const last = state.voice.at(-1);
  return { volume: last?.volume ?? 1, duck: last?.duck ?? true, ...(last?.duckLevel !== undefined ? { duckLevel: last.duckLevel } : {}) };
}

/**
 * Add an uploaded sound file (Uploads menu, Sound tab) to the music or the voice-over, as a clip
 * of its own: from the playhead (the second of the video the timeline shows), or from the start
 * when the track is still empty. Its settings open in Properties.
 */
export async function addSound(track: Track, src: string, name: string, duration = 0, firstVolume?: number): Promise<void> {
  const state = getRenderedCanvas()?.state;
  if (!state) return;
  const total = videoSeconds(state);
  const at = state[track].length > 0 ? Math.min(Math.max(0, Number(document.body.dataset.playhead) || 0), Math.max(0, total - 0.5)) : 0;
  const id = newClipId();
  const clip = { ...newClipLooks(state, track, firstVolume), id, src, name: name.slice(0, 120), duration, start: Math.round(at * 10) / 10, offset: 0, length: 0 };
  if (await saveTrack(track, [...state[track], clip])) inspectSound(track, id);
}
export const useMusic = (src: string, name: string, duration = 0, firstVolume = 0.8) => addSound('music', src, name, duration, firstVolume);
export const useVoice = (src: string, name: string, duration = 0) => addSound('voice', src, name, duration);

/**
 * A sound made for the whole video (Sound tab: Generate music, or a voice-over made from the
 * script): it takes the place of all the clips of its track, keeping how the first one sounded.
 * `effects` = the sound effects made with the music.
 */
export async function replaceSound(track: Track, src: string, name: string, duration = 0, volume?: number, effects?: { src: string; name: string; duration: number }): Promise<boolean> {
  const state = getRenderedCanvas()?.state;
  if (!state) return false;
  const id = newClipId();
  const first = state[track][0];
  const keep = first ? { volume: first.volume, fadeIn: first.fadeIn, fadeOut: first.fadeOut, ...('duck' in first ? { duck: first.duck, duckLevel: first.duckLevel } : {}) } : newClipLooks(state, track);
  const start = track === 'voice' ? (first?.start ?? 0) : 0;
  const clip = { ...keep, ...(volume !== undefined ? { volume } : {}), id, src, name: name.slice(0, 120), duration, start, offset: 0, length: 0 };
  // Sound effects made with music: a second clip, as loud as the first.
  const clips = effects ? [clip, { ...clip, ...effects, id: newClipId(), fadeIn: 0, fadeOut: 0 }] : [clip];
  const done = await saveTrack(track, clips);
  if (done) inspectSound(track, id);
  return Boolean(done);
}

/** Change clip `id` of a track (Properties, the timeline). */
export function updateSoundClip(track: Track, id: string, change: Record<string, unknown>): Promise<unknown> {
  const clips = (getRenderedCanvas()?.state[track] ?? []) as object[] as { id: string }[];
  return saveTrack(track, clips.map((clip) => (clip.id === id ? { ...clip, ...change } : clip)));
}

/** Take clip `id` of a track off the video (the file stays in Uploads). */
export function deleteSoundClip(track: Track, id: string): Promise<unknown> {
  const clips = (getRenderedCanvas()?.state[track] ?? []) as object[] as { id: string }[];
  return saveTrack(track, clips.filter((clip) => clip.id !== id));
}

/**
 * Split clip `id` of a track at second `at` of the video: it stops there and a copy plays on from
 * the same moment of its file, so nothing changes in how it sounds until one of them is changed.
 */
export async function splitSoundClip(track: Track, id: string, at: number): Promise<boolean> {
  const state = getRenderedCanvas()?.state;
  const clips = (state?.[track] ?? []) as CanvasState['music'][number][];
  const clip = clips.find((c) => c.id === id);
  if (!state || !clip) return false;
  const { from, until } = musicSpan(clip, videoSeconds(state));
  if (at <= from + 0.05 || at >= until - 0.05) return false;
  const first = Math.round((at - from) * 100) / 100;
  const nextOffset = clip.offset + first;
  const second = {
    ...clip,
    id: newClipId(),
    start: Math.round(at * 100) / 100,
    offset: Math.round((clip.loop && clip.duration > 0 ? nextOffset % clip.duration : nextOffset) * 100) / 100,
    length: clip.length > 0 ? Math.max(0.1, Math.round((clip.length - first) * 100) / 100) : 0,
    fadeIn: 0, // the cut plays on: only the old outer ends keep their fades
  };
  const head = { ...clip, length: first, fadeOut: 0 };
  const done = await saveTrack(track, clips.flatMap((c) => (c.id === id ? [head, second] : [c])));
  if (done) inspectSound(track, second.id);
  return Boolean(done);
}

/** The sound files of the Uploads, for "File" in a sound clip's settings (asked for when they open). */
const filesFor = new WeakMap<HTMLSelectElement, string>();
async function fillSoundFiles(select: HTMLSelectElement, current: string): Promise<void> {
  if (filesFor.get(select) === current && select.options.length > 0) return;
  filesFor.set(select, current);
  try {
    const res = await fetch('/api/library', { cache: 'no-store' });
    const lib = (await res.json()) as { items: { kind: string; src: string; audio?: { name: string; duration: number } }[] };
    const sounds = lib.items.filter((item) => item.kind === 'audio');
    select.replaceChildren(...sounds.map((item) => new Option(item.audio?.name || 'Sound', item.src, false, item.src === current)));
    if (!sounds.some((item) => item.src === current)) select.prepend(new Option('(this file)', current, true, true));
    select.dataset.files = JSON.stringify(sounds.map((item) => [item.src, item.audio?.name ?? '', item.audio?.duration ?? 0]));
  } catch {
    /* the list stays as it was */
  }
}


// ---------- Clips: adding and uploading (used by the Uploads menu, uploads.ts) ----------

/** Add a clip to the active slide: its own ratio, as large as fits the canvas, centered. */
export async function addClip(clip: ClipInfo, fill = false): Promise<void> {
  const state = getRenderedCanvas()?.state;
  if (!state) return;
  // Fitted inside the canvas, or (`fill`) covering all of it, cropped to its ratio.
  const scale = fill ? 1 : Math.min(state.width / clip.width, state.height / clip.height);
  const width = fill ? state.width : Math.round(clip.width * scale);
  const height = fill ? state.height : Math.round(clip.height * scale);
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
const measureText: Measure = (text, size, bold, family = 'sans') => {
  measureContext ??= document.createElement('canvas').getContext('2d');
  if (!measureContext) return text.length * size * (family === 'mono' ? 0.62 : 0.56);
  measureContext.textRendering = 'geometricPrecision'; // as in app.css
  measureContext.font = `${bold ? 700 : 400} ${size}px ${FONT_STACKS[family] ?? FONT_STACKS.sans}`;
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

/** A clip of the music or of the voice-over in the preview, with its player. */
interface Player<C extends { duration: number; start: number; offset: number; length: number; loop?: boolean } = CanvasState['music'][number]> {
  clip: C;
  audio: HTMLAudioElement;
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
  /** The clips of the background music, each with its own player. */
  music: Player[];
  /** The clips of the voice-over, each with its own player. */
  voice: Player<CanvasState['voice'][number]>[];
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

/** Seconds over which the music fades out at the end, unless set (as in the exported file). */
const MUSIC_FADE_SECONDS = 1;

/** Length of a music clip's file: as the player knows it once loaded, else as stored. */
const fileSeconds = (audio: HTMLAudioElement, clip: { duration: number }) => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : clip.duration);

/** The seconds of the video a sound clip plays in (audio-mix.ts, as in the exported file). */
function clipSpan(m: Player<{ duration: number; start: number; offset: number; length: number; loop?: boolean }>): { from: number; until: number } {
  return musicSpan(m.clip, preview?.total ?? 0, fileSeconds(m.audio, m.clip));
}

/** Every sound clip of the preview: the music and the voice-over. */
const players = (): Player<{ duration: number; start: number; offset: number; length: number; loop?: boolean }>[] => (preview ? [...preview.music, ...preview.voice] : []);

/**
 * Keep the loudness in step with the position: every clip fades in and out at its own ends, and
 * the music is turned down while a voice-over clip that ducks it plays (as in the exported file).
 */
function setMusicVolume(seconds: number): void {
  if (!preview) return;
  let duck = 1;
  for (const v of preview.voice) {
    const { from, until } = clipSpan(v);
    const half = (until - from) / 2;
    const faded = fadeAt(seconds, from, until, Math.min(v.clip.fadeIn ?? 0, half), Math.min(v.clip.fadeOut ?? 0, half));
    v.audio.volume = Math.max(0, Math.min(1, v.clip.volume * faded));
    if (v.clip.duck) duck = Math.min(duck, duckAt(seconds, from, until, v.clip.duckLevel));
  }
  for (const m of preview.music) {
    const { from, until } = clipSpan(m);
    const half = (until - from) / 2;
    const fades = fadeAt(seconds, from, until, Math.min(m.clip.fadeIn ?? 0, half), Math.min(m.clip.fadeOut ?? MUSIC_FADE_SECONDS, half));
    m.audio.volume = Math.max(0, Math.min(1, m.clip.volume * fades * duck));
  }
}

/** While playing: start each sound clip when the position reaches it, stop it at its end. */
function runMusic(seconds: number): void {
  for (const m of players()) {
    const { from, until } = clipSpan(m);
    const inside = seconds >= from && seconds < until;
    if (inside && m.audio.paused) {
      m.audio.currentTime = musicFileTime(m.clip, seconds, fileSeconds(m.audio, m.clip));
      void m.audio.play().catch(() => undefined);
    } else if (!inside && !m.audio.paused) m.audio.pause();
  }
}

/** Move the music and the voice-over to the position; outside their time they stay silent. */
function seekMusic(seconds: number): void {
  for (const m of players()) {
    const { from, until } = clipSpan(m);
    if (seconds >= from && seconds < until) m.audio.currentTime = musicFileTime(m.clip, seconds, fileSeconds(m.audio, m.clip));
    else m.audio.pause();
  }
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
  const slide = shownSlide(preview.state.slides, index, preview.state);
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

  const transition = withTransition && index > 0 && slide.transition !== 'morph' ? slide.transition : 'none'; // a morph is in the scene itself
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
  runMusic(seconds);
  showTime(seconds);
  reportPlayback(true);
  preview.frame = requestAnimationFrame(tick);
}

function playPreview(): void {
  if (!preview || preview.startedAt !== null) return;
  if (preview.position >= preview.total) seekPreview(0); // at the end: start over
  preview.startedAt = performance.now();
  for (const { video } of preview.current?.videos ?? []) void video.play().catch(() => undefined);
  seekMusic(preview.position);
  setMusicVolume(preview.position);
  runMusic(preview.position);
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
  for (const m of players()) m.audio.pause();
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
  if (playing) runMusic(preview.position);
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
    const videos = [...new Set([...state.slides.flatMap((s) => s.elements.filter(isClip).map((c) => c.video)), ...state.voice.map((v) => v.src)])];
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
  const music = state.music.map((clip) => {
    const audio = new Audio(clip.src);
    audio.preload = 'auto';
    audio.loop = Boolean(clip.loop); // starts again by itself when its file ends before the clip
    return { clip, audio };
  });
  const voice = state.voice.map((clip) => {
    const audio = new Audio(clip.src);
    audio.preload = 'auto';
    return { clip, audio };
  });
  preview = { state, starts, total, position: 0, startedAt: null, current: null, leaving: null, music, voice, words, frame: 0 };
  inline = !timelinePanel.hidden;
  if (inline) {
    // On the canvas: the player lies exactly over it until the video is stopped.
    heldSelection = getSelectedId();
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

/** The element that was selected when the video took over the canvas; nothing is selected while it shows. */
let heldSelection: string | null = null;
export const getHeldSelection = (): string | null => (preview && inline ? heldSelection : null);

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
  for (const m of players()) m.audio.removeAttribute('src'); // stop loading the sound

  preview = null;
  stage.replaceChildren(); // also stops and frees the <video> elements
  if (dialog.open) dialog.close();
  document.dispatchEvent(new CustomEvent('mini-canvas:preview-closed'));
}

// ---------- Download MP4 ----------

let exporting = false;

function setExporting(busy: boolean, label = 'Download MP4'): void {
  exporting = busy;
  exportButton.disabled = menuButton.disabled = busy;
  exportLabel.textContent = label;
}

/** The export being waited for, so a page that was closed or reloaded meanwhile picks it up again. */
const EXPORT_KEY = 'mini-canvas:export';

async function exportVideo(): Promise<void> {
  if (exporting) return;
  setExporting(true, 'Starting…');
  statusLabel.textContent = '';
  try {
    const started = await fetch('/api/export-video', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const job = (await started.json().catch(() => ({}))) as { id?: string; error?: string };
    if (!started.ok || !job.id) throw new Error(job.error ?? 'Could not start the video export.');
    sessionStorage.setItem(EXPORT_KEY, job.id);
    await finishExport(job.id);
  } catch (err) {
    statusLabel.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    setExporting(false);
  }
}

/** Wait for an export and download it. The server renders on its own: a lost connection is retried. */
async function finishExport(id: string): Promise<void> {
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    const res = await fetch(`/api/export-video?id=${id}`, { cache: 'no-store' }).catch(() => null);
    if (!res || res.status >= 502) {
      setExporting(true, 'Reconnecting…');
      continue;
    }
    const status = (await res.json().catch(() => ({}))) as { status?: string; progress?: number; error?: string };
    if (!res.ok || status.status === 'error') {
      sessionStorage.removeItem(EXPORT_KEY);
      throw new Error(status.error ?? 'The video could not be rendered.');
    }
    if (status.status === 'done') break;
    setExporting(true, `Rendering… ${Math.round((status.progress ?? 0) * 100)}%`);
  }
  sessionStorage.removeItem(EXPORT_KEY);
  await saveExport(id);
  statusLabel.textContent = 'Video ready: the download has started.';
}

function resumeExport(): void {
  const id = sessionStorage.getItem(EXPORT_KEY);
  if (!id) return;
  setExporting(true, 'Rendering…');
  finishExport(id)
    .catch((err: unknown) => (statusLabel.textContent = err instanceof Error ? err.message : String(err)))
    .finally(() => setExporting(false));
}

export function initVideo(): void {
  playButton.innerHTML = PLAY_ICON;
  onCanvasChange(syncPanel);
  resumeExport();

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
  animColor.addEventListener('change', () => void commitSelected({ animColor: animColor.value }));
  animMatch.addEventListener('change', () => void commitSelected({ match: animMatch.value.trim() }));
  animStart.addEventListener('change', () => saveAnimNumber(animStart, 'animStart'));
  animDuration.addEventListener('change', () => saveAnimNumber(animDuration, 'animDuration'));
  animEnd.addEventListener('change', () => saveAnimNumber(animEnd, 'animEnd'));

  /** File, Split and Delete work the same for a music clip and a voice-over clip. */
  const clipControls = (track: Track, file: HTMLSelectElement, split: HTMLButtonElement, remove: HTMLButtonElement) => {
    // Another file in the same place: it plays from its own start, as long as the clip was.
    file.addEventListener('change', () => {
      const files = JSON.parse(file.dataset.files ?? '[]') as [string, string, number][];
      const picked = files.find(([src]) => src === file.value);
      if (picked && soundClip[track]) void updateSoundClip(track, soundClip[track], { src: picked[0], name: picked[1].slice(0, 120), duration: picked[2], offset: 0 });
    });
    split.addEventListener('click', () => {
      if (soundClip[track]) void splitSoundClip(track, soundClip[track], Number(document.body.dataset.playhead) || 0);
    });
    remove.addEventListener('click', () => {
      if (soundClip[track]) void deleteSoundClip(track, soundClip[track]);
    });
  };
  clipControls('music', musicFile, musicSplit, musicRemove);
  clipControls('voice', voiceFile, voiceSplit, voiceRemove);
  const saveMusic = (change: Partial<CanvasState['music'][number]>) => {
    if (soundClip.music) void updateSoundClip('music', soundClip.music, change);
  };
  musicStart.addEventListener('change', () => {
    const start = Number(musicStart.value);
    if (musicStart.value !== '' && Number.isFinite(start) && start >= 0) saveMusic({ start: Math.round(start * 10) / 10 });
  });
  musicVolume.addEventListener('change', () => saveMusic({ volume: Number(musicVolume.value) / 100 }));
  musicFadeIn.addEventListener('change', () => {
    const value = fadeSeconds(musicFadeIn);
    if (value !== null) saveMusic({ fadeIn: value });
  });
  musicFadeOut.addEventListener('change', () => {
    const value = fadeSeconds(musicFadeOut);
    if (value !== null) saveMusic({ fadeOut: value });
  });
  musicLoop.addEventListener('change', () => saveMusic({ loop: musicLoop.checked }));

  const saveVoice = (change: Partial<CanvasState['voice'][number]>) => {
    if (soundClip.voice) void updateSoundClip('voice', soundClip.voice, change);
  };
  voiceVolume.addEventListener('change', () => saveVoice({ volume: Number(voiceVolume.value) / 100 }));
  voiceStart.addEventListener('change', () => {
    const start = Number(voiceStart.value);
    if (Number.isFinite(start) && start >= 0) saveVoice({ start: Math.round(start * 10) / 10 });
  });
  voiceDuck.addEventListener('change', () => saveVoice({ duck: voiceDuck.checked }));
  voiceDuckLevel.addEventListener('change', () => saveVoice({ duckLevel: Number(voiceDuckLevel.value) / 100 }));
  voiceFadeIn.addEventListener('change', () => {
    const value = fadeSeconds(voiceFadeIn);
    if (value !== null) saveVoice({ fadeIn: value });
  });
  voiceFadeOut.addEventListener('change', () => {
    const value = fadeSeconds(voiceFadeOut);
    if (value !== null) saveVoice({ fadeOut: value });
  });

  capOn.addEventListener('change', () => saveCaptions(capOn.checked));
  for (const input of [capSize, capWords, capPosition, capPlate, capHighlight, capHighlightColor, capX, capFont, capColor, capBold, capUpper, capPlateColor, capPlateOpacity]) {
    input.addEventListener('change', () => saveCaptions());
  }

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
