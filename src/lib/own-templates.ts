/**
 * Templates a user made: slides of one of their designs, kept in data/templates/<id>.json. Going into
 * a design they are fitted to its size and, unless asked otherwise, take on its colors and typeface.
 * Every user sees only their own.
 */
import { randomBytes } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import { z } from 'zod';
import { CanvasError, PRESETS, fitElement, presetSchema, readCanvas, slideSchema, type CanvasElement, type CanvasState, type Slide } from './canvas.ts';
import { currentUserId } from './context.ts';
import { designSystemSchema, type DesignSystem } from './design-system.ts';
import { isVideoDesign } from './lint.ts';
import { dataPath, readJson, writeJsonAtomic } from './store.ts';
import type { Template } from './templates.ts';

export const OWN_ID_RE = /^t[a-z0-9]{12}$/;
export const MAX_OWN = 100;
export const templateNameSchema = z.string().trim().min(1).max(60);

const storedSchema = z.object({
  id: z.string().regex(OWN_ID_RE),
  name: templateNameSchema,
  ownerId: z.string(),
  createdAt: z.string(),
  preset: presetSchema,
  /** The slides were part of a video. */
  video: z.boolean(),
  designSystem: designSystemSchema.nullable(),
  slides: z.array(slideSchema).min(1),
});
type Stored = z.infer<typeof storedSchema>;

const fileOf = (id: string) => dataPath(`templates/${id}.json`);

async function read(id: string): Promise<Stored | null> {
  if (!OWN_ID_RE.test(id)) return null;
  const parsed = storedSchema.safeParse(await readJson(fileOf(id)));
  return parsed.success && parsed.data.ownerId === currentUserId() ? parsed.data : null;
}

/** This user's templates, newest first. */
async function mine(): Promise<Stored[]> {
  const names = await readdir(dataPath('templates')).catch(() => [] as string[]);
  const all = await Promise.all(names.filter((name) => name.endsWith('.json')).map((name) => read(name.slice(0, -'.json'.length))));
  return all.filter((t) => t !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Keep the open design, or only its slide number `slide`, as a template. */
export async function saveTemplate(name: string, slide?: number): Promise<string> {
  const canvas = await readCanvas();
  const slides = slide === undefined ? canvas.slides : canvas.slides.slice(slide - 1, slide);
  if (slides.length === 0) throw new CanvasError(`Slide ${slide} does not exist.`);
  if ((await mine()).length >= MAX_OWN) throw new CanvasError(`You already have ${MAX_OWN} templates. Delete one first.`);
  const id = `t${randomBytes(6).toString('hex')}`;
  const { preset, designSystem } = canvas;
  await writeJsonAtomic(fileOf(id), { id, name: templateNameSchema.parse(name), ownerId: currentUserId(), createdAt: new Date().toISOString(), preset, video: isVideoDesign(canvas), designSystem, slides } satisfies Stored);
  return id;
}

export async function renameTemplate(id: string, name: string): Promise<boolean> {
  const stored = await read(id);
  if (stored) await writeJsonAtomic(fileOf(id), { ...stored, name: templateNameSchema.parse(name) });
  return stored !== null;
}

export async function deleteTemplate(id: string): Promise<boolean> {
  const stored = await read(id);
  if (stored) await rm(fileOf(id), { force: true });
  return stored !== null;
}

const ROLES = ['background', 'text', 'primary', 'secondary', 'accent'] as const;

/** An element in the colors and typeface of another design: what had a color of the old one gets the new one's in its place. */
function restyled(el: CanvasElement, from: DesignSystem, to: DesignSystem): CanvasElement {
  const colors = new Map<string, string>();
  for (const role of ROLES) if (!colors.has(from.colors[role].toLowerCase())) colors.set(from.colors[role].toLowerCase(), to.colors[role]);
  const of = (color: string) => colors.get(color.toLowerCase()) ?? color;
  const { glow, shadow, corners } = el.effects ?? {};
  return {
    ...el,
    fill: of(el.fill),
    fontFamily: el.fontFamily === from.fontFamily ? to.fontFamily : el.fontFamily,
    ...(el.fillTo ? { fillTo: of(el.fillTo) } : {}),
    ...(el.borderColor ? { borderColor: of(el.borderColor) } : {}),
    ...(el.animColor ? { animColor: of(el.animColor) } : {}),
    ...(el.effects ? { effects: { ...(glow ? { glow: { ...glow, fill: of(glow.fill) } } : {}), ...(shadow ? { shadow } : {}), ...(corners ? { corners: { ...corners, fill: of(corners.fill) } } : {}) } } : {}),
  };
}

/** Without what only a video has. */
const still = (slide: Slide): Slide =>
  slideSchema.parse({ id: slide.id, elements: slide.elements.map((el) => ({ ...el, animIn: 'none', animOut: 'none', animStart: 0, animEnd: 0, keyframes: [], pinned: false })) });

/** This user's templates as they would go into `canvas`; `ownLook` = in the colors and typeface they were saved with. */
export async function ownTemplatesFor(canvas: CanvasState, ownLook = false): Promise<Template[]> {
  const video = isVideoDesign(canvas);
  return (await mine()).map(({ id, name, slides, ...stored }) => {
    const from = PRESETS[stored.preset];
    const resized = from.width !== canvas.width || from.height !== canvas.height;
    const look = !ownLook && stored.designSystem && canvas.designSystem ? ([stored.designSystem, canvas.designSystem] as const) : null;
    const fitted = slides.map((slide, i): Slide => {
      const elements = slide.elements.map((el) => {
        const sized = resized ? fitElement(el, from, canvas) : el;
        return look ? restyled(sized, ...look) : sized;
      });
      const whole = { ...slide, id: `${id}-${i + 1}`, elements };
      return stored.video && !video && resized ? still(whole) : whole;
    });
    return { id, name, about: `${slides.length} slide${slides.length === 1 ? '' : 's'}, saved ${stored.createdAt.slice(0, 10)}`, slides: fitted };
  });
}
