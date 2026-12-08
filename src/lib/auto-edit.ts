/**
 * Automatic cutting of a talking clip: where the speaker pauses, the pause is dropped.
 * The pauses come from the clip's transcript (lib/transcribe.ts, lib/speech.ts).
 */
import { CanvasError, MAX_SLIDES, cutClip, readCanvas } from './canvas.ts';
import { DEFAULT_PAUSE_SECONDS, speechSegments, type Segment } from './speech.ts';
import { readTranscript } from './transcribe.ts';
import { videoInfo } from './videos.ts';

/**
 * Cut the clip of a video element into scenes at the speaker's pauses (or at the given
 * `segments`). Needs the clip's transcript unless segments are given.
 */
export async function cutClipElement(
  elementId: string,
  options: { segments?: { start: number; end: number }[]; pause?: number; fill?: boolean } = {},
): Promise<Awaited<ReturnType<typeof cutClip>> & { segments: Segment[] }> {
  const canvas = await readCanvas();
  const scene = canvas.slides.find((s) => s.elements.some((e) => e.id === elementId));
  const clip = scene?.elements.find((e) => e.id === elementId);
  if (!scene || !clip || clip.type !== 'video' || !clip.video) throw new CanvasError(`Element "${elementId}" is not a video clip.`);
  const transcript = await readTranscript(clip.video);
  const info = await videoInfo(clip.video);
  const clipSeconds = info?.duration ?? Infinity;

  let segments: Segment[];
  if (options.segments) {
    const words = transcript?.words ?? [];
    segments = options.segments.map((s) => ({
      start: Math.max(0, s.start),
      end: Math.min(clipSeconds, s.end),
      text: words.filter((w) => (w.start + w.end) / 2 >= s.start && (w.start + w.end) / 2 < s.end).map((w) => w.text).join(' '),
    }));
  } else {
    if (!transcript) throw new CanvasError('This clip has no transcript yet. Transcribe it first.');
    if (transcript.words.length === 0) throw new CanvasError('No speech was found in this clip, so there is nothing to cut by.');
    // Room for the other slides of the design.
    const limit = MAX_SLIDES - (canvas.slides.length - 1);
    // Only the part of the clip this scene plays is cut (the scene may itself be a cut of the clip).
    const from = clip.trimStart;
    const until = Math.min(clipSeconds, from + scene.duration);
    const inScene = (pause: number) =>
      speechSegments(transcript.words, transcript.silences, clipSeconds, pause)
        .filter((s) => s.end > from + 0.05 && s.start < until - 0.05)
        .map((s) => ({ ...s, start: Math.max(from, s.start), end: Math.min(until, s.end) }));
    let pause = options.pause ?? DEFAULT_PAUSE_SECONDS;
    segments = inScene(pause);
    // More scenes than a design may have: only the longer pauses are cut, until it fits.
    while (segments.length > limit && pause < 30) segments = inScene((pause *= 1.25));
    if (segments.length === 0) throw new CanvasError('Nobody speaks in the part of the clip this scene plays.');
    if (segments.length === 1 && segments[0]!.start - from < 0.3 && until - segments[0]!.end < 0.3) {
      throw new CanvasError('There is no pause long enough to cut in this scene.');
    }
  }
  const result = await cutClip(elementId, segments, options.fill);
  return { ...result, segments };
}
