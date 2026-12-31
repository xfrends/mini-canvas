/**
 * Plays a design as a video in the browser, without rendering a file: the Play button of the
 * editor (video.ts) and the page behind a share link (share-player.ts) both use it.
 *
 * Each scene is stacked the way the export stacks it: runs of ordinary elements as SVG layers,
 * with <video> elements between them. Animated elements are moved every frame by the same function
 * the export uses; the music and the voice-over follow the clock.
 *
 * It only needs an element to draw in (class vp-stage, player.css); it knows nothing of the editor.
 */
import { animationAt, cameraAt, cameraMatrix, cameraTrack, hasCamera, isAnimated, travelFor, wordCount, type Resolved } from './animation.ts';
import { duckAt, fadeAt, musicFileTime, musicSpan } from './audio-mix.ts';
import { captionElements, type Measure, type Word } from './captions.ts';
import { shownSlide } from './morph.ts';
import { FONT_STACKS, applyAnimation, fitTexts, renderAnimated, renderElement, svgEl, type CanvasElement, type CanvasState, type MusicClip, type VoiceClip } from './render.ts';

/** Must match TRANSITION_SECONDS in lib/canvas.ts. */
const TRANSITION_MS = 500;
/** Seconds over which the music fades out at the end, unless set (as in the exported file). */
const MUSIC_FADE_SECONDS = 1;
/** With `remote`: the next scene is made this many seconds ahead, so its clip has begun to load. */
const AHEAD_SECONDS = 5;
/** With `remote`: the video waits at most this long for a clip or a sound that does not arrive. */
const MAX_WAIT_MS = 12_000;

export const isClip = (el: CanvasElement) => el.type === 'video' && Boolean(el.video);

/** An animated element: its wrapper is moved every frame. */
interface Part {
  el: CanvasElement;
  wrapper: SVGGElement;
  words: number;
}

interface Scene {
  index: number;
  node: HTMLElement;
  videos: { video: HTMLVideoElement; start: number; silent: boolean }[];
  parts: Part[];
  /** The part of the scene the camera moves, and the camera's keyframes; null without a camera. */
  camera: { node: HTMLElement; track: Resolved<'zoom' | 'x' | 'y'>[] } | null;
}

/** A clip of the music or of the voice-over, with its player. */
interface Sound<C extends MusicClip | VoiceClip = MusicClip | VoiceClip> {
  clip: C;
  audio: HTMLAudioElement;
}

export interface PlayerEvents {
  /** Every frame while it plays. */
  onFrame?: (seconds: number) => void;
  /** The end was reached; the player is paused there. */
  onEnd?: () => void;
  /** With `remote`: it began or stopped waiting for a clip or a sound to load. */
  onWait?: (waiting: boolean) => void;
  /** The files come over a network: load the next scene ahead, and wait for what is late. */
  remote?: boolean;
}

let measureContext: CanvasRenderingContext2D | null | undefined;
/** Text widths for the subtitles, measured the way the browser will draw them. */
const measureText: Measure = (text, size, bold, family = 'sans') => {
  measureContext ??= document.createElement('canvas').getContext('2d');
  if (!measureContext) return text.length * size * (family === 'mono' ? 0.62 : 0.56);
  measureContext.textRendering = 'geometricPrecision'; // as in player.css
  measureContext.font = `${bold ? 700 : 400} ${size}px ${FONT_STACKS[family] ?? FONT_STACKS.sans}`;
  return measureContext.measureText(text).width;
};

/** Has this clip or sound nothing to play yet? At its end it has nothing more to load. */
const isLate = (media: HTMLMediaElement): boolean =>
  !media.error && !media.paused && media.networkState !== HTMLMediaElement.NETWORK_NO_SOURCE && media.readyState < HTMLMediaElement.HAVE_FUTURE_DATA && !(media.duration > 0 && media.currentTime >= media.duration - 0.2);

export class VideoPlayer {
  /** Second at which each scene starts. */
  readonly starts: number[] = [];
  readonly total: number;
  /** Position in seconds when the clock was last started or stopped. */
  private at = 0;
  /** performance.now() when playback last started; null while paused. */
  private startedAt: number | null = null;
  private current: Scene | null = null;
  /** The previous scene while a transition plays over it (it keeps moving underneath). */
  private leaving: Scene | null = null;
  /** The next scene, made early. */
  private ahead: Scene | null = null;
  private readonly music: Sound<MusicClip>[];
  private readonly voice: Sound<VoiceClip>[];
  /** <video> elements to use again: a phone lets only those it saw a tap for play with sound. */
  private spare: HTMLVideoElement[] = [];
  private tapped = false;
  private silent = false;
  private frame = 0;
  private lastSeen = 0;
  private waitingSince: number | null = null;

  constructor(
    private readonly stage: HTMLElement,
    readonly state: CanvasState,
    /** Transcripts of the clips and of the voice-over by their path, for the subtitles. */
    private readonly words: Map<string, Word[]>,
    private readonly events: PlayerEvents = {},
  ) {
    let total = 0;
    for (const slide of state.slides) {
      this.starts.push(total);
      total += slide.duration;
    }
    this.total = total;
    const sound = <C extends MusicClip | VoiceClip>(clip: C): Sound<C> => {
      const audio = new Audio(clip.src);
      audio.preload = 'auto';
      audio.loop = 'loop' in clip && Boolean(clip.loop); // starts again by itself when its file ends before the clip
      return { clip, audio };
    };
    this.music = state.music.map(sound);
    this.voice = state.voice.map(sound);
  }

  get playing(): boolean {
    return this.startedAt !== null;
  }

  get position(): number {
    return Math.min(this.total, this.at + (this.startedAt === null ? 0 : (performance.now() - this.startedAt) / 1000));
  }

  get muted(): boolean {
    return this.silent;
  }

  set muted(silent: boolean) {
    this.silent = silent;
    for (const { audio } of this.sounds()) audio.muted = silent;
    for (const scene of [this.current, this.leaving, this.ahead]) for (const clip of scene?.videos ?? []) clip.video.muted = silent || clip.silent;
  }

  /** Is there anything to hear? */
  get hasSound(): boolean {
    return this.sounds().length > 0 || this.state.slides.some((slide) => slide.elements.some((el) => isClip(el) && !el.muted));
  }

  sceneAt(seconds: number): number {
    let index = 0;
    for (let i = 0; i < this.starts.length; i++) if (seconds >= this.starts[i]!) index = i;
    return index;
  }

  play(): void {
    if (this.startedAt !== null) return;
    if (this.events.remote && !this.tapped) this.claimTap();
    if (this.at >= this.total) this.seek(0); // at the end: start over
    this.startedAt = performance.now();
    this.lastSeen = this.at;
    for (const { video } of this.current?.videos ?? []) this.run(video);
    this.seekSounds(this.at);
    this.setVolumes(this.at);
    this.runSounds(this.at);
    this.frame = requestAnimationFrame(this.tick);
  }

  pause(): void {
    this.at = this.position;
    this.startedAt = null;
    cancelAnimationFrame(this.frame);
    this.stage.querySelectorAll('video').forEach((video) => video.pause());
    for (const { audio } of this.sounds()) audio.pause();
    this.wait(false);
  }

  /** Jump to a position; the scene there is shown without its transition. */
  seek(seconds: number): void {
    this.at = this.lastSeen = Math.max(0, Math.min(seconds, this.total));
    if (this.playing) this.startedAt = performance.now();
    for (const scene of [this.current, this.leaving, this.ahead]) this.drop(scene);
    this.current = this.leaving = this.ahead = null;
    this.stage.replaceChildren();
    this.seekSounds(this.at);
    this.setVolumes(this.at);
    if (this.playing) this.runSounds(this.at);
    this.enter(this.sceneAt(Math.min(this.at, this.total - 0.001)), this.at, false);
  }

  /** Show a moment, paused; within the scene that is shown nothing is made anew. */
  show(seconds: number): void {
    const at = Math.max(0, Math.min(seconds, this.total - 0.001));
    if (this.current?.index !== this.sceneAt(at)) return this.seek(at);
    this.at = at;
    for (const { video, start } of this.current.videos) video.currentTime = start + at - this.starts[this.current.index]!;
    this.animate(this.current, at);
  }

  /** Stop, and let go of the picture and the sounds. */
  close(): void {
    this.pause();
    for (const { audio } of this.sounds()) audio.removeAttribute('src'); // stop loading the sound
    for (const scene of [this.current, this.leaving, this.ahead]) this.drop(scene);
    this.current = this.leaving = this.ahead = null;
    this.stage.replaceChildren();
  }

  // ---------- Scenes ----------

  /**
   * A slide as stacked layers: SVG for runs of ordinary elements, <video> for each clip. With a
   * camera, what it moves sits in one box that is zoomed and shifted as a whole; pinned elements
   * and the subtitles lie over it.
   */
  private build(index: number): Scene {
    const { state } = this;
    const slide = shownSlide(state.slides, index, state);
    const node = document.createElement('div');
    node.className = 'vp-scene';
    const scene: Scene = { index, node, videos: [], parts: [], camera: null };
    if (hasCamera(slide.camera)) {
      const box = document.createElement('div');
      box.className = 'vp-camera';
      node.append(box);
      scene.camera = { node: box, track: cameraTrack(slide.camera ?? []) };
    }
    const newLayer = () => svgEl('svg', { viewBox: `0 0 ${state.width} ${state.height}`, 'aria-hidden': 'true' });

    const stack = (host: HTMLElement, elements: CanvasElement[]) => {
      let layer: SVGSVGElement | null = null;
      for (const el of elements) {
        if (isClip(el)) {
          layer = null;
          const video = this.spare.pop() ?? document.createElement('video');
          video.poster = el.src;
          video.src = el.video;
          video.muted = Boolean(el.muted) || this.silent;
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
          scene.videos.push({ video, start: el.trimStart ?? 0, silent: Boolean(el.muted) });
          continue;
        }
        if (!layer) host.append((layer = newLayer()));
        if (isAnimated(el)) {
          const wrapper = renderAnimated(el, slide.elements);
          layer.append(wrapper);
          scene.parts.push({ el, wrapper, words: el.type === 'text' ? wordCount(el.text ?? '') : 0 });
        } else layer.append(renderElement(el, slide.elements));
      }
    };
    if (scene.camera) {
      stack(scene.camera.node, slide.elements.filter((el) => !el.pinned));
      stack(node, slide.elements.filter((el) => el.pinned));
    } else stack(node, slide.elements);

    // Subtitles: over everything, clips included.
    const captions = captionElements(state, slide, this.starts[index]!, (video) => this.words.get(video), measureText);
    if (captions.length > 0) {
      const top = newLayer();
      for (const el of captions) {
        const wrapper = renderAnimated(el, captions);
        top.append(wrapper);
        scene.parts.push({ el, wrapper, words: 0 });
      }
      node.append(top);
    }
    return scene;
  }

  /** Take a scene off the stage and stop loading its clips. */
  private drop(scene: Scene | null): void {
    if (!scene) return;
    scene.node.remove();
    for (const { video } of scene.videos.splice(0)) {
      video.pause();
      video.removeAttribute('src');
      video.removeAttribute('poster');
      video.load();
      video.remove();
      this.spare.push(video);
    }
  }

  /** Show scene `index` at `seconds` into the video; `withTransition` plays its transition over the old scene. */
  private enter(index: number, seconds: number, withTransition: boolean): void {
    const old = this.current;
    const early = this.ahead?.index === index ? this.ahead : null;
    if (!early) this.drop(this.ahead);
    this.ahead = null;
    const scene = early ?? this.build(index);
    const { node } = scene;
    this.stage.append(node);
    node.querySelectorAll('svg').forEach((svg) => fitTexts(svg));
    const into = Math.max(0, seconds - this.starts[index]!);
    for (const { video, start } of scene.videos) {
      // One that was loaded ahead is at its start already: going there again would load it again.
      if (!early || Math.abs(video.currentTime - start - into) > 0.25) video.currentTime = start + into;
      if (this.playing) this.run(video);
    }
    this.current = scene;
    this.animate(scene, seconds);

    const { transition } = this.state.slides[index]!;
    this.drop(this.leaving);
    this.leaving = null;
    // A morph is in the scene itself.
    if (old && withTransition && index > 0 && (transition === 'fade' || transition === 'slide')) {
      node.classList.add(transition === 'slide' ? 'vp-in-slide' : 'vp-in-fade');
      if (transition === 'slide') old.node.classList.add('vp-out-slide');
      // The old scene keeps playing under the transition, as in the exported file.
      this.leaving = old;
      setTimeout(() => {
        if (this.leaving !== old) return;
        this.drop(old);
        this.leaving = null;
      }, TRANSITION_MS);
    } else this.drop(old);
  }

  /** Put a scene's animated elements where they are `seconds` into the video. */
  private animate(scene: Scene, seconds: number): void {
    const t = seconds - this.starts[scene.index]!;
    const travel = travelFor(this.state);
    for (const part of scene.parts) applyAnimation(part.wrapper, part.el, animationAt(part.el, t, travel, part.words));
    if (scene.camera) {
      // Shares of the picture, so the same numbers work at any size.
      const m = cameraMatrix(cameraAt(scene.camera.track, t), 100, 100);
      scene.camera.node.style.transform = `translate(${m.dx.toFixed(4)}%, ${m.dy.toFixed(4)}%) scale(${m.scale.toFixed(5)})`;
    }
  }

  private readonly tick = (): void => {
    if (!this.playing) return;
    let seconds = this.position;
    if (seconds >= this.total) {
      this.pause();
      this.events.onEnd?.();
      return;
    }
    if (this.events.remote && this.isWaiting()) {
      // The clock stands still, where it was at the last frame.
      this.at = seconds = this.lastSeen;
      this.startedAt = performance.now();
      this.frame = requestAnimationFrame(this.tick);
      return;
    }
    this.lastSeen = seconds;
    const index = this.sceneAt(seconds);
    if (index !== this.current?.index) this.enter(index, seconds, index === (this.current?.index ?? -1) + 1);
    else this.animate(this.current, seconds);
    if (this.leaving) this.animate(this.leaving, seconds);
    this.setVolumes(seconds);
    this.runSounds(seconds);
    if (this.events.remote) this.prepare(index + 1, seconds);
    this.events.onFrame?.(seconds);
    this.frame = requestAnimationFrame(this.tick);
  };

  // ---------- Over a network ----------

  /** Make the next scene when it is near, and ask for its pictures. */
  private prepare(index: number, seconds: number): void {
    if (this.ahead || index >= this.starts.length || this.starts[index]! - seconds > AHEAD_SECONDS) return;
    this.ahead = this.build(index);
    for (const { video, start } of this.ahead.videos) video.currentTime = start;
    for (const el of this.state.slides[index]!.elements) if (el.src) new Image().src = el.src;
  }

  private media = (): HTMLMediaElement[] => [...(this.current?.videos ?? []).map((v) => v.video), ...this.sounds().map((s) => s.audio)];

  /** Is something that should play now still loading? What is there already stands still meanwhile. */
  private isWaiting(): boolean {
    const late = this.media().some(isLate);
    if (!late) {
      if (this.waitingSince !== null) for (const { video } of this.current?.videos ?? []) this.run(video);
      this.wait(false);
      return false;
    }
    this.waitingSince ??= performance.now();
    if (performance.now() - this.waitingSince > MAX_WAIT_MS) {
      // It does not come: go on without it.
      for (const { video } of this.current?.videos ?? []) this.run(video);
      this.events.onWait?.(false);
      return false;
    }
    for (const media of this.media()) if (!media.paused && !isLate(media)) media.pause();
    // A moment of loading is not worth a sign.
    if (performance.now() - this.waitingSince > 250) this.events.onWait?.(true);
    return true;
  }

  private wait(waiting: false): void {
    if (this.waitingSince === null) return;
    this.waitingSince = null;
    this.events.onWait?.(waiting);
  }

  /**
   * Phones play sound only from players that were loaded or started by a tap. So on the first one
   * every sound is loaded, and as many <video> elements as are ever used at the same time.
   */
  private claimTap(): void {
    this.tapped = true;
    for (const { audio } of this.sounds()) audio.load();
    const most = Math.max(...this.state.slides.map((slide) => slide.elements.filter(isClip).length));
    if (most === 0) return;
    this.drop(this.current);
    this.current = null;
    while (this.spare.length < most * 3) this.spare.push(document.createElement('video')); // leaving, current, ahead
    for (const video of this.spare) video.load();
    this.seek(this.at);
  }

  private run(video: HTMLVideoElement): void {
    if (video.ended) return;
    video.play().catch((err: unknown) => {
      // Not allowed to make a sound: then the picture without it.
      if (!(err instanceof DOMException) || err.name !== 'NotAllowedError' || video.muted) return;
      video.muted = true;
      video.play().catch(() => undefined);
    });
  }

  // ---------- Sounds ----------

  private sounds = (): Sound[] => [...(this.music ?? []), ...(this.voice ?? [])];

  /** The seconds of the video a sound clip plays in (audio-mix.ts, as in the exported file). */
  private span = ({ clip, audio }: Sound) => musicSpan(clip, this.total, fileSeconds(audio, clip));

  /**
   * Keep the loudness in step with the position: every clip fades in and out at its own ends, and
   * the music is turned down while a voice-over clip that ducks it plays (as in the exported file).
   */
  private setVolumes(seconds: number): void {
    const faded = (sound: Sound, fadeOut: number) => {
      const { from, until } = this.span(sound);
      const half = (until - from) / 2;
      return fadeAt(seconds, from, until, Math.min(sound.clip.fadeIn ?? 0, half), Math.min(sound.clip.fadeOut ?? fadeOut, half));
    };
    let duck = 1;
    for (const v of this.voice) {
      const { from, until } = this.span(v);
      v.audio.volume = Math.max(0, Math.min(1, v.clip.volume * faded(v, 0)));
      if (v.clip.duck) duck = Math.min(duck, duckAt(seconds, from, until, v.clip.duckLevel));
    }
    for (const m of this.music) m.audio.volume = Math.max(0, Math.min(1, m.clip.volume * faded(m, MUSIC_FADE_SECONDS) * duck));
  }

  /** While playing: start each sound clip when the position reaches it, stop it at its end. */
  private runSounds(seconds: number): void {
    for (const sound of this.sounds()) {
      const { clip, audio } = sound;
      const { from, until } = this.span(sound);
      const inside = seconds >= from && seconds < until;
      if (inside && audio.paused) {
        const at = musicFileTime(clip, seconds, fileSeconds(audio, clip));
        if (Math.abs(audio.currentTime - at) > 0.05) audio.currentTime = at;
        void audio.play().catch(() => undefined);
      } else if (!inside && !audio.paused) audio.pause();
    }
  }

  /** Move the music and the voice-over to the position; outside their time they stay silent. */
  private seekSounds(seconds: number): void {
    for (const sound of this.sounds()) {
      const { from, until } = this.span(sound);
      if (seconds >= from && seconds < until) sound.audio.currentTime = musicFileTime(sound.clip, seconds, fileSeconds(sound.audio, sound.clip));
      else sound.audio.pause();
    }
  }
}

/** Length of a sound clip's file: as the player knows it once loaded, else as stored. */
const fileSeconds = (audio: HTMLAudioElement, clip: { duration: number }) => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : clip.duration);
