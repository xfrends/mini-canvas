/**
 * Canvas model + storage. Shared by the Astro server (API) and the
 * MCP server, so the validation rules live in one place only.
 *
 * The canvas holds one or more same-sized SLIDES:
 * - 1 slide        -> single image
 * - several slides -> carousel
 * Slide numbers are always 1-based (the first slide = 1).
 */
import { turnOf } from '../scripts/turn.ts';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { splitCamera, splitMotion, timeWindow, outSeconds } from '../scripts/animation.ts';
import { designSystemSchema, type DesignSystem } from './design-system.ts';
import { currentDesignId } from './context.ts';
import { dataPath, readJson, writeJsonAtomic } from './store.ts';

/** Available canvas size presets. */
export const PRESETS = {
  thumbnail: { label: 'Slide', width: 1200, height: 675 },
  'ig-feed': { label: 'IG Feed', width: 1080, height: 1440 },
  // Vertical video: Instagram Reels, YouTube Shorts and TikTok share this size.
  'ig-reels': { label: 'Reels / Shorts', width: 1080, height: 1920 },
  youtube: { label: 'YouTube', width: 1920, height: 1080 },
} as const;

export type PresetId = keyof typeof PRESETS;
export const DEFAULT_PRESET: PresetId = 'thumbnail';

/** Limit on the number of slides in one carousel (Instagram allows up to 20). */
export const MAX_SLIDES = 60;

export const presetSchema = z.enum(['thumbnail', 'ig-feed', 'ig-reels', 'youtube']);
export const elementTypeSchema = z.enum([
  'rect',
  'text',
  'circle',
  'triangle',
  'line',
  'arrow',
  'image',
  'video',
  'table',
  'chart',
  'diagram',
  'node',
  'connector',
  'polygon',
]);

/** Direction of a line/arrow inside its box (from start point to end; arrows have their head at the end). */
export const directionSchema = z.enum([
  'right',
  'left',
  'down',
  'up',
  'down-right',
  'down-left',
  'up-right',
  'up-left',
]);
export const chartTypeSchema = z.enum(['bar', 'line', 'pie', 'donut']);
/** Filled shapes for type "polygon". */
export const polygonShapeSchema = z.enum(['diamond', 'pentagon', 'hexagon', 'star', 'callout', 'heart', 'cursor']);

export const diagramTypeSchema = z.enum(['flowchart', 'network']);
/** Kinds of `node` item: flowchart shapes, network device icons, or general icons. */
export const nodeKindSchema = z.enum([
  'terminator',
  'process',
  'decision',
  'data',
  'internet',
  'router',
  'switch',
  'firewall',
  'server',
  'database',
  'pc',
  // more flowchart shapes
  'document',
  'subprocess',
  'junction',
  // more devices
  'wifi',
  'laptop',
  'printer',
  'smartphone',
  // general icons
  'check',
  'cross',
  'info',
  'warning',
  'pin',
  'phone',
  'mail',
  'calendar',
  'user',
]);
const nodeId = z.string().regex(/^[A-Za-z0-9_-]{1,12}$/);
const diagramNodesSchema = z
  .array(z.object({ id: nodeId, label: z.string().max(40).default(''), kind: nodeKindSchema.default('process') }))
  .max(24);
const diagramEdgesSchema = z
  .array(z.object({ from: nodeId, to: nodeId, label: z.string().max(24).default('') }))
  .max(48);

/** Images may only point to files uploaded via /api/upload (or be empty). */
export const UPLOAD_SRC_RE = /^\/api\/uploads\/[a-z0-9]+\.(png|jpg|gif|webp)$/;
const srcSchema = z.string().refine((v) => v === '' || UPLOAD_SRC_RE.test(v), {
  message: 'src must be the path of an uploaded image (/api/uploads/...)',
});
/** Video clips may only point to files uploaded via /api/videos (or be empty). */
export const VIDEO_SRC_RE = /^\/api\/videos\/[a-z0-9]+\.(mp4|webm)$/;
const videoSrcSchema = z.string().refine((v) => v === '' || VIDEO_SRC_RE.test(v), {
  message: 'video must be the path of an uploaded video clip (/api/videos/...)',
});

/** A scene (slide) in the exported video: how long it shows and how it comes in. */
export const DEFAULT_SCENE_SECONDS = 4;
export const MIN_SCENE_SECONDS = 0.5;
export const MAX_SCENE_SECONDS = 600;
/**
 * Length of a fade/slide transition between two scenes, in seconds. `morph` is not laid over two
 * scenes: the new one begins with the old one's elements still in it (scripts/morph.ts).
 */
export const TRANSITION_SECONDS = 0.5;
export const transitionSchema = z.enum(['none', 'fade', 'slide', 'morph']);
export type Transition = z.infer<typeof transitionSchema>;
const durationSchema = z.number().finite().min(MIN_SCENE_SECONDS).max(MAX_SCENE_SECONDS);

/**
 * How an element appears in / leaves its scene in the video (scripts/animation.ts draws them):
 * fade, rise (from below), drop (from above), slide-left / slide-right (the direction it moves),
 * pop (grows in), `appear` (simply there from animStart), pixels (comes together from, or falls
 * apart into, small squares), and for text `words` and `letters` (one after another).
 */
export const animInSchema = z.enum(['none', 'appear', 'fade', 'rise', 'drop', 'slide-left', 'slide-right', 'pop', 'words', 'letters', 'pixels']);
export const animOutSchema = z.enum(['none', 'fade', 'rise', 'drop', 'pop', 'letters', 'pixels']);
const sceneTimeSchema = z.number().finite().min(0).max(MAX_SCENE_SECONDS);

/**
 * Finishing layers (lib/effects.ts): a soft picture drawn from the design system that gives a flat
 * slide light and depth. An element carrying one is an `image` that the harness made and placed;
 * '' = an ordinary element. `corners` (a frame of four corner marks around an element) and `ripple`
 * (a ring running through the dots) are drawn by the renderer instead, as they change shape.
 */
export const EFFECTS = ['backdrop', 'dots', 'glow', 'shadow', 'ripple', 'corners', 'vignette', 'grain'] as const;
export const effectSchema = z.enum(EFFECTS);
/** The design-system color an effect has, and where the light of a backdrop comes from. */
export const EFFECT_ROLES = ['primary', 'secondary', 'accent', 'text', 'background'] as const;
export const BACKDROP_FROM = ['top-left', 'top-right', 'top', 'bottom', 'center'] as const;
/** What an effect of the whole slide was asked to look like, kept with its layer to show and adjust it. */
export const effectLookSchema = z.object({
  strength: z.number().min(0).max(1).optional(),
  color: z.enum(EFFECT_ROLES).optional(),
  from: z.enum(BACKDROP_FROM).optional(),
});
export type Effect = z.infer<typeof effectSchema>;
/** Effects that are part of an element, not a layer of their own. */
export const ELEMENT_EFFECTS = ['glow', 'shadow', 'corners'] as const;
export type ElementEffect = (typeof ELEMENT_EFFECTS)[number];
const effectSize = z.number().finite().min(0).max(4000);
/**
 * The glow, shadow and corner marks of an element. The renderer draws them with the element
 * (scripts/render.ts), so they move, resize, animate and are copied and deleted with it. `strength`
 * and `color` are what was asked for; the rest is what lib/effects.ts made of it, in canvas px.
 */
export const elementEffectsSchema = z.object({
  glow: z.object({ strength: z.number().min(0).max(1), color: z.enum(EFFECT_ROLES), fill: z.string().min(1).max(64), opacity: z.number().min(0).max(1), reach: effectSize }).optional(),
  shadow: z.object({ strength: z.number().min(0).max(1), opacity: z.number().min(0).max(1), blur: effectSize }).optional(),
  corners: z.object({ strength: z.number().min(0).max(1), color: z.enum(EFFECT_ROLES), fill: z.string().min(1).max(64), stroke: effectSize, gap: effectSize }).optional(),
});
export type ElementEffects = z.infer<typeof elementEffectsSchema>;
/** Effects that sit under the content, in their stacking order above the background. */
export const BASE_EFFECTS: readonly string[] = ['backdrop', 'dots', 'glow', 'shadow', 'ripple'];
/** Effects that belong to the look of the whole design: they fill the canvas and are carried from slide to slide. */
export const FRAME_EFFECTS: readonly string[] = ['backdrop', 'dots', 'vignette', 'grain'];

export const easeSchema = z.enum(['linear', 'in', 'out', 'in-out']);
/** Most keyframes one element or one camera can have. */
export const MAX_KEYFRAMES = 24;
/**
 * An element's own motion during its scene (scripts/animation.ts): at second `t` it is moved by
 * (dx, dy) px from its box, scaled and turned around its center, at this opacity. A value left
 * out keeps what the keyframe before it had.
 */
export const keyframeSchema = z.object({
  t: sceneTimeSchema.describe('Second of the slide'),
  dx: z.number().finite().min(-20000).max(20000).optional().describe('Offset to the right from its box, px'),
  dy: z.number().finite().min(-20000).max(20000).optional().describe('Offset downward from its box, px'),
  scale: z.number().finite().min(0).max(20).optional().describe('Size around its center (1 = as drawn)'),
  rotate: z.number().finite().min(-3600).max(3600).optional().describe('Turn around its center, degrees clockwise'),
  opacity: z.number().min(0).max(1).optional().describe('Multiplies its opacity (1 = as drawn, 0 = invisible)'),
  ease: easeSchema.optional().describe('How it arrives at this keyframe: in-out (default), linear, in, out'),
});
export const keyframesSchema = z.array(keyframeSchema).max(MAX_KEYFRAMES);
export type Keyframe = z.infer<typeof keyframeSchema>;
/**
 * The camera of a scene at second `t`: `zoom` (1 = the whole slide, 2 = twice as close) with the
 * slide point (x, y), as shares of its width and height (0.5, 0.5 = the middle), at the center of
 * the picture.
 */
export const cameraKeySchema = z.object({
  t: sceneTimeSchema.describe('Second of the slide'),
  zoom: z.number().finite().min(1).max(8).optional().describe('1 = the whole slide, 2 = twice as close (max 8)'),
  x: z.number().min(0).max(1).optional().describe('Point at the center of the picture, share of the slide width (0.5 = middle)'),
  y: z.number().min(0).max(1).optional().describe('Point at the center of the picture, share of the slide height (0.5 = middle)'),
  ease: easeSchema.optional().describe('How the camera arrives here: in-out (default), linear, in, out'),
});
export const cameraSchema = z.array(cameraKeySchema).max(MAX_KEYFRAMES);
export type CameraKey = z.infer<typeof cameraKeySchema>;

/** Background music may only point to files uploaded via /api/audio. */
export const AUDIO_SRC_RE = /^\/api\/audio\/[a-z0-9]+\.m4a$/;
/**
 * Background music: one or more clips, each a layer of its own like an element. A clip plays
 * from second `start` of the video, reading its file from second `offset`, for `length` seconds
 * (0 = until the end of the video, or of the file if it does not loop). Clips may overlap: they
 * are mixed. Splitting a clip makes two that play on from each other.
 */
export const musicSchema = z.object({
  id: z.string().regex(/^m[a-z0-9]{4,16}$/).default(() => newMusicId()),
  src: z.string().regex(AUDIO_SRC_RE),
  /** 0..1 */
  volume: z.number().min(0).max(1).default(0.8),
  /** File name the user uploaded, shown in the Video tab. */
  name: z.string().max(120).default(''),
  /** Length of the file in seconds, for the timeline (0 = not known). */
  duration: z.number().min(0).max(36000).default(0),
  /** Second of the video it starts at. */
  start: z.number().min(0).max(36000).default(0),
  /** Second of the file it starts from. */
  offset: z.number().min(0).max(36000).default(0),
  /** Seconds it plays (0 = to the end of the video, or of the file when it does not loop). */
  length: z.number().min(0).max(36000).default(0),
  /** Seconds over which it comes up at its start (0 = at once). */
  fadeIn: z.number().min(0).max(10).default(0),
  /** Seconds over which it goes down at its end (0 = it stops at once). */
  fadeOut: z.number().min(0).max(10).default(1),
  /** Play the file again from its start when it ends before the clip does. */
  loop: z.boolean().default(false),
});
export type Music = z.infer<typeof musicSchema>;
/** A track from before clips (one object without an id, or null) as a list; its id is fixed, so it is the same on every read. */
const clipList = (value: unknown) => (value == null ? [] : Array.isArray(value) ? value : [{ id: 'mfirst', ...(value as object) }]);
export const newMusicId = () => `m${Date.now().toString(36).slice(-6)}${Math.random().toString(36).slice(2, 6)}`;
/** The music of a video: its clips. A design from before clips (one object, or null) is read as a list. */
export const musicListSchema = z.preprocess(
  clipList,
  z.array(musicSchema).max(50),
);

/**
 * The voice-over: one or more clips, each a layer of its own like the music clips (same timing:
 * from second `start` of the video, reading its file from `offset`, for `length` seconds; 0 = to
 * the end of its file). Each clip turns the music down while it plays when it `duck`s.
 */
export const voiceSchema = z.object({
  id: z.string().regex(/^m[a-z0-9]{4,16}$/).default(() => newMusicId()),
  src: z.string().regex(AUDIO_SRC_RE),
  /** 0..1 */
  volume: z.number().min(0).max(1).default(1),
  name: z.string().max(120).default(''),
  /** Length of the file in seconds (0 = not known). */
  duration: z.number().min(0).max(36000).default(0),
  /** Second of the video at which the voice starts. */
  start: z.number().min(0).max(36000).default(0),
  /** Second of the file it starts from. */
  offset: z.number().min(0).max(36000).default(0),
  /** Seconds it plays (0 = to the end of its file, or of the video). */
  length: z.number().min(0).max(36000).default(0),
  /** Turn the music down while the voice plays. */
  duck: z.boolean().default(true),
  /** How loud the music stays under the voice, as a share of its own volume (with `duck`). */
  duckLevel: z.number().min(0).max(1).default(0.3),
  /** Seconds over which the voice comes up when it starts, and goes down at its end (0 = at once). */
  fadeIn: z.number().min(0).max(10).default(0),
  fadeOut: z.number().min(0).max(10).default(0),
});
export type Voice = z.infer<typeof voiceSchema>;
/** The voice-over of a video: its clips. A design from before clips (one object, or null) is read as a list. */
export const voiceListSchema = z.preprocess(
  clipList,
  z.array(voiceSchema).max(50),
);
/**
 * Subtitles of the video: the words spoken in each clip and in the voice-over (their transcripts,
 * lib/transcribe.ts) shown a few at a time while they are said. One look for the whole video;
 * null = no subtitles.
 */
export const captionsSchema = z.object({
  /** Height of the subtitle line in px (the letters are about 80% of it). */
  size: z.number().min(12).max(400),
  /** Where the line sits: its center, as a share of the canvas height (0 = top, 1 = bottom). */
  position: z.number().min(0.05).max(0.95).default(0.74),
  /** Where the line sits sideways: its center, as a share of the canvas width (0.5 = the middle). It is kept inside the picture. */
  x: z.number().min(0.05).max(0.95).default(0.5),
  color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).default('#ffffff'),
  /** Most words shown at once. */
  maxWords: z.number().int().min(1).max(8).default(4),
  /** Typeface of the words. */
  font: z.enum(['sans', 'serif', 'mono']).default('sans'),
  /** Bold words; left out = bold when the spoken word is marked, regular otherwise. */
  bold: z.boolean().optional(),
  /** Words in capitals. */
  uppercase: z.boolean().default(false),
  /** A dark plate behind the words, so they stay readable on any picture. */
  plate: z.boolean().default(true),
  /** Color and opacity (0..1) of that plate. */
  plateColor: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).default('#000000'),
  plateOpacity: z.number().min(0).max(1).default(0.55),
  /** Marks the word being said: `color` recolors it, `box` puts a box in that color behind it. */
  highlight: z.enum(['none', 'color', 'box']).default('none'),
  highlightColor: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).default('#ffd60a'),
});
export type Captions = z.infer<typeof captionsSchema>;
const cellsSchema = z.array(z.array(z.string().max(80)).min(1).max(8)).max(12);
const chartDataSchema = z
  .array(z.object({ label: z.string().max(30), value: z.number().finite().min(0) }))
  .max(12);

/** Elements of a slide with the same `group` are picked, moved, resized and turned as one in the editor. */
const groupSchema = z.string().trim().max(64).optional().describe('Elements of a slide with the same name here belong together (a card with its icon and text): the user picks, moves, resizes and turns them as one. "" = none');

/** Style fields that older elements do not have; without them everything looks as it always did. */
const styleFields = {
  fillTo: z.string().trim().max(64).optional().describe('rect, circle, triangle, polygon, text: a second color; the fill runs from `fill` to it (a gradient). "" = one color'),
  fillAngle: z.number().finite().min(-360).max(360).optional().describe('Where the gradient runs to, degrees clockwise: 0 = to the right, 90 = down (default), 45 = to the lower right'),
  borderWidth: z.number().min(0).max(200).optional().describe('rect, circle, triangle, polygon, image: a border this many px wide, centered on the edge. text: an outline around the letters. 0 = none'),
  borderColor: z.string().trim().max(64).optional().describe('Color of the border or outline (default black)'),
  letterSpacing: z.number().min(-0.1).max(1).optional().describe('text: extra space between letters, as a share of the font size (0.1 suits small uppercase labels, -0.02 large titles)'),
  lineSpacing: z.number().min(0.7).max(3).optional().describe('text of several lines: distance between lines, 1 = the usual. The box height stays, so the letters get smaller by it: grow the height by the same factor to keep their size'),
};

/**
 * Element fields the agent/client may set (without id).
 * x,y = top-left corner of the bounding box for ALL types:
 * - rect     : rectangle the size of the box
 * - circle   : ellipse that fits inside the box (a circle when width == height)
 * - triangle : isosceles triangle, apex at the top center of the box
 * - polygon  : other filled shapes per `shape` (diamond, star, speech bubble, ...)
 * - text     : text inside the box; font size = height / number of lines x 0.8 (/ lineSpacing)
 * - line     : line inside the box per `direction`, `strokeWidth` thick
 * - arrow    : like line, with an arrowhead at its end
 * - image    : uploaded image (`src`) that fills the box (center-cropped if the ratio differs)
 * - video    : uploaded video clip (`video`) that fills the box the same way; `src` is its poster
 *              frame, shown wherever the slide is a still picture (canvas, PNG, PowerPoint)
 * - table    : table from `cells`; the first row is the header
 * - chart    : `chartType` chart from `data`
 * - node     : one flowchart item / network device (`kind`) with the label in `text`
 * - connector: connecting line from element `from` to element `to`; its position follows
 *              those two elements (its own x/y/width/height box is not used for drawing)
 * - diagram  : (legacy) single-element flowchart / network diagram from `nodes` + `edges`
 */
export const fontFamilySchema = z.enum(['sans', 'serif', 'mono']);
export const textAlignSchema = z.enum(['left', 'center', 'right']);

export const elementInputSchema = z.object({
  type: elementTypeSchema,
  x: z.number().finite().describe('Left position of the bounding box (px)'),
  y: z.number().finite().describe('Top position of the bounding box (px)'),
  width: z.number().finite().positive().describe('Width of the bounding box (px)'),
  height: z.number().finite().positive().describe('Height of the bounding box (px)'),
  fill: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .default('#333333')
    .describe('CSS color, e.g. "#ff5a36" or "white"'),
  text: z
    .string()
    .max(500)
    .default('')
    .describe('Text content (only used by type "text"; "\\n" for a new line)'),
  // --- Type-specific data ---
  src: srcSchema.default('').describe('type "image": path of an image uploaded by the user; type "video": its poster frame'),
  video: videoSrcSchema.default('').describe('type "video": path of a video clip uploaded by the user'),
  trimStart: z.number().finite().min(0).max(36000).default(0).describe('type "video": second of the clip where playback starts'),
  muted: z.boolean().default(false).describe('type "video": true = the clip plays without its sound'),
  strokeWidth: z.number().positive().max(200).default(6).describe('type "line"/"arrow": line thickness (px)'),
  direction: directionSchema
    .default('right')
    .describe('type "line"/"arrow": direction inside the box, e.g. "right" = left-center to right-center'),
  cells: cellsSchema
    .default([])
    .describe('type "table": cell contents per row, e.g. [["Name","Value"],["A","10"]]; first row = header'),
  chartType: chartTypeSchema.default('bar').describe('type "chart": bar, line, pie, or donut'),
  data: chartDataSchema
    .default([])
    .describe('type "chart": data series, e.g. [{"label":"Jan","value":40}] (values >= 0)'),
  shape: polygonShapeSchema.default('diamond').describe('type "polygon": diamond, pentagon, hexagon, star, callout, heart, cursor (a mouse pointer, its tip at the top left)'),
  dashed: z.boolean().default(false).describe('type "line"/"arrow"/"connector": dashed line'),
  bothEnds: z.boolean().default(false).describe('type "arrow": arrowheads at both ends'),
  kind: nodeKindSchema.default('process').describe('type "node": flowchart shape or network device icon'),
  from: z.string().max(64).default('').describe('type "connector": id of the source element (on the same slide)'),
  to: z.string().max(64).default('').describe('type "connector": id of the target element (on the same slide)'),
  arrow: z.boolean().default(true).describe('type "connector": true = arrowhead at the target'),
  diagramType: diagramTypeSchema.default('flowchart').describe('type "diagram": flowchart or network'),
  nodes: diagramNodesSchema
    .default([])
    .describe('type "diagram": nodes, e.g. [{"id":"n1","label":"Start","kind":"terminator"}]'),
  edges: diagramEdgesSchema
    .default([])
    .describe('type "diagram": lines between nodes, e.g. [{"from":"n1","to":"n2","label":"Yes"}]'),
  // --- Animation in the video (all optional; by default an element is simply there) ---
  animIn: animInSchema
    .default('none')
    .describe('Video: how the element appears: none, appear (cut in at animStart), fade, rise, drop, slide-left, slide-right, pop, pixels (small squares come together), or for text words (word by word) or letters (letter by letter)'),
  animStart: sceneTimeSchema.default(0).describe('Video: second of its slide at which the element starts to appear'),
  animDuration: z.number().finite().min(0.05).max(30).default(0.5).describe('Video: seconds the appearing takes (for "words" and "letters": until the last one)'),
  animOut: animOutSchema.default('none').describe('Video: how the element leaves at animEnd: none (cut), fade, rise, drop, pop, pixels (it falls apart into small squares), or letters (text: letter by letter)'),
  animEnd: sceneTimeSchema.default(0).describe('Video: second of its slide at which the element is gone; 0 = it stays until the slide ends'),
  keyframes: keyframesSchema
    .default([])
    .describe('Video: its own motion during the slide, e.g. [{"t":1},{"t":1.6,"dx":300,"scale":1.2}] = rest until second 1, then glide 300 px right and grow until 1.6. Not for video clips.'),
  animColor: z.string().trim().max(64).default('').describe('Video: with animIn "letters" the color the letters start in before they turn into `fill`; with "pixels" the color of the squares; "" = its own color'),
  match: z
    .string()
    .trim()
    .max(60)
    .default('')
    .describe('Video: a name. Under the transition "morph" the elements of two consecutive slides with the same name are one thing that travels, resizes and changes color from one slide to the next'),
  locked: z.boolean().default(false).describe('true = the user locked it in place: do not move, resize or delete it unless they ask'),
  // On a glow or shadow, `from` holds the id of the element it belongs to.
  effect: z
    .enum(['', ...EFFECTS])
    .default('')
    .describe('Set by add_effect on the finishing layers it makes; leave it out for your own elements'),
  look: effectLookSchema.optional().describe('Set by add_effect; leave it out'),
  effects: elementEffectsSchema.optional().describe('Glow, shadow and corner marks of this element. Set by add_effect; leave it out'),
  pinned: z.boolean().default(false).describe('Video: true = the slide\'s camera does not move it (a title or label that stays put, drawn above everything the camera moves)'),
  rotation: z.number().finite().min(-360).max(360).optional()
    .describe('Degrees clockwise the element is turned around the middle of its box (default 0). The box stays that of the element before it is turned: a text to be read bottom to top is a wide box with rotation -90. Not for video clips and connectors'),
  // --- Style (all optional; defaults preserve the look of older elements) ---
  ...styleFields,
  group: groupSchema,
  opacity: z.number().min(0).max(1).default(1).describe('Opacity 0..1 (1 = solid)'),
  blur: z.number().min(0).max(200).default(0).describe('type "image": blur in px (0 = sharp); for a soft background made of the picture itself'),
  radius: z.number().min(0).default(0).describe('Corner radius in px (rect only)'),
  fontFamily: fontFamilySchema.default('sans').describe('Text typeface: sans, serif, or mono'),
  bold: z.boolean().default(true).describe('Bold text'),
  italic: z.boolean().default(false).describe('Italic text'),
  underline: z.boolean().default(false).describe('Underlined text'),
  strike: z.boolean().default(false).describe('Strikethrough text'),
  uppercase: z.boolean().default(false).describe('Show text in uppercase'),
  align: textAlignSchema.default('left').describe('Text alignment inside its box'),
});

/**
 * A partial change to an element. Deliberately rewritten (not .partial()) so the
 * fill/text defaults are not filled in and overwrite the old values.
 */
export const elementPatchSchema = z.object({
  type: elementTypeSchema.optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  width: z.number().finite().positive().optional(),
  height: z.number().finite().positive().optional(),
  fill: z.string().trim().min(1).max(64).optional(),
  text: z.string().max(500).optional(),
  src: srcSchema.optional(),
  video: videoSrcSchema.optional(),
  trimStart: z.number().finite().min(0).max(36000).optional(),
  muted: z.boolean().optional(),
  strokeWidth: z.number().positive().max(200).optional(),
  direction: directionSchema.optional(),
  cells: cellsSchema.optional(),
  chartType: chartTypeSchema.optional(),
  data: chartDataSchema.optional(),
  shape: polygonShapeSchema.optional(),
  dashed: z.boolean().optional(),
  bothEnds: z.boolean().optional(),
  kind: nodeKindSchema.optional(),
  from: z.string().max(64).optional(),
  to: z.string().max(64).optional(),
  arrow: z.boolean().optional(),
  diagramType: diagramTypeSchema.optional(),
  nodes: diagramNodesSchema.optional(),
  edges: diagramEdgesSchema.optional(),
  animIn: animInSchema.optional(),
  animStart: sceneTimeSchema.optional(),
  animDuration: z.number().finite().min(0.05).max(30).optional(),
  animOut: animOutSchema.optional(),
  animEnd: sceneTimeSchema.optional(),
  keyframes: keyframesSchema.optional(),
  animColor: z.string().trim().max(64).optional(),
  match: z.string().trim().max(60).optional(),
  pinned: z.boolean().optional(),
  locked: z.boolean().optional(),
  rotation: z.number().finite().min(-360).max(360).optional(),
  ...styleFields,
  group: groupSchema,
  effect: z.enum(['', ...EFFECTS]).optional(),
  opacity: z.number().min(0).max(1).optional(),
  blur: z.number().min(0).max(200).optional(),
  radius: z.number().min(0).optional(),
  fontFamily: fontFamilySchema.optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strike: z.boolean().optional(),
  uppercase: z.boolean().optional(),
  align: textAlignSchema.optional(),
});

export const elementSchema = elementInputSchema.extend({ id: z.string().min(1).max(64) });

export const slideSchema = z.object({
  id: z.string().min(1).max(64),
  elements: z.array(elementSchema),
  /** Video export: seconds this slide is on screen. */
  duration: durationSchema.default(DEFAULT_SCENE_SECONDS),
  /** Video export: how this slide comes in from the previous one. */
  transition: transitionSchema.default('none'),
  /** Video export: the camera's keyframes during this slide ([] = it shows the whole slide). */
  camera: cameraSchema.default([]),
});

export const canvasSchema = z.object({
  preset: presetSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** The slide currently shown in the UI (1-based); also the default target of agent tools. */
  activeSlide: z.number().int().min(1),
  slides: z.array(slideSchema).min(1).max(MAX_SLIDES),
  /** This design's design system; null for older designs that don't have one yet. */
  designSystem: designSystemSchema.nullable().default(null),
  /** Video export: background music, as clips (see musicSchema); [] = none. */
  music: musicListSchema.default([]),
  /** Video export: a voice-over track, apart from the music, or null. */
  voice: voiceListSchema.default([]),
  /** Video export: subtitles from the clips' transcripts, or null. */
  captions: captionsSchema.nullable().default(null),
});

/** Legacy format (before carousels): elements directly at the root. */
const legacyCanvasSchema = z.object({
  preset: presetSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  elements: z.array(elementSchema),
});

/** 1-based slide number, used as a tool/API parameter. */
export const slideNumberSchema = z.number().int().min(1).max(MAX_SLIDES);

export type ElementInput = z.infer<typeof elementInputSchema>;
export type CanvasElement = z.infer<typeof elementSchema>;
export type Slide = z.infer<typeof slideSchema>;
export type CanvasState = z.infer<typeof canvasSchema>;

/** "Domain" validation error (its message is safe to show to the agent/user). */
export class CanvasError extends Error {}

/** Every design has its own canvas file. */
const canvasFile = (designId = currentDesignId()) => dataPath(`canvases/${designId}.json`);

const randomId = (prefix: string) => prefix + Math.random().toString(36).slice(2, 8);

/**
 * A new slide. If the design has a design system, the slide gets a background in
 * the `background` color right away so all slides start from the same base.
 */
function newSlide(size: { width: number; height: number }, designSystem: DesignSystem | null): Slide {
  const elements: CanvasElement[] = [];
  if (designSystem) {
    elements.push({
      id: randomId('el_'),
      ...elementInputSchema.parse({
        type: 'rect',
        x: 0,
        y: 0,
        width: size.width,
        height: size.height,
        fill: designSystem.colors.background,
      }),
    });
  }
  return { id: randomId('sl_'), elements, duration: DEFAULT_SCENE_SECONDS, transition: 'none', camera: [] };
}

export function emptyCanvas(preset: PresetId = DEFAULT_PRESET, designSystem: DesignSystem | null = null): CanvasState {
  const { width, height } = PRESETS[preset];
  return { preset, width, height, activeSlide: 1, slides: [newSlide({ width, height }, designSystem)], designSystem, music: [], voice: [], captions: null };
}

/**
 * Read the canvas of the design being worked on (lib/context.ts), or of `designId`. Legacy-format files are migrated into one slide;
 * if the file is missing / corrupt, fall back to the default empty canvas.
 */
export async function readCanvas(designId?: string): Promise<CanvasState> {
  const raw = await readJson(canvasFile(designId));

  const parsed = canvasSchema.safeParse(raw);
  if (parsed.success) {
    const state = parsed.data;
    state.activeSlide = Math.min(state.activeSlide, state.slides.length);
    return state;
  }

  const legacy = legacyCanvasSchema.safeParse(raw);
  if (legacy.success) {
    const { elements, ...rest } = legacy.data;
    return {
      ...rest,
      activeSlide: 1,
      slides: [{ id: randomId('sl_'), elements, duration: DEFAULT_SCENE_SECONDS, transition: 'none', camera: [] }],
      designSystem: null,
      music: [],
      voice: [],
      captions: null,
    };
  }

  return emptyCanvas();
}

/**
 * Save the canvas. The state it replaces becomes a step to undo (see "Undo and redo" below);
 * `record: false` saves without one.
 */
export async function writeCanvas(state: CanvasState, record = true): Promise<void> {
  if (record) await remember(state);
  await writeJsonAtomic(canvasFile(), state);
}

/** Give design `designId` this canvas, with nothing to undo. */
export async function resetCanvas(designId: string, state: CanvasState): Promise<void> {
  await rm(historyDir(designId), { recursive: true, force: true });
  await writeJsonAtomic(canvasFile(designId), state);
}

/** Remove the canvas of a deleted design. */
export async function removeCanvas(designId: string): Promise<void> {
  await rm(historyDir(designId), { recursive: true, force: true });
  await rm(canvasFile(designId), { force: true });
}

// ---------- Undo and redo ----------
//
// Every save keeps the canvas it replaces as a snapshot file in data/history/<design id>/,
// listed in index.json. Undo puts the newest snapshot back and keeps the current canvas for redo. The
// history is on disk because two programs change the canvas (this server and the agent's MCP
// server), so what the agent did can be undone too.

/** Most steps that can be undone. */
const HISTORY_LIMIT = 80;
/** Saves closer together than this are one step (an action that needs two saves). */
const HISTORY_BURST_MS = 300;

interface History {
  /** Snapshot file names, oldest first. */
  undo: string[];
  redo: string[];
  /** Time of the last recorded save (ms). */
  last: number;
}

const historyDir = (designId = currentDesignId()) => dataPath(`history/${designId}`);
const historyIndex = () => path.join(historyDir(), 'index.json');
const snapshotFile = (name: string) => path.join(historyDir(), path.basename(name));

async function readHistory(): Promise<History> {
  const raw = (await readJson(historyIndex())) as Partial<History> | null;
  const names = (list: unknown) => (Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string' && /^[a-z0-9]+\.json$/.test(n)) : []);
  return { undo: names(raw?.undo), redo: names(raw?.redo), last: Number(raw?.last) || 0 };
}

async function dropSnapshots(names: string[]): Promise<void> {
  await Promise.all(names.map((name) => rm(snapshotFile(name), { force: true })));
}

/** Keep a canvas (as the text of its file) as a snapshot; returns the snapshot's name. */
async function keepSnapshot(text: string): Promise<string> {
  await mkdir(historyDir(), { recursive: true });
  const name = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.json`;
  await writeFile(snapshotFile(name), text, 'utf8');
  return name;
}

/** The canvas file as it is now, or null if there is none. */
async function currentText(): Promise<string | null> {
  try {
    return await readFile(canvasFile(), 'utf8');
  } catch {
    return null;
  }
}

/** A canvas without what is not worth a step of its own: which slide is being looked at. */
const withoutView = (state: unknown) => JSON.stringify({ ...(state as object), activeSlide: 0 });

/** Before `next` is saved: keep the canvas it replaces, unless nothing but the view changes. */
async function remember(next: CanvasState): Promise<void> {
  try {
    const text = await currentText();
    if (text === null) return;
    let before: unknown;
    try {
      before = JSON.parse(text);
    } catch {
      return;
    }
    if (withoutView(before) === withoutView(JSON.parse(JSON.stringify(next)))) return;
    const history = await readHistory();
    const now = Date.now();
    // A new change makes what was undone unreachable.
    await dropSnapshots(history.redo);
    history.redo = [];
    if (now - history.last > HISTORY_BURST_MS || history.undo.length === 0) history.undo.push(await keepSnapshot(text));
    await dropSnapshots(history.undo.splice(0, Math.max(0, history.undo.length - HISTORY_LIMIT)));
    history.last = now;
    await writeJsonAtomic(historyIndex(), history);
  } catch (err) {
    // Saving the canvas matters more than being able to undo it.
    console.error('[history]', err);
  }
}

/** How many steps can be undone and redone. */
export async function historyCounts(): Promise<{ undo: number; redo: number }> {
  const history = await readHistory();
  return { undo: history.undo.length, redo: history.redo.length };
}

/**
 * Go one step back (`undo`) or forward again (`redo`). Returns false if there is no such step.
 * The slide being looked at stays the same where it still exists.
 */
export function stepHistory(direction: 'undo' | 'redo'): Promise<boolean> {
  return serial(async () => {
    const history = await readHistory();
    const [from, to] = direction === 'undo' ? [history.undo, history.redo] : [history.redo, history.undo];
    for (;;) {
      const name = from.pop();
      if (!name) {
        await writeJsonAtomic(historyIndex(), history);
        return false;
      }
      const parsed = canvasSchema.safeParse(await readJson(snapshotFile(name)));
      await dropSnapshots([name]);
      if (!parsed.success) continue; // a snapshot that can no longer be read is skipped
      const text = await currentText();
      if (text !== null) to.push(await keepSnapshot(text));
      const now = await readCanvas();
      const state = parsed.data;
      state.activeSlide = Math.max(1, Math.min(state.slides.length, now.activeSlide));
      history.last = 0;
      await writeJsonAtomic(historyIndex(), history);
      await writeJsonAtomic(canvasFile(), state);
      return true;
    }
  });
}

/** Why an element is outside the canvas, or null if it's fine. */
export function outOfBoundsReason(
  el: Pick<CanvasElement, 'x' | 'y' | 'width' | 'height'> & { type?: string; rotation?: number },
  canvas: Pick<CanvasState, 'width' | 'height'>,
): string | null {
  // The box of a turned element is not where it is seen (a long text standing at the left edge): its middle counts.
  if (turnOf(el) !== 0) {
    const [cx, cy] = [el.x + el.width / 2, el.y + el.height / 2];
    if (cx >= 0 && cy >= 0 && cx <= canvas.width && cy <= canvas.height) return null;
    return `The middle of the turned element (${Math.round(cx)}, ${Math.round(cy)}) is outside the ${canvas.width}x${canvas.height} canvas.`;
  }
  const right = el.x + el.width;
  const bottom = el.y + el.height;
  if (el.x < 0 || el.y < 0 || right > canvas.width || bottom > canvas.height) {
    return (
      `Element is outside the ${canvas.width}x${canvas.height} canvas bounds: ` +
      `box x=${el.x}..${right}, y=${el.y}..${bottom}. ` +
      `Required: x>=0, y>=0, x+width<=${canvas.width}, y+height<=${canvas.height}.`
    );
  }
  return null;
}

function assertInBounds(el: CanvasElement, canvas: CanvasState): void {
  const reason = outOfBoundsReason(el, canvas);
  if (reason) throw new CanvasError(reason);
}

/** Element ids are unique across ALL slides, so update/delete only need the id. */
function newElementId(canvas: CanvasState): string {
  let id: string;
  do {
    id = randomId('el_');
  } while (canvas.slides.some((s) => s.elements.some((e) => e.id === id)));
  return id;
}

/** Get a slide by number (default: the active slide); error if it doesn't exist. */
function resolveSlide(canvas: CanvasState, slide?: number): { slide: Slide; number: number } {
  const number = slide ?? canvas.activeSlide;
  const found = canvas.slides[number - 1];
  if (!found) {
    throw new CanvasError(
      `Slide ${number} does not exist. The canvas has ${canvas.slides.length} slide(s) (1..${canvas.slides.length}).`,
    );
  }
  return { slide: found, number };
}

/** Find an element across all slides. */
function findElement(canvas: CanvasState, id: string): { slide: Slide; number: number; index: number } {
  for (const [i, slide] of canvas.slides.entries()) {
    const index = slide.elements.findIndex((e) => e.id === id);
    if (index !== -1) return { slide, number: i + 1, index };
  }
  throw new CanvasError(`Element with id "${id}" not found.`);
}

/** A connector must link two different (non-connector) elements on the same slide. */
function assertConnectorEnds(el: CanvasElement, slide: Slide): void {
  if (el.type !== 'connector') return;
  const find = (id: string) => slide.elements.find((e) => e.id === id && e.type !== 'connector');
  if (!find(el.from) || !find(el.to)) {
    throw new CanvasError(
      'A connector needs "from" and "to" set to ids of elements (not connectors) on the same slide.',
    );
  }
  if (el.from === el.to) throw new CanvasError('A connector cannot link an element to itself.');
}

// ---- Operations (each: read file -> modify -> write file) ----

/**
 * In-process serial queue. The agent can call several tools in
 * parallel; without this, two read-modify-write operations could overwrite each other.
 */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

/** Keyframes are stored in time order. */
const byTime = <K extends { t: number }>(keys: K[]): K[] => [...keys].sort((a, b) => a.t - b.t);

/** Add an element to a slide (default: the active slide). */
export function addElement(
  input: ElementInput,
  slide?: number,
): Promise<{ element: CanvasElement; slide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const target = resolveSlide(canvas, slide);
    const element: CanvasElement = { id: newElementId(canvas), ...input, keyframes: byTime(input.keyframes ?? []) };
    assertInBounds(element, canvas);
    assertConnectorEnds(element, target.slide);
    target.slide.elements.push(element);
    await writeCanvas(canvas);
    return { element, slide: target.number };
  });
}

/** Change one element of `canvas`; `together` = the ids of all elements changed in the same action. */
function patchElement(canvas: CanvasState, id: string, patch: Partial<ElementInput>, together: ReadonlySet<string>): { element: CanvasElement; slide: number } {
  const found = findElement(canvas, id);

  // Drop undefined keys so they don't overwrite old values.
  const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  const before = found.slide.elements[found.index]!;
  const updated: CanvasElement = { ...before, ...clean };
  updated.keyframes = byTime(updated.keyframes ?? []);
  assertInBounds(updated, canvas);
  assertConnectorEnds(updated, found.slide);
  found.slide.elements[found.index] = updated;
  // A ripple, and the glow and shadow layers of older designs, travel with it and keep its timing.
  if (!before.effect) {
    const [dx, dy] = [updated.x - before.x, updated.y - before.y];
    found.slide.elements.forEach((el, i) => {
      if (!el.effect || el.from !== id || together.has(el.id)) return;
      const moved = { ...el, x: el.x + dx, y: el.y + dy };
      // A ripple runs at a moment of its own.
      found.slide.elements[i] = { ...(outOfBoundsReason(moved, canvas) ? el : moved), ...(el.effect === 'ripple' ? {} : effectTiming(updated, el.effect)) };
    });
  }
  return { element: updated, slide: found.number };
}

export function updateElement(
  id: string,
  patch: Partial<ElementInput>,
): Promise<{ element: CanvasElement; slide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const result = patchElement(canvas, id, patch, new Set([id]));
    await writeCanvas(canvas);
    return result;
  });
}

/** Change several elements in one step: all of them, or (when one change is refused) none. */
export function updateElements(changes: { id: string; patch: Partial<ElementInput> }[]): Promise<void> {
  return serial(async () => {
    const canvas = await readCanvas();
    const together = new Set(changes.map((change) => change.id));
    for (const { id, patch } of changes) patchElement(canvas, id, patch, together);
    await writeCanvas(canvas);
  });
}

/**
 * Add copies of elements to the active slide in one step, in the order given. Their `id`s are only
 * used to tell which copy a connector, glow or shadow among them belongs to; every copy gets a new one.
 */
export function addElements(copies: (ElementInput & { id: string })[]): Promise<void> {
  return serial(async () => {
    const canvas = await readCanvas();
    const { slide } = resolveSlide(canvas);
    const ids = new Map<string, string>();
    // Copies of a group are a group of their own; one element taken out of a group is in none.
    const groups = new Map<string, string>();
    for (const { group } of copies) {
      if (group && !groups.has(group)) groups.set(group, copies.filter((copy) => copy.group === group).length > 1 ? randomId('gr_') : '');
    }
    const added = copies.map((copy) => {
      const element: CanvasElement = { ...copy, id: newElementId(canvas), keyframes: byTime(copy.keyframes ?? []), ...(copy.group ? { group: groups.get(copy.group) } : {}) };
      assertInBounds(element, canvas);
      ids.set(copy.id, element.id);
      slide.elements.push(element);
      return element;
    });
    for (const element of added) {
      element.from = ids.get(element.from) ?? element.from;
      element.to = ids.get(element.to) ?? element.to;
      assertConnectorEnds(element, slide);
    }
    await writeCanvas(canvas);
  });
}

export function deleteElement(id: string): Promise<{ slide: number }> {
  return deleteElements([id]);
}

/** Delete elements in one step. */
export function deleteElements(ids: string[]): Promise<{ slide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    let slide = canvas.activeSlide;
    for (const id of ids) {
      // Deleted along with one before it (a connector, a shadow).
      if (id !== ids[0] && !canvas.slides.some((s) => s.elements.some((e) => e.id === id))) continue;
      const found = findElement(canvas, id);
      // Connector lines attached to this element are deleted too so they don't dangle; so are its glow and shadow.
      found.slide.elements = found.slide.elements.filter(
        (e) => e.id !== id && !(e.type === 'connector' && (e.from === id || e.to === id)) && !(e.effect && e.from === id),
      );
      slide = found.number;
    }
    await writeCanvas(canvas);
    return { slide };
  });
}

/**
 * Shift an element's stacking order one step within its slide:
 * "forward" = closer to the front (on top), "backward" = further back.
 */
export function reorderElement(id: string, direction: 'forward' | 'backward'): Promise<{ slide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const found = findElement(canvas, id);
    const list = found.slide.elements;
    const target = found.index + (direction === 'forward' ? 1 : -1);
    if (target >= 0 && target < list.length) {
      [list[found.index], list[target]] = [list[target]!, list[found.index]!];
      await writeCanvas(canvas);
    }
    return { slide: found.number };
  });
}

/**
 * Give an element a glow, shadow or corner marks, change them, or (null) take them off. A layer that
 * an older design has for it goes: the effect is part of the element from then on.
 */
export function setElementEffect<E extends ElementEffect>(id: string, effect: E, value: ElementEffects[E] | null): Promise<{ slide: number; replaced: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const { slide, index, number } = findElement(canvas, id);
    const { [effect]: before, ...others } = slide.elements[index]!.effects ?? {};
    const effects = value ? { ...others, [effect]: value } : others;
    const { effects: _, ...element } = slide.elements[index]!;
    slide.elements[index] = Object.keys(effects).length > 0 ? { ...element, effects } : element;
    const kept = slide.elements.filter((el) => !(el.effect === effect && el.from === id));
    const replaced = slide.elements.length - kept.length + (before ? 1 : 0);
    slide.elements = kept;
    await writeCanvas(canvas);
    return { slide: number, replaced };
  });
}

/**
 * Older designs have the glow, shadow and corners of an element as layers of their own.
 * When such a glow or shadow is on screen in the video: while the element it belongs to is. It cuts
 * in (a shadow as the element lands, a glow as it starts to appear) and is gone when the element
 * is; it is not faded or slid, so the video export can draw it once (lib/export-video.ts). If the
 * element moves by keyframes, the layer makes the same moves.
 */
export function effectTiming(
  owner: Pick<CanvasElement, 'animIn' | 'animStart' | 'animDuration' | 'animOut' | 'animEnd' | 'keyframes'>,
  effect: string,
): Pick<CanvasElement, 'animIn' | 'animStart' | 'animOut' | 'animEnd' | 'keyframes'> {
  const enters = owner.animIn !== 'none';
  const lands = effect === 'shadow' && owner.animIn !== 'appear' ? owner.animDuration * 0.6 : 0;
  return {
    animIn: enters ? 'appear' : 'none',
    animStart: enters ? Math.round((owner.animStart + lands) * 100) / 100 : 0,
    animOut: 'none',
    // Nothing is left to cast a shadow once it falls apart.
    animEnd: owner.animEnd > 0 && owner.animOut === 'pixels' ? Math.max(0.05, Math.round((owner.animEnd - outSeconds('pixels') * 0.8) * 100) / 100) : owner.animEnd,
    keyframes: owner.keyframes ?? [],
  };
}

/**
 * Put a finishing layer (lib/effects.ts) on a slide, where its kind belongs in the stack:
 * - backdrop, dots, ripple: directly above the background, in that order, under all content.
 * - vignette, grain: on top of everything (grain last).
 * Layers for which `replaces` is true are taken off first, so asking again adjusts a layer
 * instead of stacking another one.
 */
export function placeEffect(
  input: ElementInput,
  slide: number | undefined,
  replaces: (el: CanvasElement) => boolean,
): Promise<{ element: CanvasElement; slide: number; replaced: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const target = resolveSlide(canvas, slide);
    const before = target.slide.elements.length;
    const list = target.slide.elements.filter((el) => !(el.effect && replaces(el)));
    const element: CanvasElement = { id: newElementId(canvas), ...input };
    assertInBounds(element, canvas);

    const rank = (el: CanvasElement) => (isBackground(el, canvas) ? 0 : BASE_EFFECTS.indexOf(el.effect) + 1);
    let at: number;
    if (BASE_EFFECTS.includes(element.effect)) {
      // The run of background and base layers at the bottom; the new one goes after its own kind.
      let base = 0;
      while (base < list.length && (isBackground(list[base]!, canvas) || BASE_EFFECTS.includes(list[base]!.effect))) base++;
      at = base;
      while (at > 0 && rank(list[at - 1]!) > rank(element)) at--;
    } else {
      at = list.length;
      if (element.effect === 'vignette') while (at > 0 && list[at - 1]!.effect === 'grain') at--;
    }
    list.splice(at, 0, element);
    target.slide.elements = list;
    await writeCanvas(canvas);
    return { element, slide: target.number, replaced: before - (list.length - 1) };
  });
}

/**
 * Move an element to a given stacking position within its slide
 * (index 0 = backmost, last = frontmost). Used by the Layers panel.
 */
export function moveElement(id: string, index: number): Promise<{ slide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const found = findElement(canvas, id);
    const list = found.slide.elements;
    const target = Math.min(Math.max(index, 0), list.length - 1);
    if (target !== found.index) {
      const [el] = list.splice(found.index, 1);
      list.splice(target, 0, el!);
      await writeCanvas(canvas);
    }
    return { slide: found.number };
  });
}

/**
 * Clear the canvas; the size/preset stays.
 * - with `slide`   : only that slide's elements are deleted (the slide itself stays)
 * - without `slide`: start over -> ONE empty slide remains
 */
export function clearCanvas(slide?: number): Promise<{ removedElements: number; slideCount: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    let removedElements: number;
    if (slide === undefined) {
      removedElements = canvas.slides.reduce((n, s) => n + s.elements.length, 0);
      canvas.slides = [newSlide(canvas, canvas.designSystem)];
      canvas.activeSlide = 1;
    } else {
      const target = resolveSlide(canvas, slide);
      removedElements = target.slide.elements.length;
      target.slide.elements = [];
    }
    await writeCanvas(canvas);
    return { removedElements, slideCount: canvas.slides.length };
  });
}

/**
 * Add a new slide at the end and make it the active slide.
 * `copyFrom` copies another slide's elements (with new ids) — useful for keeping
 * the background/style of each carousel slide consistent. With `keep`, only those elements
 * of the source slide are copied (the shared frame), so the new slide can get its own layout;
 * the design's full-canvas finishing layers (backdrop, vignette, grain) always come along.
 */
export function addSlide(
  copyFrom?: number,
  keep?: string[],
): Promise<{ slide: number; slideCount: number; elements: CanvasElement[] }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const created = insertSlide(canvas, canvas.slides.length, copyFrom, keep);
    await writeCanvas(canvas);
    return { slide: canvas.activeSlide, slideCount: canvas.slides.length, elements: created.elements };
  });
}

/** Put a new slide (empty, or a copy) at `index` of the slides and make it the active one. */
function insertSlide(canvas: CanvasState, index: number, copyFrom?: number, keep?: string[]): Slide {
  if (canvas.slides.length >= MAX_SLIDES) {
    throw new CanvasError(`The number of slides is already at the maximum (${MAX_SLIDES}).`);
  }
  // An empty slide starts from the design system background; a copy uses its source slide's content.
  const created: Slide = copyFrom === undefined ? newSlide(canvas, canvas.designSystem) : { ...newSlide(canvas, null), elements: [] };
  // The source elements that are copied, in their original order.
  let copied: CanvasElement[] = [];
  if (copyFrom !== undefined) {
    const source = resolveSlide(canvas, copyFrom).slide;
    const missing = (keep ?? []).filter((id) => !source.elements.some((el) => el.id === id));
    if (missing.length > 0) {
      throw new CanvasError(`Slide ${copyFrom} has no element with id ${missing.map((id) => `"${id}"`).join(', ')}.`);
    }
    // The look of the design (its full-canvas finishing layers) is part of the frame whether listed or not.
    copied = keep ? source.elements.filter((el) => keep.includes(el.id) || FRAME_EFFECTS.includes(el.effect)) : source.elements;
    // A copy keeps its source's timing, so a carousel turned into a video stays even.
    created.duration = source.duration;
    created.transition = source.transition;
    for (const el of copied) {
      // ids are made one by one after the slide is added, so the uniqueness check covers earlier copies.
      created.elements.push({ ...el, id: '' });
    }
  }
  canvas.slides.splice(index, 0, created);
  if (copyFrom !== undefined) {
    // Copied elements get new ids; connector ends are mapped to those new ids.
    const renamed = new Map<string, string>();
    created.elements.forEach((el, i) => {
      el.id = newElementId(canvas);
      renamed.set(copied[i]!.id, el.id);
    });
    for (const el of created.elements) {
      if (el.type !== 'connector' && !el.effect) continue;
      el.from = renamed.get(el.from) ?? el.from;
      el.to = renamed.get(el.to) ?? el.to;
    }
  }
  canvas.activeSlide = index + 1;
  return created;
}

/** Nothing on it but its background. */
const isBlank = (slide: Slide, { width, height }: Pick<CanvasState, 'width' | 'height'>) =>
  slide.elements.every((el) => el.type === 'rect' && el.x <= 0 && el.y <= 0 && el.width >= width && el.height >= height && !el.effect);

/**
 * Put ready-made slides (lib/templates.ts) after the open slide, or in its place if it is still empty,
 * and open the first of them.
 */
export function insertSlides(slides: Slide[]): Promise<{ first: number; count: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const open = canvas.activeSlide - 1;
    const replaced = isBlank(canvas.slides[open]!, canvas) ? 1 : 0;
    if (canvas.slides.length - replaced + slides.length > MAX_SLIDES) throw new CanvasError(`This would be more than the maximum of ${MAX_SLIDES} slides.`);
    const at = open + 1 - replaced;
    const added = slides.map((slide) => ({ ...structuredClone(slide), id: randomId('sl_') }));
    canvas.slides.splice(at, replaced, ...added);
    for (const { elements } of added) {
      const ids = new Map<string, string>();
      for (const el of elements) {
        const id = newElementId(canvas);
        ids.set(el.id, id);
        el.id = id;
      }
      // Connector lines, and layers that belong to an element, go along with it.
      for (const el of elements) {
        el.from = ids.get(el.from) ?? el.from;
        el.to = ids.get(el.to) ?? el.to;
      }
    }
    canvas.slides[0]!.transition = 'none';
    canvas.activeSlide = at + 1;
    await writeCanvas(canvas);
    return { first: at + 1, count: added.length };
  });
}

/** A copy of a slide with all that is on it, its timing and its camera, right after it. */
export function duplicateSlide(slide: number): Promise<{ slide: number; slideCount: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const source = resolveSlide(canvas, slide);
    const created = insertSlide(canvas, source.number, source.number);
    created.camera = structuredClone(source.slide.camera);
    await writeCanvas(canvas);
    return { slide: canvas.activeSlide, slideCount: canvas.slides.length };
  });
}

/** Move a slide to another place: it becomes slide `to`. The slide that is open stays open. */
export function moveSlide(slide: number, to: number): Promise<{ slideCount: number; activeSlide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const source = resolveSlide(canvas, slide);
    const target = resolveSlide(canvas, to);
    const open = canvas.slides[canvas.activeSlide - 1];
    canvas.slides.splice(source.number - 1, 1);
    canvas.slides.splice(target.number - 1, 0, source.slide);
    canvas.activeSlide = Math.max(1, canvas.slides.findIndex((s) => s === open) + 1);
    if (target.number !== source.number) await writeCanvas(canvas);
    return { slideCount: canvas.slides.length, activeSlide: canvas.activeSlide };
  });
}

/**
 * Cut a video clip into scenes: the slide that holds the clip is replaced by one copy of itself
 * per segment, each playing that part of the clip for exactly its length. Whatever else is on
 * the slide is repeated on every copy. `fill` also stretches the clip over the whole canvas.
 */
export function cutClip(
  elementId: string,
  segments: { start: number; end: number }[],
  fill = false,
): Promise<{ firstSlide: number; scenes: { slide: number; start: number; duration: number; clipId: string }[]; slideCount: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const found = findElement(canvas, elementId);
    const clip = found.slide.elements[found.index]!;
    if (clip.type !== 'video' || !clip.video) throw new CanvasError(`Element "${elementId}" is not a video clip.`);
    const parts = segments
      .map((s) => ({ start: Math.max(0, s.start), end: s.end }))
      .filter((s) => s.end - s.start >= MIN_SCENE_SECONDS)
      .sort((a, b) => a.start - b.start);
    if (parts.length === 0) throw new CanvasError(`No segment is at least ${MIN_SCENE_SECONDS} seconds long.`);
    if (canvas.slides.length - 1 + parts.length > MAX_SLIDES) {
      throw new CanvasError(`That would make ${canvas.slides.length - 1 + parts.length} slides; the maximum is ${MAX_SLIDES}. Use fewer, longer segments.`);
    }
    const source = found.slide;
    const round = (n: number) => Math.round(n * 1000) / 1000;
    const created: Slide[] = [];
    const scenes: { slide: number; start: number; duration: number; clipId: string }[] = [];
    canvas.slides.splice(found.number - 1, 1); // ids of the source become free for the first copy
    for (const [i, part] of parts.entries()) {
      const slide: Slide = {
        id: i === 0 ? source.id : randomId('sl_'),
        duration: Math.min(MAX_SCENE_SECONDS, round(part.end - part.start)),
        // Cuts inside the clip are plain cuts; the first scene keeps how the slide came in.
        transition: i === 0 ? source.transition : 'none',
        camera: [],
        elements: [],
      };
      canvas.slides.splice(found.number - 1 + i, 0, slide);
      created.push(slide);
      const renamed = new Map<string, string>();
      for (const el of source.elements) {
        const copy: CanvasElement = { ...el, id: i === 0 ? el.id : '' };
        slide.elements.push(copy);
        if (i > 0) copy.id = newElementId(canvas);
        renamed.set(el.id, copy.id);
        if (el.id === clip.id) {
          copy.trimStart = round(part.start);
          if (fill) Object.assign(copy, { x: 0, y: 0, width: canvas.width, height: canvas.height });
          scenes.push({ slide: found.number + i, start: copy.trimStart, duration: slide.duration, clipId: copy.id });
        }
      }
      for (const el of slide.elements) {
        if (el.type !== 'connector') continue;
        el.from = renamed.get(el.from) ?? el.from;
        el.to = renamed.get(el.to) ?? el.to;
      }
    }
    canvas.activeSlide = found.number;
    await writeCanvas(canvas);
    return { firstSlide: found.number, scenes, slideCount: canvas.slides.length };
  });
}

/**
 * Split a scene in two at second `at`: the slide keeps what happens before it, and a new slide
 * right after it gets the rest. A video clip goes on in the second scene from where the first
 * left it, so this is how a clip is cut. Elements that are on screen across the cut are on both
 * scenes; times, keyframes and the camera are carried over so the video plays as before.
 */
export function splitScene(slide: number | undefined, at: number): Promise<{ slide: number; slideCount: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const target = resolveSlide(canvas, slide);
    const source = target.slide;
    const round = (n: number) => Math.round(n * 1000) / 1000;
    const cut = round(at);
    if (cut < MIN_SCENE_SECONDS || source.duration - cut < MIN_SCENE_SECONDS) {
      throw new CanvasError(`Both parts must be at least ${MIN_SCENE_SECONDS} seconds long: split between second ${MIN_SCENE_SECONDS} and ${round(source.duration - MIN_SCENE_SECONDS)} of this scene.`);
    }
    if (canvas.slides.length + 1 > MAX_SLIDES) throw new CanvasError(`The maximum is ${MAX_SLIDES} slides.`);

    const camera = splitCamera(source.camera ?? [], cut);
    const second: Slide = { id: randomId('sl_'), duration: round(source.duration - cut), transition: 'none', camera: camera.after, elements: [] };
    const first: CanvasElement[] = [];
    const renamed = new Map<string, string>();
    for (const el of source.elements) {
      const { from, until } = timeWindow(el);
      const keys = splitMotion(el.keyframes ?? [], cut);
      if (until > cut + 1e-6 && !(el.effect === 'ripple' && from < cut)) {
        const copy: CanvasElement = { ...el, id: newElementId(canvas), keyframes: keys.after, locked: el.locked };
        // Already on screen at the cut: it is simply there when the second scene starts.
        if (from <= cut) Object.assign(copy, { animIn: 'none', animStart: 0 });
        else copy.animStart = round(el.animStart - cut);
        if (el.animEnd > 0) copy.animEnd = round(el.animEnd - cut);
        if (el.type === 'video' && el.video) copy.trimStart = round((el.trimStart ?? 0) + cut);
        second.elements.push(copy);
        renamed.set(el.id, copy.id);
      }
      if (from < cut - 1e-6) {
        // Still on screen at the cut: it stays to the end of the first scene instead of leaving.
        first.push({ ...el, keyframes: keys.before, animEnd: until > cut ? 0 : el.animEnd });
      }
    }
    const linked = (list: CanvasElement[]) => list.filter((el) => el.type !== 'connector' || (list.some((e) => e.id === el.from) && list.some((e) => e.id === el.to)));
    for (const el of second.elements) {
      if (el.type !== 'connector' && !el.effect) continue;
      el.from = renamed.get(el.from) ?? '';
      el.to = renamed.get(el.to) ?? '';
    }
    source.elements = linked(first);
    second.elements = linked(second.elements);
    source.duration = cut;
    source.camera = camera.before;
    canvas.slides.splice(target.number, 0, second);
    canvas.activeSlide = target.number + 1;
    await writeCanvas(canvas);
    return { slide: canvas.activeSlide, slideCount: canvas.slides.length };
  });
}

/**
 * Split an element in two at second `at` of its scene: the element leaves there with a cut, and
 * a copy right above it takes over from that moment, so each part can be changed on its own.
 */
export function splitElement(id: string, at: number): Promise<{ id: string; copyId: string }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const found = findElement(canvas, id);
    const el = found.slide.elements[found.index]!;
    const cut = Math.round(at * 1000) / 1000;
    const { from, until } = timeWindow(el);
    if (cut <= from + 0.05 || cut >= Math.min(until, found.slide.duration) - 0.05) {
      throw new CanvasError('The element is not on screen at that moment: move the playhead onto its bar.');
    }
    const copy: CanvasElement = { ...el, id: newElementId(canvas), animIn: 'appear', animStart: cut, locked: false };
    Object.assign(el, { animEnd: cut, animOut: 'none' });
    found.slide.elements.splice(found.index + 1, 0, copy);
    await writeCanvas(canvas);
    return { id: el.id, copyId: copy.id };
  });
}

/** Delete one slide along with its elements. The last slide cannot be deleted. */
export function deleteSlide(slide: number): Promise<{ slideCount: number; activeSlide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const target = resolveSlide(canvas, slide);
    if (canvas.slides.length === 1) {
      throw new CanvasError('The canvas must have at least 1 slide. Use clear_canvas to empty it.');
    }
    canvas.slides.splice(target.number - 1, 1);
    // Keep the active slide pointing at the same slide when possible.
    if (canvas.activeSlide > target.number) canvas.activeSlide -= 1;
    canvas.activeSlide = Math.min(canvas.activeSlide, canvas.slides.length);
    await writeCanvas(canvas);
    return { slideCount: canvas.slides.length, activeSlide: canvas.activeSlide };
  });
}

/**
 * Several changes saved as one step: `change` edits the canvas as it is at that moment. If it
 * throws, nothing is saved.
 */
export function changeCanvas<T>(change: (canvas: CanvasState) => T): Promise<T> {
  return serial(async () => {
    const canvas = await readCanvas();
    const result = change(canvas);
    await writeCanvas(canvas);
    return result;
  });
}

/** Select the slide shown in the UI (which also becomes the default tool target). */
export function setActiveSlide(slide: number): Promise<{ activeSlide: number }> {
  return serial(async () => {
    const canvas = await readCanvas();
    canvas.activeSlide = resolveSlide(canvas, slide).number;
    await writeCanvas(canvas);
    return { activeSlide: canvas.activeSlide };
  });
}

/** Video export settings of one slide: its time on screen and/or the transition into it. */
export function setScene(
  slide: number,
  scene: { duration?: number; transition?: Transition; camera?: CameraKey[] },
): Promise<{ slide: number; duration: number; transition: Transition; camera: CameraKey[] }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const target = resolveSlide(canvas, slide);
    if (scene.duration !== undefined) target.slide.duration = durationSchema.parse(scene.duration);
    if (scene.transition !== undefined) target.slide.transition = scene.transition;
    if (scene.camera !== undefined) target.slide.camera = [...cameraSchema.parse(scene.camera)].sort((a, b) => a.t - b.t);
    await writeCanvas(canvas);
    return { slide: target.number, duration: target.slide.duration, transition: target.slide.transition, camera: target.slide.camera };
  });
}

/** Set, change (volume, start, ducking) or remove (null) the voice-over of the video. */
/** Replace the voice-over: a list of clips, one clip (the only voice now), or null = none. */
export function setVoice(voice: z.input<typeof voiceSchema> | z.input<typeof voiceSchema>[] | null): Promise<void> {
  return serial(async () => {
    const canvas = await readCanvas();
    // Parsed, so fields left out get their defaults.
    canvas.voice = voiceListSchema.parse(voice);
    await writeCanvas(canvas);
  });
}

/** Set, change (volume) or remove (null) the background music of the video. */
/** Replace the music: a list of clips, one clip (the only music now), or null = none. */
export function setMusic(music: z.input<typeof musicSchema> | z.input<typeof musicSchema>[] | null): Promise<void> {
  return serial(async () => {
    const canvas = await readCanvas();
    // Parsed, so fields left out get their defaults (and a new clip an id).
    canvas.music = musicListSchema.parse(music);
    await writeCanvas(canvas);
  });
}

/** Turn the video's subtitles on / change their look, or turn them off (null). */
export function setCaptions(captions: z.input<typeof captionsSchema> | null): Promise<void> {
  return serial(async () => {
    const canvas = await readCanvas();
    canvas.captions = captions ? captionsSchema.parse(captions) : null;
    await writeCanvas(canvas);
  });
}

/** A rect that covers the whole canvas is treated as the background. */
function isBackground(el: CanvasElement, canvas: Pick<CanvasState, 'width' | 'height'>): boolean {
  return el.type === 'rect' && el.x <= 0 && el.y <= 0 && el.x + el.width >= canvas.width && el.y + el.height >= canvas.height;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Adapt one element from the old canvas size to the new one:
 * - the background is stretched to fill the new canvas
 * - other elements are scaled uniformly (no squashing) and the whole design is centered
 */
export function fitElement(
  el: CanvasElement,
  from: Pick<CanvasState, 'width' | 'height'>,
  to: Pick<CanvasState, 'width' | 'height'>,
): CanvasElement {
  const fills = el.x <= 0 && el.y <= 0 && el.x + el.width >= from.width && el.y + el.height >= from.height;
  if (isBackground(el, from) || (fills && FRAME_EFFECTS.includes(el.effect))) return { ...el, x: 0, y: 0, width: to.width, height: to.height };
  const scale = Math.min(to.width / from.width, to.height / from.height);
  const offsetX = (to.width - from.width * scale) / 2;
  const offsetY = (to.height - from.height * scale) / 2;
  return {
    ...el,
    x: round2(offsetX + el.x * scale),
    y: round2(offsetY + el.y * scale),
    width: round2(el.width * scale),
    height: round2(el.height * scale),
    radius: round2(el.radius * scale),
    strokeWidth: round2(Math.max(1, el.strokeWidth * scale)),
    ...(el.borderWidth ? { borderWidth: round2(el.borderWidth * scale) } : {}),
    ...(el.effects ? { effects: scaleEffects(el.effects, scale) } : {}),
    keyframes: (el.keyframes ?? []).map((key) => ({ ...key, ...(key.dx === undefined ? {} : { dx: round2(key.dx * scale) }), ...(key.dy === undefined ? {} : { dy: round2(key.dy * scale) }) })),
  };
}

const scaleEffects = ({ glow, shadow, corners }: ElementEffects, scale: number): ElementEffects => ({
  ...(glow ? { glow: { ...glow, reach: round2(glow.reach * scale) } } : {}),
  ...(shadow ? { shadow: { ...shadow, blur: round2(shadow.blur * scale) } } : {}),
  ...(corners ? { corners: { ...corners, stroke: round2(corners.stroke * scale), gap: round2(corners.gap * scale) } } : {}),
});

/**
 * Change the canvas size (all slides) to a preset. Elements are never deleted.
 * - fit = false: element positions/sizes are left as they are
 * - fit = true : elements are converted too (see fitElement) so the design stays intact
 * Elements that end up out of bounds are reported via `outOfBounds`.
 */
export function setCanvasSize(
  preset: PresetId,
  options: { fit?: boolean } = {},
): Promise<{ canvas: CanvasState; outOfBounds: { id: string; slide: number }[] }> {
  return serial(async () => {
    const canvas = await readCanvas();
    const { width, height } = PRESETS[preset];
    const target = { width, height };
    const resized = canvas.width !== width || canvas.height !== height;
    const slides =
      options.fit && resized
        ? canvas.slides.map((s) => ({ ...s, elements: s.elements.map((e) => fitElement(e, canvas, target)) }))
        : canvas.slides;
    const next: CanvasState = { ...canvas, preset, width, height, slides };
    await writeCanvas(next);
    const outOfBounds = next.slides.flatMap((s, i) =>
      s.elements.filter((e) => outOfBoundsReason(e, next)).map((e) => ({ id: e.id, slide: i + 1 })),
    );
    return { canvas: next, outOfBounds };
  });
}

/** Set / replace this design's design system. Existing elements are not changed. */
export function setDesignSystem(designSystem: DesignSystem): Promise<void> {
  return serial(async () => {
    const canvas = await readCanvas();
    canvas.designSystem = designSystem;
    await writeCanvas(canvas);
  });
}
