/**
 * Video tab: the design as a video. Every slide is one scene.
 *
 * - This scene: seconds on screen and the transition it comes in with (saved on the slide), and
 *   the start point / sound of each video clip on it.
 * - Video clips: upload a clip (stored and, if needed, converted by the server) and add it to the
 *   active slide as a `video` element; it can be moved and resized like an image.
 * - Animation: how the selected element comes in and leaves during its scene (animation.ts).
 * - Subtitles: a clip can be transcribed (speech to text, by the server); the words are then shown
 *   while they are said, and the clip can be cut into scenes at the speaker's pauses.
 * - Music: one background track for the whole video (stored by the server, kept on the design).
 * - Preview: plays the scenes in the browser. Each scene is stacked the way the export stacks it:
 *   runs of ordinary elements as SVG layers, with <video> elements between them. Animated
 *   elements are moved every frame by the same function the export uses.
 * - Download MP4: the server renders the file with ffmpeg as a background job (lib/video-jobs.ts);
 *   progress is polled here, then the file is downloaded.
 */
import { animationAt, isAnimated, travelFor, wordCount } from './animation.ts';
import { captionElements, type Word } from './captions.ts';
import { getRenderedCanvas, onCanvasChange, postAction, type CanvasElement, type CanvasState, type Slide } from './canvas-view.ts';
import { commitSelected, getSelected, onEditorSync } from './editor.ts';
import { applyAnimation, fitTexts, renderAnimated, renderElement, svgEl } from './render.ts';

/** Must match TRANSITION_SECONDS in lib/canvas.ts. */
const TRANSITION_MS = 500;

interface ClipInfo {
  video: string;
  poster: string;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

const sceneTitle = $('#video-scene-title');
const durationInput = $<HTMLInputElement>('#video-duration');
const transitionSelect = $<HTMLSelectElement>('#video-transition');
const clipList = $('#video-clips');
const uploadButton = $('#video-upload');
const uploadLabel = $('#video-upload-label');
const uploadInput = $<HTMLInputElement>('#video-input');
const library = $('#video-list');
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
const transcriptDialog = $<HTMLDialogElement>('#transcript-dialog');
const transcriptText = $<HTMLTextAreaElement>('#transcript-text');
const transcriptCount = $('#transcript-count');
const transcriptSave = $<HTMLButtonElement>('#transcript-save');
const musicUpload = $('#music-upload');
const musicUploadLabel = $('#music-upload-label');
const musicInput = $<HTMLInputElement>('#music-input');
const musicRow = $('#music-row');
const musicName = $('#music-name');
const musicVolume = $<HTMLInputElement>('#music-volume');
const musicRemove = $<HTMLButtonElement>('#music-remove');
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
  const videos = [...new Set(clips.map((c) => c.video))];
  await Promise.all(
    videos.map(async (video) => {
      const status = await fetchSpeech(video);
      if (status) speech.set(video, status);
    }),
  );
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

/** The line under a clip: transcribe it, or (once transcribed) correct it and cut the clip by it. */
function speechRow(el: CanvasElement): HTMLElement {
  const row = document.createElement('div');
  row.className = 'video-speech';
  const status = speech.get(el.video);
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
      button('Cut at pauses', 'Replace this scene by one scene per sentence, without the silences in between', () => {
        if (window.confirm('Cut this clip into scenes at the pauses of the speaker? The silences are dropped.')) void postAction({ action: 'cut_clip', id: el.id });
      }),
    );
  } else if (!status.engine) {
    row.textContent = 'Subtitles and automatic cuts need speech-to-text: see "Video" in the README to set it up.';
  } else {
    if (status.status === 'error') row.append(status.error ?? 'The clip could not be transcribed.');
    row.append(
      button('Transcribe', status.engine === 'local' ? 'Turn the speech into text on this computer (takes about as long as the clip, or longer)' : 'Turn the speech into text with the transcription service', () => void transcribe(el.video)),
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
      ? { ...old, size: number(capSize, old.size), maxWords: number(capWords, old.maxWords), position: Number(capPosition.value) / 100, plate: capPlate.checked }
      : // First time: a line of about 3% of the canvas height, in the lower third.
        { size: Math.round(state.height * 0.03), position: 0.74, color: '#ffffff', maxWords: 4, plate: true },
  });
}

function syncPanel(state: CanvasState): void {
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
  const shown = clips.map((c) => c.video).join('|');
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
  }

  musicRow.hidden = !state.music;
  musicUploadLabel.textContent = musicUpload.classList.contains('busy') ? musicUploadLabel.textContent : state.music ? 'Replace music' : 'Upload music';
  if (state.music) {
    musicName.textContent = state.music.name || 'Music';
    if (document.activeElement !== musicVolume) musicVolume.value = String(Math.round(state.music.volume * 100));
  }

  const scenes = state.slides.length;
  totalLabel.textContent = `${clock(totalSeconds(state))} long · ${scenes} ${scenes === 1 ? 'scene' : 'scenes'} · ${state.width} × ${state.height}`;
}

function saveDuration(): void {
  const state = getRenderedCanvas()?.state;
  const value = Number(durationInput.value);
  if (!state || !durationInput.checkValidity() || !(value > 0)) return;
  void postAction({ action: 'set_scene', slide: state.activeSlide, duration: value });
}

// ---------- Animation of the selected element ----------

function syncAnimation(el: CanvasElement | null): void {
  const clip = el ? isClip(el) : false;
  animControls.hidden = !el || clip;
  animHint.hidden = !animControls.hidden;
  animHint.textContent = clip ? 'A video clip plays for the whole scene; it cannot be animated yet.' : 'Select an element on the canvas to animate it.';
  if (!el || clip) return;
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

/** Save one animation field of the selected element, if the input holds a valid number. */
function saveAnimNumber(input: HTMLInputElement, field: 'animStart' | 'animDuration' | 'animEnd'): void {
  const value = Number(input.value);
  if (input.value === '' || !input.checkValidity() || !Number.isFinite(value)) return syncAnimation(getSelected());
  void commitSelected({ [field]: value });
}

// ---------- Music ----------

async function uploadMusic(file: File): Promise<void> {
  const res = await fetch('/api/audio', { method: 'POST', headers: { 'content-type': file.type || 'application/octet-stream' }, body: file });
  if (res.status === 401) return location.assign('/login');
  const body = (await res.json().catch(() => ({}))) as { src?: string; error?: string };
  if (!res.ok || !body.src) throw new Error(body.error ?? `Failed to upload ${file.name}.`);
  const volume = getRenderedCanvas()?.state.music?.volume ?? 0.8;
  await postAction({ action: 'set_music', music: { src: body.src, volume, name: file.name.slice(0, 120) } });
}

// ---------- Clips: upload and library ----------

/** Add a clip to the active slide: its own ratio, as large as fits the canvas, centered. */
async function addClip(clip: ClipInfo): Promise<void> {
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

function libraryItem(clip: ClipInfo): HTMLButtonElement {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'upload-thumb video-thumb';
  item.title = 'Add to the active slide';
  const img = document.createElement('img');
  img.src = clip.poster;
  img.alt = 'Uploaded video clip';
  img.loading = 'lazy';
  const length = document.createElement('span');
  length.textContent = clock(clip.duration);
  item.append(img, length);
  item.addEventListener('click', () => void addClip(clip));
  return item;
}

async function loadLibrary(): Promise<void> {
  try {
    const res = await fetch('/api/videos', { cache: 'no-store' });
    if (!res.ok) return;
    library.replaceChildren(...((await res.json()) as ClipInfo[]).map(libraryItem));
  } catch {
    /* the library is only an extra; ignore failures */
  }
}

/** Upload with XMLHttpRequest: fetch cannot report how much of a large file has been sent. */
function uploadClip(file: File): Promise<ClipInfo> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', '/api/videos');
    request.setRequestHeader('content-type', file.type || 'application/octet-stream');
    request.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.round((event.loaded / event.total) * 100);
      // After the last byte the server still checks (and maybe converts) the clip.
      uploadLabel.textContent = percent < 100 ? `Uploading… ${percent}%` : 'Preparing the clip…';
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
}

/** A slide as stacked layers: SVG for runs of ordinary elements, <video> for each clip. */
function buildScene(state: CanvasState, slide: Slide, wordsOf: (video: string) => Word[] | undefined): Scene {
  const node = document.createElement('div');
  node.className = 'vp-scene';
  const videos: { video: HTMLVideoElement; start: number }[] = [];
  const parts: Part[] = [];
  let layer: SVGSVGElement | null = null;
  for (const el of slide.elements) {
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
      node.append(video);
      videos.push({ video, start: el.trimStart ?? 0 });
      continue;
    }
    if (!layer) {
      layer = svgEl('svg', { viewBox: `0 0 ${state.width} ${state.height}`, 'aria-hidden': 'true' });
      node.append(layer);
    }
    if (isAnimated(el)) {
      const wrapper = renderAnimated(el, slide.elements);
      layer.append(wrapper);
      parts.push({ el, wrapper, words: el.type === 'text' ? wordCount(el.text ?? '') : 0 });
    } else {
      layer.append(renderElement(el, slide.elements));
    }
  }
  // Subtitles: over everything, clips included.
  const captions = captionElements(state, slide, wordsOf);
  if (captions.length > 0) {
    const top = svgEl('svg', { viewBox: `0 0 ${state.width} ${state.height}`, 'aria-hidden': 'true' });
    for (const el of captions) {
      const wrapper = renderAnimated(el, captions);
      top.append(wrapper);
      parts.push({ el, wrapper, words: 0 });
    }
    node.append(top);
  }
  return { node, videos, parts };
}

interface Playing extends Scene {
  index: number;
}

/** Put a scene's animated elements where they are `seconds` into the video. */
function animate(scene: Playing, seconds: number): void {
  if (!preview || scene.parts.length === 0) return;
  const t = seconds - preview.starts[scene.index]!;
  const travel = travelFor(preview.state);
  for (const part of scene.parts) applyAnimation(part.wrapper, part.el, animationAt(part.el, t, travel, part.words));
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
  /** Transcripts of the clips, for the subtitles. */
  words: Map<string, Word[]>;
  frame: number;
} | null = null;

/** Seconds over which the music fades out at the end (as in the exported file). */
const MUSIC_FADE_SECONDS = 1;

/** Keep the music's loudness in step with the position (it fades out at the end). */
function setMusicVolume(seconds: number): void {
  if (!preview?.music) return;
  const fade = Math.min(MUSIC_FADE_SECONDS, preview.total / 2);
  const left = preview.total - seconds;
  preview.music.volume = Math.max(0, Math.min(1, (preview.state.music?.volume ?? 1) * Math.min(1, left / fade)));
}

/** Move the music to the position; past its end it stays silent. */
function seekMusic(seconds: number): void {
  const music = preview?.music;
  if (!music) return;
  const length = Number.isFinite(music.duration) ? music.duration : Infinity;
  if (seconds < length) music.currentTime = seconds;
  else music.pause();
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
  const scene = buildScene(preview.state, slide, (video) => words.get(video));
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
    pausePreview();
    showTime(preview.total);
    return;
  }
  const index = sceneAt(seconds);
  if (index !== preview.current?.index) enterScene(index, seconds, index === (preview.current?.index ?? -1) + 1);
  else if (preview.current) animate(preview.current, seconds);
  if (preview.leaving) animate(preview.leaving, seconds);
  setMusicVolume(seconds);
  showTime(seconds);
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
  }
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
export async function openPreview(at?: number): Promise<void> {
  const state = getRenderedCanvas()?.state;
  if (!state || preview) return;
  // Subtitles need the transcripts of every clip in the design.
  const words = new Map<string, Word[]>();
  if (state.captions) {
    const videos = [...new Set(state.slides.flatMap((s) => s.elements.filter(isClip).map((c) => c.video)))];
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
  preview = { state, starts, total, position: 0, startedAt: null, current: null, leaving: null, music, words, frame: 0 };
  stage.style.aspectRatio = `${state.width} / ${state.height}`;
  // As large as the window allows, in the canvas's proportions.
  stage.style.width = `min(92vw, calc((100dvh - 120px) * ${state.width / state.height}))`;
  dialog.showModal();
  // Start from the scene being edited.
  seekPreview(at ?? starts[state.activeSlide - 1] ?? 0);
  playPreview();
}

function closePreview(): void {
  if (!preview) return;
  pausePreview();
  preview.music?.removeAttribute('src'); // stop loading the music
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
  void loadLibrary();

  durationInput.addEventListener('change', saveDuration);
  transitionSelect.addEventListener('change', () => {
    const state = getRenderedCanvas()?.state;
    if (state) void postAction({ action: 'set_scene', slide: state.activeSlide, transition: transitionSelect.value });
  });

  uploadInput.addEventListener('change', async () => {
    const file = uploadInput.files?.[0];
    if (!file) return;
    uploadButton.classList.add('busy');
    try {
      await addClip(await uploadClip(file));
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err));
    } finally {
      uploadButton.classList.remove('busy');
      uploadLabel.textContent = 'Upload video clip';
      uploadInput.value = ''; // so the same file can be picked again
      void loadLibrary();
    }
  });

  onEditorSync(syncAnimation);
  animIn.addEventListener('change', () => void commitSelected({ animIn: animIn.value as CanvasElement['animIn'] }));
  animOut.addEventListener('change', () => void commitSelected({ animOut: animOut.value as CanvasElement['animOut'] }));
  animStart.addEventListener('change', () => saveAnimNumber(animStart, 'animStart'));
  animDuration.addEventListener('change', () => saveAnimNumber(animDuration, 'animDuration'));
  animEnd.addEventListener('change', () => saveAnimNumber(animEnd, 'animEnd'));

  musicInput.addEventListener('change', async () => {
    const file = musicInput.files?.[0];
    if (!file) return;
    musicUpload.classList.add('busy');
    musicUploadLabel.textContent = 'Uploading…';
    try {
      await uploadMusic(file);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err));
    } finally {
      musicUpload.classList.remove('busy');
      musicInput.value = '';
      const state = getRenderedCanvas()?.state;
      if (state) syncPanel(state);
    }
  });
  musicVolume.addEventListener('change', () => {
    const music = getRenderedCanvas()?.state.music;
    if (music) void postAction({ action: 'set_music', music: { ...music, volume: Number(musicVolume.value) / 100 } });
  });
  musicRemove.addEventListener('click', () => void postAction({ action: 'set_music', music: null }));

  capOn.addEventListener('change', () => saveCaptions(capOn.checked));
  for (const input of [capSize, capWords, capPosition, capPlate]) input.addEventListener('change', () => saveCaptions());
  transcriptText.addEventListener('input', countTranscript);
  transcriptSave.addEventListener('click', () => void saveTranscript());

  previewButton.addEventListener('click', () => void openPreview());
  playButton.addEventListener('click', () => (preview?.startedAt === null ? playPreview() : pausePreview()));
  seekInput.addEventListener('input', () => preview && seekPreview((Number(seekInput.value) / 1000) * preview.total));
  closeButton.addEventListener('click', closePreview);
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
    // The progress and any error are shown in the Video tab.
    document.dispatchEvent(new CustomEvent('mini-canvas:show-tab', { detail: 'video' }));
    void exportVideo();
  });
}
