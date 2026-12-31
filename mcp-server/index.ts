/**
 * MCP server "canvas" (stdio transport).
 *
 * Run by the agent CLI with the arguments made in lib/agents.ts, or by hand with mcp.json. It works
 * on one design: every tool reads/writes data/canvases/<design id>.json; the browser polls the
 * same file via GET /api/canvas.
 *
 * Note: stdout is used for the MCP protocol — logs may only go to stderr.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  CanvasError,
  MAX_SCENE_SECONDS,
  MAX_SLIDES,
  MIN_SCENE_SECONDS,
  PRESETS,
  addElement,
  addSlide,
  clearCanvas,
  deleteElement,
  deleteSlide,
  insertSlides,
  moveSlide,
  elementInputSchema,
  elementPatchSchema,
  presetSchema,
  readCanvas,
  setActiveSlide,
  captionsSchema,
  musicSchema,
  voiceSchema,
  newMusicId,
  cameraSchema,
  type CameraKey,
  setCanvasSize,
  setMusic,
  setVoice,
  splitElement,
  splitScene,
  moveElement,
  reorderElement,
  setCaptions,
  setScene,
  slideNumberSchema,
  transitionSchema,
  updateElement,
  effectSchema,
  type CanvasElement,
  type Effect,
  type Transition,
} from '../src/lib/canvas.ts';
import { musicSpan } from '../src/scripts/audio-mix.ts';
import type { Word } from '../src/scripts/captions.ts';
import { MAIN_USER, useDesign } from '../src/lib/context.ts';
import { getEverything } from '../src/lib/designs.ts';
import { dataPath } from '../src/lib/store.ts';
import { cutClipElement } from '../src/lib/auto-edit.ts';
import { phrasesOf } from '../src/scripts/captions.ts';
import { readTranscript, startTranscript, transcriptStatus, writeTranscript } from '../src/lib/transcribe.ts';
import { VideoError, videoFileOf, videoInfo } from '../src/lib/videos.ts';
import { frameTimes, sampleFrames, sceneCuts } from '../src/lib/watch.ts';
import { listLibrary, placeUpload } from '../src/lib/library.ts';
import { MOOD_IDS, generateEffects, generateMusic, generateMusicApi, readMusicSettings } from '../src/lib/music.ts';
import { ImageError, drawSvg, importImage, searchStock, stockProviders } from '../src/lib/images.ts';
import { shownSlide } from '../src/scripts/morph.ts';
import { BACKDROP_FROM, EFFECT_ROLES, MAX_CLICKS, addCursor, addEffect, removeEffect, type BackdropFrom, type EffectRole } from '../src/lib/effects.ts';
import { isVideoDesign, lintSlide, squeezeProblem, unfinishedSlide } from '../src/lib/lint.ts';
import { renderSlideAtPng, renderSlidePng } from '../src/lib/render-png.ts';
import { ownTemplatesFor } from '../src/lib/own-templates.ts';
import { templatesFor } from '../src/lib/templates.ts';

// Data folder: the `--data-dir <path>` argument (used by the web server when running an agent
// that does not pass environment variables through), then env, then this file's location (not cwd).
const dataDirArg = process.argv.indexOf('--data-dir');
if (dataDirArg !== -1 && process.argv[dataDirArg + 1]) {
  process.env.CANVAS_DATA_DIR = path.resolve(process.argv[dataDirArg + 1]!);
}
process.env.CANVAS_DATA_DIR ??= path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../data',
);

// The design to work on: `--design <id>`, or `--design-file <file with the id>` (read again for every
// call). Without either (the server started by hand): the one the main user has open.
function argument(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
}
const designArg = argument('--design');
const designFile = argument('--design-file');
if (!designArg && !designFile) await getEverything(); // makes the first design if there is none yet
useDesign(() => {
  if (designArg) return designArg;
  if (designFile) return readFileSync(designFile, 'utf8').trim();
  return (JSON.parse(readFileSync(dataPath('designs.json'), 'utf8')) as { active?: Record<string, string> }).active?.[MAIN_USER];
}, argument('--user')); // whose templates list_templates shows

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type ToolResult = { content: Content[]; isError?: boolean };

const ok = (value: unknown): ToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
});

/** Wrap a handler: domain errors are returned as a tool result (isError), not a crash. */
function handle<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A): Promise<ToolResult> => {
    try {
      return ok(await fn(args));
    } catch (err) {
      const message =
        err instanceof CanvasError || err instanceof ImageError || err instanceof VideoError ? err.message : `Internal error: ${String(err)}`;
      return { content: [{ type: 'text', text: message }], isError: true };
    }
  };
}

const presetList = Object.entries(PRESETS)
  .map(([id, p]) => `"${id}" = ${p.width}x${p.height} (${p.label})`)
  .join(', ');

const server = new McpServer({ name: 'canvas', version: '1.0.0' });

const slideParam = slideNumberSchema
  .optional()
  .describe('Slide number (starting at 1). Leave empty for the active slide.');

/** Every optional element field with its default, to leave unchanged fields out of get_canvas. */
const ELEMENT_DEFAULTS = elementInputSchema.parse({ type: 'rect', x: 0, y: 0, width: 1, height: 1 }) as Record<string, unknown>;
/** Always shown, whatever their value. */
const ELEMENT_ALWAYS = new Set(['id', 'type', 'x', 'y', 'width', 'height', 'fill']);

/** An element without the fields that still have their default: a long video stays readable in one answer. */
function briefElement(el: CanvasElement): Record<string, unknown> {
  const { id, ...rest } = el;
  const out: Record<string, unknown> = { id };
  for (const [key, value] of Object.entries(rest)) {
    if (ELEMENT_ALWAYS.has(key) || JSON.stringify(value) !== JSON.stringify(ELEMENT_DEFAULTS[key])) out[key] = value;
  }
  return out;
}

server.registerTool(
  'get_canvas',
  {
    description:
      'Get the current canvas state: preset, width, height, activeSlide, slideCount, every slide ' +
      'with its elements (plus its video timing: duration in seconds and transition), and the designSystem (color palette, typeface, style notes) that you MUST follow. 1 slide = a single image; more than 1 = a carousel. ' +
      'An element lists only the fields that differ from their default (see add_element for the defaults), one element per line. ' +
      'Call this first before changing anything.',
    inputSchema: {},
  },
  async (): Promise<ToolResult> => {
    try {
      const c = await readCanvas();
      const head = {
        preset: c.preset,
        width: c.width,
        height: c.height,
        activeSlide: c.activeSlide,
        slideCount: c.slides.length,
        music: c.music.map((m, i) => ({ clip: i + 1, name: m.name, src: m.src, volume: m.volume, startsAt: m.start, fromSecondOfFile: m.offset, seconds: m.length || 'to the end', fileSeconds: m.duration, loop: m.loop })),
        voiceOver: c.voice.map((v, i) => ({ clip: i + 1, name: v.name, src: v.src, volume: v.volume, startsAt: v.start, fromSecondOfFile: v.offset, seconds: v.length || 'to the end of its file', fileSeconds: v.duration, lowersMusic: v.duck })),
        captions: c.captions,
        designSystem: c.designSystem,
      };
      // Written by hand so each element takes one line: valid JSON, a fraction of the indented size.
      const slides = c.slides.map((s, i) => {
        const scene = JSON.stringify({ slide: i + 1, duration: s.duration, transition: s.transition, ...(s.camera.length > 0 ? { camera: s.camera } : {}) });
        const elements = s.elements.map((el) => `      ${JSON.stringify(briefElement(el))}`).join(',\n');
        return `    ${scene.slice(0, -1)},"elements":[${elements ? `\n${elements}\n    ` : ''}]}`;
      });
      const text = `${JSON.stringify(head, null, 2).slice(0, -2)},\n  "slides": [\n${slides.join(',\n')}\n  ]\n}`;
      return { content: [{ type: 'text', text }] };
    } catch (err) {
      const message = err instanceof CanvasError ? err.message : `Internal error: ${String(err)}`;
      return { content: [{ type: 'text', text: message }], isError: true };
    }
  },
);

/** Fields that change whether a text fits its box. */
const TEXT_FIT_FIELDS = ['text', 'width', 'height', 'fontFamily', 'bold', 'italic', 'uppercase'] as const;

/**
 * Harness: text wider than its box is drawn squeezed, which looks broken, and the agent cannot
 * see that. So such text is refused up front, with the numbers needed to fix it.
 */
async function refuseSqueezedText(el: CanvasElement): Promise<void> {
  if (el.type !== 'text') return;
  const problem = await squeezeProblem(el, (await readCanvas()).width);
  if (problem) throw new CanvasError(`Not applied. ${problem}`);
}

const addShape = { ...elementInputSchema.shape, slide: slideParam };
const addSchema = z.object(addShape);

server.registerTool(
  'add_element',
  {
    description:
      'Add an element to a slide (default: the active slide). Types: rect, circle, triangle, polygon, text, line, arrow, ' +
      'table, chart, node, connector, image, video. x,y is the top-left corner of the bounding box. ' +
      'text: font size = height / number of lines x 0.8 (divided by lineSpacing); text that would not fit the box width is rejected with the ' +
      'numbers to fix it (a line needs roughly 0.55 x font size per character, more for bold or uppercase). ' +
      'line/arrow: use direction + strokeWidth. ' +
      'table: set cells (first row = header). chart: set chartType + data. ' +
      'node: a single flowchart/network item (kind + text). connector: a line from element "from" to "to" (element ids on the ' +
      'same slide; its box can be anything, e.g. x=0,y=0,width=1,height=1, because its position follows those two elements). ' +
      'image: needs the src of an image in the uploads: one the user uploaded (see list_uploads) or one ' +
      'returned by import_image / draw_svg; keep its width:height ratio. ' +
      'video: a clip the user uploaded (see list_uploads): src = its poster, video = its clip path, box in the clip\'s ' +
      'width:height ratio; then set the slide\'s duration to the clip\'s length with set_scene. ' +
      'Optional styles: opacity, radius (rect), fontFamily/bold/italic/underline/strike/uppercase/align (text). ' +
      'An element is rejected if its box extends past the canvas bounds. Elements added later sit on top.',
    inputSchema: addShape,
  },
  handle(async ({ slide, ...input }: z.infer<typeof addSchema>) => {
    await refuseSqueezedText({ ...input, id: 'new' });
    const result = await addElement(input, slide);
    return { added: result.element, slide: result.slide };
  }),
);

// Every field except id is optional (the patch schema has no defaults, so old values are not overwritten).
const updateShape = {
  id: z.string().min(1).describe('id of the element to change (unique across all slides)'),
  ...elementPatchSchema.shape,
};
const updateSchema = z.object(updateShape);

server.registerTool(
  'update_element',
  {
    description:
      'Change some fields of an element by id (on any slide). Fields that are not sent ' +
      'stay unchanged. Rejected if the end result extends past the canvas bounds, or if text would no longer fit its box.',
    inputSchema: updateShape,
  },
  handle(async ({ id, ...patch }: z.infer<typeof updateSchema>) => {
    // Only when this change affects how the text fits: moving or recoloring old text is never blocked.
    if (TEXT_FIT_FIELDS.some((field) => patch[field] !== undefined)) {
      const current = (await readCanvas()).slides.flatMap((s) => s.elements).find((el) => el.id === id);
      const defined = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
      if (current) await refuseSqueezedText({ ...current, ...defined });
    }
    const result = await updateElement(id, patch);
    return { updated: result.element, slide: result.slide };
  }),
);

server.registerTool(
  'delete_element',
  {
    description: 'Delete one element by id (on any slide). Connectors attached to it are deleted too.',
    inputSchema: { id: z.string().min(1).describe('id of the element to delete') },
  },
  handle(async ({ id }: { id: string }) => ({ deleted: id, ...(await deleteElement(id)) })),
);

server.registerTool(
  'clear_canvas',
  {
    description:
      'Clear the canvas; the preset/size stays unchanged. With "slide": only that slide\'s elements are deleted. ' +
      'Without "slide": start over, every slide is deleted and one empty slide remains.',
    inputSchema: {
      slide: slideNumberSchema
        .optional()
        .describe('Number of the slide to clear. Leave empty to reset the whole canvas to 1 empty slide.'),
    },
  },
  handle(async ({ slide }: { slide?: number }) => clearCanvas(slide)),
);

server.registerTool(
  'add_slide',
  {
    description:
      `Add a new slide at the end (for carousels, maximum ${MAX_SLIDES} slides) and make it the active slide. ` +
      'With "copy_from" + "keep", only the listed elements of that slide are copied (new ids): use it to carry over the ' +
      'shared frame (background, brand mark, footer, page marker) and then compose the new slide with its own layout. ' +
      '"copy_from" without "keep" clones the whole slide, which gives every slide the same layout: do that only for a ' +
      'deliberate repeat. The copied elements are returned so they can be updated right away. Work one slide at a time: this is refused ' +
      'while an existing slide is still empty, still an unchanged copy of another slide, or (the newest slide) still has ' +
      'check_slide errors. Finish and check the current slide first, then add the next.',
    inputSchema: {
      copy_from: slideNumberSchema.optional().describe('Number of the slide whose elements are copied (optional)'),
      keep: z
        .array(z.string().min(1))
        .max(50)
        .optional()
        .describe('With copy_from: ids of the only elements to copy (the shared frame). Omit to copy everything.'),
    },
  },
  handle(async ({ copy_from, keep }: { copy_from?: number; keep?: string[] }) => {
    // Harness: no batch of slides up front; each slide is finished before the next one exists.
    const unfinished = await unfinishedSlide(await readCanvas());
    if (unfinished) {
      throw new CanvasError(
        `Not added: ${unfinished.replace(/\.$/, '')}. Build one slide at a time: finish that slide and get a clean check_slide, then call add_slide.`,
      );
    }
    return addSlide(copy_from, copy_from === undefined ? undefined : keep);
  }),
);

/** The words, cells and figures of an element: what has to be changed on a template's slide. */
const contentOf = (el: CanvasElement) => ({
  id: el.id,
  type: el.type,
  ...(el.text ? { text: el.text } : {}),
  ...(el.type === 'table' ? { cells: el.cells } : {}),
  ...(el.type === 'chart' ? { data: el.data } : {}),
  ...(el.type === 'image' ? { src: el.src } : {}),
  ...(el.type === 'text' ? { width: el.width, height: el.height } : {}),
});

server.registerTool(
  'list_templates',
  {
    description:
      'List the templates: ready-made slides that are laid out for this canvas in its design system. `own: true` = the user made it ' +
      'from one of their designs. Each comes with its slides and what is written on them. Put one on the canvas with use_template.',
    inputSchema: {},
  },
  handle(async () => {
    const canvas = await readCanvas();
    const brief = (own: boolean) => ({ id, name, about, slides }: ReturnType<typeof templatesFor>[number]) => ({
      template: id,
      name,
      own,
      about,
      slides: slides.map((slide, i) => ({ slide: i + 1, says: slide.elements.flatMap((el) => (el.text ? [el.text.replace(/\n/g, ' ')] : el.type === 'table' || el.type === 'chart' ? [`(${el.type})`] : [])).join(' | ') })),
    });
    return { templates: [...(await ownTemplatesFor(canvas)).map(brief(true)), ...templatesFor(canvas).map(brief(false))] };
  }),
);

server.registerTool(
  'use_template',
  {
    description:
      'Add the slides of a template (see list_templates) after the active slide; an empty active slide is replaced. Without `slide` all of ' +
      'them, with `slide` only that one. Returns every new slide with the ids and contents of its elements. The words and figures are ' +
      'examples: replace ALL of them with update_element (break lines with "\\n" to fit the box), delete slides that are not needed, then run check_slide on each.',
    inputSchema: {
      template: z.string().min(1).max(40).describe('The `template` id from list_templates'),
      slide: slideNumberSchema.optional().describe('Only this slide of the template (starting at 1)'),
    },
  },
  handle(async ({ template, slide }: { template: string; slide?: number }) => {
    const canvas = await readCanvas();
    const found = [...(await ownTemplatesFor(canvas)), ...templatesFor(canvas)].find((t) => t.id === template);
    if (!found) throw new CanvasError(`There is no template "${template}". Call list_templates for the ids.`);
    const slides = slide === undefined ? found.slides : found.slides.slice(slide - 1, slide);
    if (slides.length === 0) throw new CanvasError(`Template "${template}" has ${found.slides.length} slides.`);
    const { first, count } = await insertSlides(slides);
    const now = await readCanvas();
    return {
      slideCount: now.slides.length,
      added: now.slides.slice(first - 1, first - 1 + count).map((added, i) => ({ slide: first + i, elements: added.elements.map(contentOf).filter((el) => Object.keys(el).length > 2) })),
    };
  }),
);

server.registerTool(
  'delete_slide',
  {
    description:
      'Delete one slide along with its elements; the slides after it are renumbered. The last remaining slide cannot be deleted.',
    inputSchema: { slide: slideNumberSchema.describe('Number of the slide to delete (starting at 1)') },
  },
  handle(async ({ slide }: { slide: number }) => deleteSlide(slide)),
);

server.registerTool(
  'move_slide',
  {
    description: 'Change the order of the slides: slide `slide` becomes slide `to`, and the slides in between shift by one.',
    inputSchema: {
      slide: slideNumberSchema.describe('Number of the slide to move (starting at 1)'),
      to: slideNumberSchema.describe('The number it gets'),
    },
  },
  handle(async ({ slide, to }: { slide: number; to: number }) => moveSlide(slide, to)),
);

server.registerTool(
  'select_slide',
  {
    description:
      'Make a slide the active slide: it is shown to the user and becomes the default target of add_element.',
    inputSchema: { slide: slideNumberSchema.describe('Slide number (starting at 1)') },
  },
  handle(async ({ slide }: { slide: number }) => setActiveSlide(slide)),
);

server.registerTool(
  'set_scene',
  {
    description:
      'Video timing of one slide. The design can be downloaded as a video in which every slide is a scene: ' +
      '`duration` is how many seconds the slide stays on screen (default 4), `transition` is how it comes in from the ' +
      'previous slide ("none" = cut, "fade", "slide", "morph"; ignored on slide 1). With "morph" the two slides are one picture that rearranges itself: ' +
      'an element with the same `match` name on both slides (set it with update_element) travels, resizes and changes color from its old place to its new one, ' +
      'what is identical stays, and the rest fades. Give a slide enough time to be read: about ' +
      '1 second per 3 words, at least 2 seconds. A slide with a video clip should last as long as the part of the clip to show. ' +
      '`camera` moves the view during the slide: keyframes [{ t, zoom, x, y, ease }] with t in seconds of the slide, zoom 1 = the ' +
      'whole slide (2 = twice as close, max 8) and (x, y) the point of the slide at the center of the picture as shares of its ' +
      'width and height (0.5, 0.5 = the middle). The camera glides from one keyframe to the next and rests on the whole slide ' +
      'before the first; a value left out keeps the one before. E.g. [{"t":1},{"t":1.8,"zoom":2.5,"x":0.3,"y":0.6}] holds the ' +
      'whole slide for 1 s, then pushes in on a point left of center. `camera: []` removes it. Elements with `pinned: true` are not moved.',
    inputSchema: {
      slide: slideParam,
      duration: z.number().min(MIN_SCENE_SECONDS).max(MAX_SCENE_SECONDS).optional().describe('Seconds on screen'),
      transition: transitionSchema.optional().describe('How the slide comes in: none, fade, slide, or morph'),
      camera: cameraSchema.optional().describe('Camera keyframes of the slide; [] = no camera'),
    },
  },
  handle(async ({ slide, duration, transition, camera }: { slide?: number; duration?: number; transition?: Transition; camera?: CameraKey[] }) =>
    setScene(slide ?? (await readCanvas()).activeSlide, { duration, transition, camera }),
  ),
);

/** Wait for a clip's transcript, but not longer than a tool call may take. */
async function waitForTranscript(video: string, seconds: number) {
  if (!(await readTranscript(video))) await startTranscript(video);
  for (let waited = 0; ; waited++) {
    const status = await transcriptStatus(video, true);
    if (status.status !== 'running' || waited >= seconds) return status;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

const r2 = (n: number) => Math.round(n * 100) / 100;

server.registerTool(
  'get_transcript',
  {
    description:
      'What is said in the video clip(s) of a slide, with times: use it to cut a raw clip, to time text and pictures to ' +
      'the speech, and to pick the words worth emphasizing. Returns, per clip, `phrases` ([start, end, text]) and `words` ' +
      '([start, text]) with times in seconds OF THE SLIDE (0 = the moment the slide starts), limited to the part of the ' +
      'clip the slide plays; `clipTime` = slide time + `trimStart`. The first call for a clip transcribes it, which can take ' +
      'a few minutes: if the result says `status: "running"`, call the tool again until it is "done". ' +
      'With `whole: true` you get the whole clip in clip times instead (before cutting it). ' +
      'With `voiceOver: true` you get the voice-over instead: `phrases` and `words` in seconds OF THE VIDEO, and `slides` with ' +
      'the second each slide starts at, so you can time scenes, keyframes and the camera to what is said.',
    inputSchema: {
      slide: slideParam,
      whole: z.boolean().optional().describe('true = the whole clip, in clip times (not only the part this slide plays)'),
      voiceOver: z.boolean().optional().describe('true = the transcript of the voice-over, in video times'),
    },
  },
  handle(async ({ slide, whole, voiceOver }: { slide?: number; whole?: boolean; voiceOver?: boolean }) => {
    const c = await readCanvas();
    if (voiceOver) {
      if (c.voice.length === 0) throw new CanvasError('This video has no voice-over. The user adds one in the Sound tab.');
      // Every clip of the voice-over gives the words of its own part of its file, at its second of the video.
      const words: Word[] = [];
      let language = '';
      for (const v of c.voice) {
        const status = await waitForTranscript(v.src, 45);
        if (status.status !== 'done' || !status.transcript) {
          return { voiceOver: { status: status.status, progress: Math.round(status.progress * 100) + '%', error: status.error } };
        }
        language ||= status.transcript.language;
        const until = v.length > 0 ? v.offset + v.length : Infinity;
        const shift = v.start - v.offset;
        for (const w of status.transcript.words) {
          const middle = (w.start + w.end) / 2;
          if (middle >= v.offset && middle < until) words.push({ ...w, start: w.start + shift, end: w.end + shift });
        }
      }
      words.sort((a, b) => a.start - b.start);
      let start = 0;
      const slides = c.slides.map((s, i) => {
        const row = { slide: i + 1, startsAt: r2(start), duration: s.duration };
        start += s.duration;
        return row;
      });
      return {
        voiceOver: {
          status: 'done',
          language,
          times: 'video',
          phrases: phrasesOf(words, 12).map((p) => [r2(p.start), r2(p.end), p.text]),
          words: words.map((w) => [r2(w.start), w.text]),
        },
        slides,
      };
    }
    const number = slide ?? c.activeSlide;
    const target = c.slides[number - 1];
    if (!target) throw new CanvasError(`Slide ${number} does not exist.`);
    const clips = target.elements.filter((e) => e.type === 'video' && e.video);
    if (clips.length === 0) throw new CanvasError(`Slide ${number} has no video clip.`);
    const out = [];
    for (const clip of clips) {
      const status = await waitForTranscript(clip.video, 45);
      const info = await videoInfo(clip.video);
      const base = { elementId: clip.id, trimStart: clip.trimStart, slideDuration: target.duration, clipDuration: info?.duration };
      if (status.status !== 'done' || !status.transcript) {
        out.push({ ...base, status: status.status, progress: Math.round(status.progress * 100) + '%', error: status.error });
        continue;
      }
      const from = whole ? 0 : clip.trimStart;
      const until = whole ? Infinity : clip.trimStart + target.duration;
      const words = status.transcript.words.filter((w) => (w.start + w.end) / 2 >= from && (w.start + w.end) / 2 < until);
      out.push({
        ...base,
        status: 'done',
        language: status.transcript.language,
        times: whole ? 'clip' : 'slide',
        phrases: phrasesOf(words, 12).map((p) => [r2(p.start - from), r2(p.end - from), p.text]),
        words: words.map((w) => [r2(w.start - from), w.text]),
      });
    }
    return { slide: number, clips: out };
  }),
);

server.registerTool(
  'cut_clip',
  {
    description:
      'Cut a raw video clip into scenes: the slide holding the clip is replaced by one slide per segment, each playing ' +
      'that part of the clip (other elements of the slide are repeated on each). Without `segments` the clip is cut at ' +
      'the pauses of the speaker (silences are dropped). With `segments` (clip times from get_transcript whole:true) you ' +
      'choose exactly what stays: use it to drop false starts, repeated takes and filler, keeping about 0.1 s before the ' +
      'first and 0.2 s after the last word of each segment. Returns the new slides with what is said in each. ' +
      `At most ${MAX_SLIDES} slides in a design.`,
    inputSchema: {
      elementId: z.string().describe('id of the video element (see get_canvas)'),
      segments: z
        .array(z.object({ start: z.number().min(0), end: z.number().positive() }))
        .max(MAX_SLIDES)
        .optional()
        .describe('Parts of the clip to keep, in clip seconds, in order. Leave empty to cut at pauses.'),
      pause: z.number().min(0.2).max(5).optional().describe('Without segments: silences at least this long are cut out (default 0.6)'),
      fill: z.boolean().optional().describe('true = also make the clip cover the whole canvas (cropped like an image)'),
    },
  },
  handle(async ({ elementId, segments, pause, fill }: { elementId: string; segments?: { start: number; end: number }[]; pause?: number; fill?: boolean }) => {
    const result = await cutClipElement(elementId, { segments, pause, fill });
    return {
      slideCount: result.slideCount,
      scenes: result.scenes.map((scene, i) => ({ ...scene, text: result.segments[i]?.text ?? '' })),
    };
  }),
);

server.registerTool(
  'split_at',
  {
    description:
      'Split at a moment of a slide (a scene of the video). With `elementId` of an ordinary element: that element leaves at ' +
      'second `at` and a copy takes over from there, so the two parts can differ (returns both ids). Without `elementId`, or ' +
      'with the id of a video clip: the slide itself is split in two at second `at`; a new slide right after it gets the rest, ' +
      'its clip goes on where the first part stopped, and times, keyframes and the camera are carried over, so the video plays ' +
      `as before. Use it to cut a clip at an exact second, or to give one part of a scene its own transition, camera or length. ` +
      `Both parts of a split slide must be at least ${MIN_SCENE_SECONDS} s long. To cut a clip by what is said, use cut_clip instead.`,
    inputSchema: {
      at: z.number().positive().max(MAX_SCENE_SECONDS).describe('Second of the slide at which to split'),
      slide: slideParam,
      elementId: z.string().optional().describe('An element to split instead of the slide (see get_canvas)'),
    },
  },
  handle(async ({ at, slide, elementId }: { at: number; slide?: number; elementId?: string }) => {
    const c = await readCanvas();
    const found = elementId ? c.slides.flatMap((s, i) => s.elements.map((el) => ({ el, number: i + 1 }))).find((f) => f.el.id === elementId) : undefined;
    if (elementId && !found) throw new CanvasError(`Element with id "${elementId}" not found.`);
    if (found && !(found.el.type === 'video' && found.el.video)) return { split: 'element', ...(await splitElement(found.el.id, at)) };
    const result = await splitScene(found?.number ?? slide, at);
    const after = await readCanvas();
    return {
      split: 'slide',
      slideCount: result.slideCount,
      first: { slide: result.slide - 1, duration: after.slides[result.slide - 2]?.duration },
      second: { slide: result.slide, duration: after.slides[result.slide - 1]?.duration, elementIds: after.slides[result.slide - 1]?.elements.map((el) => el.id) },
    };
  }),
);

server.registerTool(
  'restack_element',
  {
    description:
      'Change which elements are in front: `to` = "front" (above everything on its slide), "back" (behind everything, ' +
      'e.g. a new background), "forward" or "backward" (one step). Elements added later are in front by default; use this ' +
      'instead of deleting and re-adding. Returns the ids of the slide\'s elements from back to front.',
    inputSchema: {
      elementId: z.string().describe('id of the element (see get_canvas)'),
      to: z.enum(['front', 'back', 'forward', 'backward']),
    },
  },
  handle(async ({ elementId, to }: { elementId: string; to: 'front' | 'back' | 'forward' | 'backward' }) => {
    const { slide } = to === 'forward' || to === 'backward' ? await reorderElement(elementId, to) : await moveElement(elementId, to === 'front' ? Number.MAX_SAFE_INTEGER : 0);
    const c = await readCanvas();
    return { slide, backToFront: c.slides[slide - 1]!.elements.map((el) => el.id) };
  }),
);

server.registerTool(
  'make_music',
  {
    description:
      'Make background music for the video on this computer and put it on the music track, with sound effects for what moves ' +
      'as a second clip there. The music is composed and synthesized here, exactly as long as the video is now; its parts ' +
      '(intro, build, drop, break, outro) begin on the changes of scene, and the drop goes to the scene with a camera punch-in ' +
      'if there is one. The effects follow the canvas: a whoosh under a change of scene, a pop for "pop", a click where a cursor ' +
      'is pressed (scale keyframes down and up), ticks under "words", an impact on a punch-in. `mood`: "motion" (the music IS the movement: no beat of its own; every entrance, slide, zoom, word, ' +
      'click and change of scene is played as notes that rise, fall and pan as it does. The first choice for an animated ' +
      'video; `bpm` and `sfx` do not apply), "calm" (soft, no drums), ' +
      '"upbeat" (a beat that moves), "corporate" (light and steady), "cinematic" (slow and deep), "product" (minimal and techy, ' +
      'deep bass: app and launch films), "lofi" (warm, laid-back), "house" (a steady club beat), "trap" (heavy bass, fast hats). ' +
      'Call it again for another tune, or with the `seed` of an earlier answer for that tune again. Make it AFTER the scenes ' +
      'and animations are final: when they change afterwards, make it again. Use it when the user asks for music and has no ' +
      'sound file of their own for it; it replaces everything on the music track.',
    inputSchema: {
      mood: z.enum(MOOD_IDS).optional().describe("Default: the mood chosen in the user's settings"),
      energy: z.number().min(0).max(1).optional().describe('How full and driving it is: 0.2 = held back, 0.5 = default, 0.9 = as big as it gets'),
      bpm: z.number().min(50).max(180).optional().describe('Leave it out: the tempo is then chosen to fit the scenes'),
      seed: z.number().int().min(0).max(2 ** 31).optional().describe('The same seed on the same video gives the same music'),
      sfx: z.boolean().optional().describe('Sound effects too (default true). false when the user wants music only'),
      engine: z
        .enum(['local', 'api'])
        .optional()
        .describe('Leave it out to use what the user chose in Settings. "local": composed on this computer, free, in time with the scenes. "api": the paid music service of the user\'s settings (real-sounding, costs the user money, follows the scenes roughly at best; energy, bpm and seed do not apply to it). Give it only when the user asks for one of the two by name'),
      volume: z.number().min(0).max(1).optional().describe("Default: the volume of the music now, or the one in the user's settings"),
    },
  },
  handle(async ({ mood: wanted, volume, engine, sfx = true, energy, bpm, seed }: { mood?: (typeof MOOD_IDS)[number]; volume?: number; engine?: 'local' | 'api'; sfx?: boolean; energy?: number; bpm?: number; seed?: number }) => {
    const c = await readCanvas();
    const settings = await readMusicSettings();
    const mood = wanted ?? settings.mood;
    const using = mood === 'motion' ? 'local' : (engine ?? settings.engine);
    const made = using === 'api' && mood !== 'motion' ? { ...(await generateMusicApi(c, mood)), plan: undefined, effects: sfx ? await generateEffects(c, seed) : null } : await generateMusic(c, { mood, seed, energy, bpm, sfx });
    await placeUpload(made.src, 'asset');
    if (made.effects) await placeUpload(made.effects.src, 'asset');
    // A new tune for the whole video takes the place of all the music, keeping how the first clip came in and went out.
    const first = c.music[0];
    const loud = volume ?? first?.volume ?? settings.volume;
    const music = { fadeIn: first?.fadeIn ?? 0, fadeOut: first?.fadeOut ?? 1, src: made.src, name: made.name, duration: made.duration, volume: loud };
    const effects = made.effects && { fadeIn: 0, fadeOut: 0, src: made.effects.src, name: made.effects.name, duration: made.effects.duration, volume: loud };
    await setMusic(effects ? [music, effects] : [music]);
    return {
      music,
      soundEffects: made.effects ? { clip: 2, sounds: made.effects.count } : mood === 'motion' ? 'the music itself is made of the movements' : sfx ? 'none: nothing in the video moves or changes in a way that has a sound' : 'not asked for',
      mood,
      engine: using,
      ...(made.plan ? { ...(made.plan.bpm ? { beatsPerMinute: made.plan.bpm } : {}), seed: made.plan.seed, parts: made.plan.sections.map((s) => ({ ...s, from: Math.round(s.from * 100) / 100, until: Math.round(s.until * 100) / 100 })) } : {}),
    };
  }),
);

type Canvas = Awaited<ReturnType<typeof readCanvas>>;
/** The music or the voice-over after a set_sound call on it (see its description). */
async function changeClips<T extends 'music' | 'voice'>(
  c: Canvas,
  track: T,
  a: { volume?: number; start?: number; loop?: boolean; clip?: number; add?: boolean; offset?: number; length?: number; splitAt?: number; remove?: boolean },
  file: { src: string; name: string; duration: number } | undefined,
  fades: Record<string, unknown>,
): Promise<Canvas[T]> {
  type Clip = Canvas['music'][number] & Canvas['voice'][number];
  const music = [...c[track]] as Clip[];
  const what = track === 'music' ? 'music' : 'voice-over';
  const listed = track === 'music' ? 'music' : 'voiceOver';
  const index = a.clip !== undefined ? a.clip - 1 : -1;
  if (a.clip !== undefined && !music[index]) throw new CanvasError(`There is no ${what} clip ${a.clip}: the video has ${music.length} (see \`${listed}\` in get_canvas).`);
  const timing = {
    ...(a.volume !== undefined ? { volume: a.volume } : {}),
    ...(a.start !== undefined ? { start: a.start } : {}),
    ...(a.offset !== undefined ? { offset: a.offset } : {}),
    ...(a.length !== undefined ? { length: a.length } : {}),
    ...(a.loop !== undefined && track === 'music' ? { loop: a.loop } : {}),
    ...fades,
  };
  const done = (clips: object[]) => clips as Canvas[T];
  if (a.remove) return done(index >= 0 ? music.filter((_, i) => i !== index) : []);
  if (a.splitAt !== undefined) {
    if (index < 0) throw new CanvasError(`Give \`clip\`: the ${what} clip to split.`);
    const clip = music[index]!;
    const total = c.slides.reduce((sum, s) => sum + s.duration, 0);
    const { from, until } = musicSpan(clip, total);
    if (a.splitAt <= from + 0.05 || a.splitAt >= until - 0.05) throw new CanvasError(`The ${what} clip ${a.clip} plays from second ${from.toFixed(2)} to ${until.toFixed(2)}: split it inside that.`);
    const first = a.splitAt - from;
    const offset = clip.offset + first;
    const second = { ...clip, id: newMusicId(), start: a.splitAt, offset: clip.loop && clip.duration > 0 ? offset % clip.duration : offset, length: clip.length > 0 ? Math.max(0.1, clip.length - first) : 0, fadeIn: 0 };
    music.splice(index, 1, { ...clip, length: first, fadeOut: 0 }, second);
    return done(music);
  }
  if (index >= 0) {
    music[index] = { ...music[index]!, ...(file ? { ...file, offset: 0 } : {}), ...timing };
    return done(music);
  }
  if (!file) {
    if (music.length === 0) throw new CanvasError(`This video has no ${what} yet: give \`src\` of a sound file from list_uploads.`);
    if (music.length > 1) throw new CanvasError(`The video has several ${what} clips: give \`clip\` to say which to change.`);
    music[0] = { ...music[0]!, ...timing };
    return done(music);
  }
  const last = music.at(-1);
  const looks = track === 'music' ? { volume: last?.volume ?? 0.8 } : { volume: last?.volume ?? 1, duck: last?.duck ?? true, ...(last ? { duckLevel: last.duckLevel } : {}) };
  const added = (track === 'music' ? musicSchema : voiceSchema).parse({ ...looks, ...file, ...timing });
  return done(a.add ? [...music, added] : [added]);
}

server.registerTool(
  'set_sound',
  {
    description:
      'The sound of the video besides the clips\' own sound: `track` "voice" (the voice-over) or "music" (background music). ' +
      'Both are made of clips like layers: get_canvas lists them in `voiceOver` and `music`, numbered from 1. ' +
      'Give `src` of a sound file from list_uploads to use that file; leave `src` out to change what is there. ' +
      'Both: `volume` 0..1, `fadeIn`/`fadeOut` = seconds it takes to come up and go down at its own start and end. ' +
      '`clip` = which clip to change (number); with `src` and no `clip` the file becomes the only clip of the track, with `add: true` it is added as another clip. ' +
      '`start` = second of the video the clip begins at, `offset` = second of its file it plays from, `length` = seconds it plays (0 = to the end of the video, or of its file), ' +
      '`splitAt` = cut clip `clip` in two at that second of the video (to change, move or remove one part). ' +
      'Music also `loop` = its file again from the start when it ends before the clip. Voice also `lowerMusic` = turn the music down while that clip plays, `musicUnderVoice` = how loud the music stays then (0..1, default 0.3). ' +
      '`remove: true` takes clip `clip`, or the whole track, off the video (the file stays in the uploads). ' +
      'You cannot record a voice; for music without a file use make_music. Change the sound only when the user asks for it.',
    inputSchema: {
      track: z.enum(['music', 'voice']),
      src: z.string().optional().describe('A sound file from list_uploads (its `src`)'),
      volume: z.number().min(0).max(1).optional(),
      start: z.number().min(0).max(36000).optional().describe('Second of the video at which the clip starts'),
      lowerMusic: z.boolean().optional().describe('Voice only: turn the music down while this clip plays'),
      musicUnderVoice: z.number().min(0).max(1).optional().describe('Voice only: how loud the music stays under the voice (0..1, default 0.3)'),
      fadeIn: z.number().min(0).max(10).optional().describe('Seconds it takes to come up (0 = at once)'),
      fadeOut: z.number().min(0).max(10).optional().describe('Seconds it takes to go down at its end'),
      loop: z.boolean().optional().describe('Music only: play its file again from the start when it ends before the clip does'),
      clip: z.number().int().min(1).optional().describe('The clip to change, split or remove (1 = first in get_canvas `music` or `voiceOver`)'),
      add: z.boolean().optional().describe('Add `src` as another clip instead of replacing the track'),
      offset: z.number().min(0).max(36000).optional().describe('Second of its file the clip plays from'),
      length: z.number().min(0).max(36000).optional().describe('Seconds the clip plays (0 = to the end of the video, or of its file)'),
      splitAt: z.number().min(0).max(36000).optional().describe('Cut clip `clip` in two at this second of the video'),
      remove: z.boolean().optional(),
    },
  },
  handle(async (args: { track: 'music' | 'voice'; src?: string; volume?: number; start?: number; lowerMusic?: boolean; musicUnderVoice?: number; fadeIn?: number; fadeOut?: number; loop?: boolean; clip?: number; add?: boolean; offset?: number; length?: number; splitAt?: number; remove?: boolean }) => {
    const { track, src, lowerMusic, musicUnderVoice, fadeIn, fadeOut } = args;
    const fades = { ...(fadeIn !== undefined ? { fadeIn } : {}), ...(fadeOut !== undefined ? { fadeOut } : {}) };
    const c = await readCanvas();
    let file: { src: string; name: string; duration: number } | undefined;
    if (src) {
      const item = (await listLibrary()).items.find((i) => i.kind === 'audio' && i.src === src);
      if (!item) throw new CanvasError(`No uploaded sound file has src "${src}". Call list_uploads for the sound files.`);
      file = { src: item.src, name: item.audio?.name ?? '', duration: item.audio?.duration ?? 0 };
    }
    if (track === 'music') {
      const music = await changeClips(c, 'music', args, file, fades);
      await setMusic(music);
      return { music: music.map((m, i) => ({ clip: i + 1, ...m })) };
    }
    const voiceLooks = {
      ...(lowerMusic !== undefined ? { duck: lowerMusic } : {}),
      ...(musicUnderVoice !== undefined ? { duckLevel: musicUnderVoice } : {}),
    };
    const voice = await changeClips(c, 'voice', args, file, { ...fades, ...voiceLooks });
    await setVoice(voice);
    return { voiceOver: voice.map((v, i) => ({ clip: i + 1, ...v })) };
  }),
);

server.registerTool(
  'set_captions',
  {
    description:
      'Subtitles for the whole video: the words spoken in the clips and in the voice-over (their transcripts) are shown a few at a time while ' +
      'they are said, over everything else. Pass `captions: null` to turn them off. `size` = height of the line in px ' +
      '(about 3% of the canvas height reads well), `position` = where its center sits as a share of the canvas height ' +
      '(0.74 = lower third), `maxWords` = most words at once (3-4 for vertical video), `plate` = dark plate behind the words, ' +
      '`x` = the center of the line sideways as a share of the width (0.5 = the middle, the default; change it only when asked). ' +
      '`highlight` = how the word being said is marked ("none", "color" = in `highlightColor`, "box" = a box in `highlightColor` behind it). ' +
      '`color` = color of the words, `font` = "sans" | "serif" | "mono", `bold`, `uppercase`, `plateColor` and `plateOpacity` (0..1) = the plate. ' +
      'The voice-over is subtitled too once it has a transcript (get_transcript with voiceOver: true makes it). ' +
      'Keep your own text and pictures out of the band the subtitles use.',
    inputSchema: { captions: captionsSchema.nullable() },
  },
  handle(async ({ captions }: { captions: z.infer<typeof captionsSchema> | null }) => {
    await setCaptions(captions);
    return { captions };
  }),
);

server.registerTool(
  'fix_transcript',
  {
    description:
      'Correct words the speech-to-text got wrong (names, brands, numbers) in the transcript of a clip or of the voice-over, so the subtitles ' +
      'are right. Each replacement changes every word equal to `from` (case and punctuation ignored) into `to`; `to: ""` removes the word.',
    inputSchema: {
      elementId: z.string().optional().describe('id of a video element playing the clip'),
      voiceOver: z.boolean().optional().describe('true = correct the transcript of the voice-over instead of a clip'),
      replace: z.array(z.object({ from: z.string().min(1).max(80), to: z.string().max(80) })).min(1).max(100),
    },
  },
  handle(async ({ elementId, voiceOver, replace }: { elementId?: string; voiceOver?: boolean; replace: { from: string; to: string }[] }) => {
    const c = await readCanvas();
    const found = voiceOver ? null : c.slides.flatMap((s) => s.elements).find((e) => e.id === elementId);
    if (voiceOver && c.voice.length === 0) throw new CanvasError('This video has no voice-over.');
    if (!voiceOver && (!found || found.type !== 'video' || !found.video)) throw new CanvasError(`Element "${elementId}" is not a video clip.`);
    // The voice-over: every file its clips play.
    const files = voiceOver ? [...new Set(c.voice.map((v) => v.src))] : [found!.video];
    const bare = (text: string) => text.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    let changed = 0;
    for (const file of files) {
      const transcript = await readTranscript(file);
      if (!transcript) throw new CanvasError('There is no transcript yet. Call get_transcript first.');
      const words = transcript.words.flatMap((word) => {
        const rule = replace.find((r) => bare(r.from) === bare(word.text));
        if (!rule) return [word];
        changed += 1;
        if (!rule.to.trim()) return [];
        // Punctuation around the word is kept.
        const [, lead = '', , tail = ''] = word.text.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u) ?? [];
        return [{ ...word, text: lead + rule.to.trim() + tail }];
      });
      await writeTranscript(file, words);
    }
    return { changedWords: changed };
  }),
);

server.registerTool(
  'list_uploads',
  {
    description:
      'The pictures, video clips and sound files the user has uploaded for this design, plus the ones shared by all ' +
      'designs of its project (`shared: true`, e.g. a logo), with the folder each is in (a sound file ' +
      'becomes the music or the voice-over of the video with set_sound, by its `src`). Top folders: "References" ' +
      '(material to look at and work from: examples of a style, briefs, screenshots; do not place these in the design ' +
      'unless asked), "Assets" (pictures and clips meant to be used in designs), "Raw video" (raw clips to edit). The ' +
      'user may have made folders inside them; `folder` is the full path, e.g. "Assets / Product photos". Use an ' +
      'image by its `src` in an image element. A clip is used as a video element with `src` = its poster and `video` ' +
      '= its clip path, sized in the proportions given by `width` and `height`. To see what is in a clip, call watch_video.',
    inputSchema: {
      folder: z.string().optional().describe('Only files whose folder path starts with this, e.g. "Assets" (case ignored)'),
    },
  },
  handle(async ({ folder }: { folder?: string }) => {
    const library = await listLibrary();
    const path = (place: string) => {
      const own = library.folders.find((f) => f.id === place);
      const root = library.roots.find((r) => r.id === (own?.parent ?? place));
      return own ? `${root?.name} / ${own.name}` : (root?.name ?? '');
    };
    const wanted = folder?.trim().toLowerCase();
    const files = library.items
      .map((item) => ({ ...(item.shared ? { shared: true } : {}), item }))
      .map(({ item, ...mark }) =>
        item.kind === 'video' && item.video
          ? { kind: 'video', ...mark, folder: path(item.folder), ...(item.video.name ? { name: item.video.name } : {}), src: item.src, video: item.video.video, seconds: item.video.duration, width: item.video.width, height: item.video.height, hasAudio: item.video.hasAudio }
          : item.kind === 'audio'
            ? { kind: 'sound', ...mark, folder: path(item.folder), src: item.src, name: item.audio?.name ?? '', seconds: item.audio?.duration ?? 0 }
            : { kind: 'image', ...mark, folder: path(item.folder), src: item.src },
      )
      .filter((f) => !wanted || f.folder.toLowerCase().startsWith(wanted));
    return { project: library.project.name, design: library.design.title, folders: [...new Set([...library.roots.map((r) => r.name), ...library.folders.map((f) => path(f.id))])], files };
  }),
);

server.registerTool(
  'watch_video',
  {
    description:
      'Look at an uploaded video clip, since you cannot play one: returns still frames spread over the clip (each with its ' +
      'second), `cuts` (the seconds at which the picture changes to another shot, with the average shot length: the pacing), ' +
      'and `speech` (what is said, as [start, end, text] phrases in clip seconds). Use it on every video in "References" ' +
      'before making a video like it: read the frames for the layout, the subtitle style (size, position, colors, how many ' +
      'words at once, highlighted word), title cards, emphasis text and inserted pictures, and the cuts and speech for the ' +
      'structure (hook, length of shots, ending). Also useful to see what is in a raw clip. Give `from` and `to` to look ' +
      'closer at one stretch (e.g. the first 5 seconds, or around a cut). Transcribing a clip takes a few minutes the first ' +
      'time: if `speech` says "running", work from the frames and cuts and call again later with `frames: 0` for the words.',
    inputSchema: {
      video: z.string().describe('The clip: its `video` path from list_uploads (its poster `src` works too)'),
      frames: z.number().int().min(0).max(12).optional().describe('How many still frames, spread evenly (default 8; 0 = none)'),
      from: z.number().min(0).optional().describe('Look only from this second of the clip (default 0)'),
      to: z.number().positive().optional().describe('Look only up to this second of the clip (default: its end)'),
    },
  },
  async ({ video, frames, from, to }: { video: string; frames?: number; from?: number; to?: number }): Promise<ToolResult> => {
    try {
      const library = await listLibrary();
      const item = library.items.find((i) => i.kind === 'video' && i.video && (i.video.video === video || i.src === video));
      const info = item?.video;
      const file = info ? await videoFileOf(info.video) : null;
      if (!info || !file) throw new CanvasError(`No uploaded video clip has the path "${video}". Call list_uploads for the clips.`);
      const start = Math.min(from ?? 0, Math.max(0, info.duration - 0.1));
      const end = Math.max(start + 0.1, Math.min(to ?? info.duration, info.duration));
      const count = frames ?? 8;
      // The last frame of a file often cannot be read, so stay a little before the end.
      const times = frameTimes(start, end, count).map((t) => Math.min(t, Math.max(0, info.duration - 0.2)));

      const [pictures, cuts, speech] = await Promise.all([
        sampleFrames(file, times),
        sceneCuts(file, start, end),
        info.hasAudio
          ? waitForTranscript(info.video, 20).then(
              (status) =>
                status.status === 'done' && status.transcript
                  ? {
                      status: 'done',
                      language: status.transcript.language,
                      phrases: phrasesOf(status.transcript.words.filter((w) => w.end > start && w.start < end), 12).map((p) => [r2(p.start), r2(p.end), p.text]),
                    }
                  : {
                      status: status.status,
                      progress: Math.round(status.progress * 100) + '%',
                      error: status.error,
                      ...(status.status === 'running'
                        ? { next: 'Transcribing takes a few minutes. Go on with the frames and cuts, and call watch_video again with frames: 0 before you finish to read the words.' }
                        : {}),
                    },
              (err: unknown) => ({ status: 'unavailable', error: err instanceof VideoError ? err.message : 'The clip could not be transcribed.' }),
            )
          : Promise.resolve({ status: 'no sound' }),
      ]);

      const shots = cuts ? cuts.length + 1 : 0;
      const report = {
        video: info.video,
        ...(info.name ? { name: info.name } : {}),
        seconds: info.duration,
        width: info.width,
        height: info.height,
        looked: { from: r2(start), to: r2(end) },
        cuts: cuts ? { count: cuts.length, averageShotSeconds: r2((end - start) / shots), at: cuts.slice(0, 300) } : 'could not be detected',
        speech,
        frames: times.filter((_, i) => pictures[i]),
      };
      const content: Content[] = [{ type: 'text', text: JSON.stringify(report) }];
      pictures.forEach((bytes, i) => {
        if (!bytes) return;
        content.push({ type: 'text', text: `Frame at ${times[i]} s:` });
        content.push({ type: 'image', data: bytes.toString('base64'), mimeType: 'image/jpeg' });
      });
      return { content };
    } catch (err) {
      const message = err instanceof CanvasError || err instanceof VideoError ? err.message : `Internal error: ${String(err)}`;
      return { content: [{ type: 'text', text: message }], isError: true };
    }
  },
);

server.registerTool(
  'set_canvas_size',
  {
    description:
      `Change the canvas size (applies to all slides) to one of the presets: ${presetList}. ` +
      'Elements are not deleted. With fit=true the elements are converted too: the background is stretched to fill the new canvas, ' +
      'other elements are scaled uniformly and the design is centered (a good starting point before tidying the layout). ' +
      'Without fit, element positions are left alone. Elements that end up out of bounds are returned in "outOfBounds" (id + slide number).',
    inputSchema: {
      preset: presetSchema.describe('Size preset name'),
      fit: z.boolean().optional().describe('true = elements are also scaled & centered (default false)'),
    },
  },
  handle(async ({ preset, fit }: { preset: z.infer<typeof presetSchema>; fit?: boolean }) => {
    const { canvas, outOfBounds } = await setCanvasSize(preset, { fit });
    return { preset: canvas.preset, width: canvas.width, height: canvas.height, outOfBounds };
  }),
);

const HOW_TO_PLACE =
  'Place it with add_element type "image" and this src; keep the width:height ratio (the image is center-cropped if the box ratio differs).';

server.registerTool(
  'search_images',
  {
    description:
      'Search stock photos (free-to-use, from Pexels/Unsplash) for a slide: returns candidates with url, size, description ' +
      'and credit. Nothing is added to the canvas: pick one and pass its url to import_image. Search with short, concrete ' +
      'English keywords for what should be IN the picture ("white SUV parked office building"), and ask for the orientation ' +
      'of the space you will fill. Returns an error if no stock provider is configured on this server.',
    inputSchema: {
      query: z.string().trim().min(1).max(200).describe('What the photo should show, in a few keywords'),
      orientation: z.enum(['landscape', 'portrait', 'square']).optional().describe('Shape of the space the photo will fill'),
      count: z.number().int().min(1).max(15).optional().describe('How many candidates (default 6)'),
    },
  },
  handle(async ({ query, orientation, count }: { query: string; orientation?: 'landscape' | 'portrait' | 'square'; count?: number }) => ({
    providers: stockProviders(),
    photos: await searchStock(query, { orientation, count }),
    next: 'Choose one photo and call import_image with its url. Mention the credit to the user in your reply.',
  })),
);

server.registerTool(
  'import_image',
  {
    description:
      'Download an image from a public http(s) address into the uploads so it can be placed on the canvas: a result of ' +
      'search_images, or the direct address of an image file from a site the user named (e.g. a product photo or logo on ' +
      'their own website). PNG, JPEG, GIF and WebP up to 10 MB; SVG files are converted to PNG. Returns src, width and height. ' +
      'Use only images the user is entitled to use: their own material, sources they named, or stock results. ' +
      'The address must be the image file itself, not a web page.',
    inputSchema: { url: z.string().trim().min(1).max(2000).describe('Direct http(s) address of the image file') },
  },
  handle(async ({ url }: { url: string }) => ({ ...(await importImage(url)), next: HOW_TO_PLACE })),
);

server.registerTool(
  'draw_svg',
  {
    description:
      'Draw your own illustration, icon, pattern or decorative shape as SVG markup; it is rendered to a PNG in the uploads ' +
      '(transparent where nothing is drawn) and returns src, width and height. Use it for visuals the basic shapes cannot ' +
      'make: a simple car or building silhouette, a curved background band, an icon set, a gradient. Rules: one <svg> root with ' +
      'a viewBox; use only design-system colors; shapes, paths and gradients only (no scripts, no external images or fonts); ' +
      'avoid text inside the SVG, add text as canvas text elements instead so it stays editable. Not for photos.',
    inputSchema: {
      svg: z.string().min(1).max(200_000).describe('Complete SVG markup, starting with <svg ... viewBox="...">'),
      width: z
        .number()
        .finite()
        .positive()
        .optional()
        .describe('PNG width in px (default 1200, max 2400): at least the width it will have on the canvas'),
    },
  },
  handle(async ({ svg, width }: { svg: string; width?: number }) => ({ ...(await drawSvg(svg, width)), next: HOW_TO_PLACE })),
);

server.registerTool(
  'add_effect',
  {
    description:
      'Add a named finishing effect to a slide or an element, drawn from the design system. ' +
      'In a VIDEO use it by default, to give the scenes light and depth, unless the user or the design system asks for a plain look. ' +
      'In an IMAGE (feed post, carousel, slides, thumbnail) use it ONLY when the user or the design system asks for such an effect or for a look that has them; images are plain by default:\n' +
      '- "backdrop": the background becomes a soft wash of light (`color`, default primary; `from`: top-left, top-right, top, bottom, center). One per slide.\n' +
      '- "dots": a quiet grid of small dots over the whole background (`color`, default text). One per slide.\n' +
      '- "glow": a soft light behind the ONE thing that matters on the slide (`target` = its id; `color`, default accent).\n' +
      '- "shadow": a soft shadow in the shape of a card, panel, picture, chart or other element, so it sits above the page (`target` = its id).\n' +
      '- "corners": a frame of four corner marks around an element, to point at it or make it look selected (`target`; `color`, default accent). It moves with it.\n' +
      '- "ripple" (video): a ring that runs through the dots from an element at second `at` (`target`): under a click or something that lands. Use it over "dots".\n' +
      '- "vignette": darker edges that pull the eye to the middle; over everything, pinned.\n' +
      '- "grain": a fine film texture that ties the picture together; over everything, pinned. Add it last.\n' +
      '`strength` 0..1 (default 0.5) sets how visible it is. Calling it again for the same effect (and target) replaces the old ' +
      'one, so you can tune it; `remove: true` takes it off. backdrop, dots, vignette and grain belong to the ' +
      'look of the whole design: `add_slide` with `copy_from` + `keep` carries them to the new slide by itself, so add them once, ' +
      'on slide 1. Glow, shadow and corners become part of their target (its `effects`), not a layer: they move, resize, animate and are copied and deleted with it, and take its shape. ' +
      'The others are layers; do not move, resize or restack them yourself.',
    inputSchema: {
      effect: effectSchema.describe('backdrop, dots, glow, shadow, corners, ripple, vignette, or grain'),
      slide: slideParam,
      target: z.string().min(1).max(64).optional().describe('glow / shadow / corners / ripple: id of the element it belongs to'),
      color: z.enum(EFFECT_ROLES).optional().describe('backdrop / dots / glow / corners / ripple: design-system color (primary, secondary, accent, text, background)'),
      strength: z.number().min(0).max(1).optional().describe('0..1, how visible (default 0.5)'),
      from: z.enum(BACKDROP_FROM).optional().describe('backdrop: where the light comes from (default top-left)'),
      at: z.number().min(0).max(MAX_SCENE_SECONDS).optional().describe('ripple: second of the slide it starts'),
      remove: z.boolean().optional().describe('true = take this effect off again'),
    },
  },
  handle(async ({ remove, ...args }: { effect: Effect; slide?: number; target?: string; color?: EffectRole; strength?: number; from?: BackdropFrom; at?: number; remove?: boolean }) =>
    remove ? removeEffect(args) : addEffect(args),
  ),
);

server.registerTool(
  'add_cursor',
  {
    description:
      'Video: put a mouse cursor on a slide that travels to elements and clicks them, e.g. to show a button being pressed. Its path and presses are ' +
      'worked out for you (keyframes on an ordinary element you can still change), and each press sends a "ripple" out through the background. ' +
      'Add it after the layout is final: it does not follow an element that is moved later. To show the result of the click, let it appear ' +
      'at that second (`animIn: "appear"`, `animStart` = the click). Allow about 1 second to get to each target.',
    inputSchema: {
      slide: slideParam,
      clicks: z
        .array(z.object({ target: z.string().min(1).max(64).describe('id of the element to click'), at: z.number().min(0).max(MAX_SCENE_SECONDS).describe('Second of the slide of the click') }))
        .min(1)
        .max(MAX_CLICKS)
        .describe('What it clicks, and when'),
      ripple: z.boolean().optional().describe('false = no ripple at the clicks (default true)'),
    },
  },
  handle(async (args: { slide?: number; clicks: { target: string; at: number }[]; ripple?: boolean }) => addCursor(args)),
);

server.registerTool(
  'check_slide',
  {
    description:
      'Review a slide the way a designer would: returns a list of problems (text that does not fit, text too small, ' +
      'overlapping text, low contrast, colors outside the design system, content too close to the edge, too much text, ' +
      'a layout that just repeats the previous slide) ' +
      'and a rendered picture of the slide so you can see the result. You cannot see the canvas otherwise, so call this ' +
      'after finishing every slide, fix every "error" (and the warnings that are real), then call it again until it is clean. ' +
      'Look at the picture too: check alignment, spacing, balance and hierarchy, which the list cannot judge. ' +
      'For a video the list also covers light and depth (a slide with none) and its timing (nothing moves, everything arrives at once, ' +
      'text gone before it can be read, an element that never shows, a late hook). ' +
      'The picture shows every element at once and at rest. To SEE the motion, pass `at`: up to 4 seconds of the slide, and you get one ' +
      'picture per moment exactly as the video shows it then (entrances, keyframes and camera applied). Use it on every animated slide, ' +
      'e.g. `at: [0.4, 1.5, <just before the end>]`: is the hook already there in the first picture, is the frame ever empty or crowded, ' +
      'does the camera land on what it should?',
    inputSchema: {
      slide: slideParam,
      image: z.boolean().optional().describe('false = problems only, no picture (default true)'),
      at: z.array(z.number().min(0).max(MAX_SCENE_SECONDS)).min(1).max(4).optional().describe('Video: seconds of the slide to show as it looks at those moments, e.g. [0.4, 1.5, 3.6]'),
    },
  },
  async ({ slide, image, at }: { slide?: number; image?: boolean; at?: number[] }): Promise<ToolResult> => {
    try {
      const canvas = await readCanvas();
      const number = slide ?? canvas.activeSlide;
      const target = canvas.slides[number - 1];
      if (!target) throw new CanvasError(`Slide ${number} does not exist. The canvas has ${canvas.slides.length} slide(s).`);
      const findings = await lintSlide(canvas, number - 1);
      const errors = findings.filter((f) => f.level === 'error');
      const report = {
        slide: number,
        size: `${canvas.width}x${canvas.height}`,
        ok: errors.length === 0,
        errors: errors.map(({ level: _level, ...rest }) => rest),
        warnings: findings.filter((f) => f.level === 'warning').map(({ level: _level, ...rest }) => rest),
        ...(at ? { pictures: at.map((t) => `second ${Math.min(t, target.duration)} of ${target.duration}`) } : {}),
        next:
          errors.length > 0
            ? 'Fix the errors, then call check_slide again.'
            : at
              ? 'No blocking problems. Look at each moment: is the hook there early, is the frame never empty or crowded, does the eye know where to go, does the camera land on the right thing?'
              : 'No blocking problems. Look at the picture: is the hierarchy clear, is everything aligned, is there breathing room?' +
                (isVideoDesign(canvas) ? ' This is a video: call check_slide with `at` to see its motion too.' : ''),
      };
      const content: Content[] = [{ type: 'text', text: JSON.stringify(report, null, 2) }];
      if (image !== false) {
        if (at) {
          // A moment past the end shows the last frame; several moments are drawn smaller.
          for (const t of at) {
            const png = await renderSlideAtPng(canvas, shownSlide(canvas.slides, canvas.slides.indexOf(target), canvas), Math.min(t, target.duration), at.length > 1 ? 640 : 960);
            content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
          }
        } else {
          const png = await renderSlidePng(canvas, target, 960);
          content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
        }
      }
      return { content };
    } catch (err) {
      const message = err instanceof CanvasError ? err.message : `Internal error: ${String(err)}`;
      return { content: [{ type: 'text', text: message }], isError: true };
    }
  },
);

await server.connect(new StdioServerTransport());
console.error('[canvas-mcp] ready (stdio)');
