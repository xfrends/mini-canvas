/**
 * A shared design as a video that plays in the browser (scripts/player.ts), for people who are not
 * signed in: what the page gets to know of the design, and which files it may fetch.
 *
 * Files in a design are addresses under /api/, which need a sign-in. Behind a share link they are
 * /s/<token>/files/<kind>/<name> instead, and only the files the design uses are served there.
 */
import type { CanvasState } from './canvas.ts';
import { readTranscript } from './transcribe.ts';

/**
 * Is this a design to play, rather than slides to go through? A slide deck may have a transition or a
 * length on its slides (a presentation that was imported has), so those alone do not make it a video. Nor does the size of one: a single still picture is a thumbnail.
 */
export function playsAsVideo(state: CanvasState): boolean {
  return (
    ((state.preset === 'youtube' || state.preset === 'ig-reels') && state.slides.length > 1) ||
    state.music.length > 0 ||
    state.voice.length > 0 ||
    state.captions !== null ||
    state.slides.some(
      (slide) =>
        slide.transition === 'morph' ||
        slide.camera.length > 0 ||
        slide.elements.some((el) => (el.type === 'video' && el.video) || (el.animIn ?? 'none') !== 'none' || (el.animEnd ?? 0) > 0 || (el.keyframes?.length ?? 0) > 0),
    )
  );
}

const FILE_RE = /^\/api\/(uploads|videos|audio)\/([a-z0-9]+\.[a-z0-9]+)$/;

/** Every file the design shows or plays, as "<kind>/<name>". */
export function filesOf(state: CanvasState): Set<string> {
  const all = [...state.slides.flatMap((slide) => slide.elements.flatMap((el) => [el.src, el.video])), ...state.music.map((m) => m.src), ...state.voice.map((v) => v.src)];
  return new Set(all.flatMap((src) => {
    const match = FILE_RE.exec(src ?? '');
    return match ? [`${match[1]}/${match[2]}`] : [];
  }));
}

export interface SharedVideo {
  state: CanvasState;
  /** The words said in each clip and sound, by its address; only with subtitles. */
  words: Record<string, { text: string; start: number; end: number }[]>;
}

/** What the player needs, with the addresses under `base` (/s/<token>); names of files and the design system stay here. */
export async function sharedVideo(state: CanvasState, base: string): Promise<SharedVideo> {
  const at = (src: string) => (FILE_RE.test(src) ? src.replace(/^\/api\//, `${base}/files/`) : '');
  const words: SharedVideo['words'] = {};
  if (state.captions) {
    const spoken = new Set([...state.slides.flatMap((slide) => slide.elements.map((el) => (el.type === 'video' ? el.video : ''))), ...state.voice.map((v) => v.src)]);
    spoken.delete('');
    await Promise.all([...spoken].map(async (src) => {
      const transcript = await readTranscript(src);
      if (transcript) words[at(src)] = transcript.words;
    }));
  }
  return {
    state: {
      ...state,
      activeSlide: 1,
      designSystem: null,
      slides: state.slides.map((slide) => ({ ...slide, elements: slide.elements.map((el) => ({ ...el, src: at(el.src ?? ''), video: at(el.video ?? '') })) })),
      music: state.music.map((m) => ({ ...m, name: '', src: at(m.src) })),
      voice: state.voice.map((v) => ({ ...v, name: '', src: at(v.src) })),
    },
    words,
  };
}
