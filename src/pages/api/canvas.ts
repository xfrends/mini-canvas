/**
 * GET  /api/canvas  -> canvas state (polled by the browser every 1 second)
 * POST /api/canvas  -> actions from the UI:
 *   { action: "set_preset",   preset, fit? }  convert the size; fit = elements are adjusted too
 *   { action: "select_slide", slide }         select the slide shown
 *   { action: "add_slide" }                   add an empty slide at the end
 *   { action: "delete_slide", slide }         delete one slide
 *   { action: "duplicate_slide", slide }      a copy of a slide, right after it
 *   { action: "move_slide", slide, to }       move a slide to place `to`
 *   { action: "add_element",    element, slide? }   manual edit: add an element
 *   { action: "update_element", id, patch }         manual edit: move/resize/recolor/retext
 *   { action: "delete_element", id }                manual edit: delete an element
 *   { action: "reorder_element", id, direction }    manual edit: bring forward / send backward
 *   { action: "move_element", id, index }            Layers panel: move to a specific stack position
 *   { action: "set_design_system", designSystem }    set/replace the active design's design system
 *   { action: "set_scene", slide, duration?, transition?, camera? }  video: a slide's seconds on screen / transition in / camera keyframes
 *   { action: "set_music", music }                    video: background music: its clips [{ id, src, volume, name, start, offset, length, fadeIn, fadeOut, loop }], one clip, or null = none
 *   { action: "set_voice", voice }                    video: voice-over: its clips [{ id, src, volume, name, start, offset, length, duck, duckLevel, fadeIn, fadeOut }], one clip, or null = none
 *   { action: "set_captions", captions }              video: subtitles { size, position, color, maxWords, plate, highlight, highlightColor }, or null = off
 *   { action: "cut_clip", id, pause?, fill? }          video: cut a clip into scenes at the speaker's pauses (needs its transcript)
 *   { action: "split", at, slide?, id? }               video: split element `id` at second `at` of its scene; without `id` (or for a video clip) split the scene there, which cuts its clips
 *   { action: "add_effect", effect, slide?, target?, at?, color?, strength?, from?, everywhere? }   a finishing effect (lib/effects.ts); again = replaced; everywhere = on every slide
 *   { action: "remove_effect", effect, slide?, target? }   take it off again
 *   { action: "add_click", target, at, slide? }        video: the slide's cursor (added if there is none) clicks element `target` at second `at`
 *   { action: "undo" } / { action: "redo" }           go one change back / forward again (also undoes what the agent did)
 * Every answer carries `x-canvas-history: <undo steps>,<redo steps>`.
 * The validation rules match the MCP tools (e.g. out-of-bounds elements are rejected).
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import {
  CanvasError,
  historyCounts,
  splitElement,
  splitScene,
  stepHistory,
  addElement,
  addElements,
  addSlide,
  deleteElement,
  deleteElements,
  deleteSlide,
  duplicateSlide,
  moveSlide,
  elementInputSchema,
  elementPatchSchema,
  effectLookSchema,
  effectSchema,
  moveElement,
  presetSchema,
  readCanvas,
  reorderElement,
  setActiveSlide,
  setCanvasSize,
  setMusic,
  setCaptions,
  captionsSchema,
  setScene,
  musicSchema,
  setVoice,
  voiceSchema,
  transitionSchema,
  cameraSchema,
  MIN_SCENE_SECONDS,
  MAX_SCENE_SECONDS,
  setDesignSystem,
  slideNumberSchema,
  updateElement,
  updateElements,
} from '../../lib/canvas.ts';
import { cutClipElement } from '../../lib/auto-edit.ts';
import { addClick, addEffect, addEffectEverywhere, removeEffect } from '../../lib/effects.ts';
import { designSystemSchema } from '../../lib/design-system.ts';
import { json, readJsonBody } from '../../lib/http.ts';

export const prerender = false;

/** The canvas, with how many steps can be undone and redone in a header. */
async function answer(): Promise<Response> {
  const res = json(await readCanvas());
  const { undo, redo } = await historyCounts();
  res.headers.set('x-canvas-history', `${undo},${redo}`);
  return res;
}

export const GET: APIRoute = () => answer();

const elementId = z.string().min(1).max(64);

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('set_preset'), preset: presetSchema, fit: z.boolean().default(false) }),
  z.object({ action: z.literal('select_slide'), slide: slideNumberSchema }),
  z.object({ action: z.literal('add_slide') }),
  z.object({ action: z.literal('delete_slide'), slide: slideNumberSchema }),
  z.object({ action: z.literal('duplicate_slide'), slide: slideNumberSchema }),
  z.object({ action: z.literal('move_slide'), slide: slideNumberSchema, to: slideNumberSchema }),
  z.object({
    action: z.literal('add_element'),
    element: elementInputSchema,
    slide: slideNumberSchema.optional(),
  }),
  z.object({ action: z.literal('update_element'), id: elementId, patch: elementPatchSchema }),
  z.object({ action: z.literal('delete_element'), id: elementId }),
  // Several elements in one step (one undo).
  z.object({ action: z.literal('add_elements'), elements: z.array(elementInputSchema.extend({ id: elementId })).min(1).max(500) }),
  z.object({ action: z.literal('update_elements'), changes: z.array(z.object({ id: elementId, patch: elementPatchSchema.extend({ effects: elementInputSchema.shape.effects }) })).min(1).max(500) }),
  z.object({ action: z.literal('delete_elements'), ids: z.array(elementId).min(1).max(500) }),
  z.object({
    action: z.literal('reorder_element'),
    id: elementId,
    direction: z.enum(['forward', 'backward']),
  }),
  z.object({ action: z.literal('set_design_system'), designSystem: designSystemSchema }),
  z.object({ action: z.literal('move_element'), id: elementId, index: z.number().int().min(0) }),
  z.object({
    action: z.literal('set_scene'),
    slide: slideNumberSchema,
    duration: z.number().finite().min(MIN_SCENE_SECONDS).max(MAX_SCENE_SECONDS).optional(),
    transition: transitionSchema.optional(),
    camera: cameraSchema.optional(),
  }),
  z.object({ action: z.literal('split'), at: z.number().min(0).max(600), slide: slideNumberSchema.optional(), id: elementId.optional() }),
  z.object({
    action: z.literal('add_effect'),
    effect: effectSchema,
    slide: slideNumberSchema.optional(),
    target: elementId.optional(),
    at: z.number().min(0).max(MAX_SCENE_SECONDS).optional(),
    everywhere: z.boolean().optional(),
    ...effectLookSchema.shape,
  }),
  z.object({ action: z.literal('remove_effect'), effect: effectSchema, slide: slideNumberSchema.optional(), target: elementId.optional() }),
  z.object({ action: z.literal('add_click'), target: elementId, at: z.number().min(0).max(MAX_SCENE_SECONDS), slide: slideNumberSchema.optional() }),
  z.object({ action: z.literal('undo') }),
  z.object({ action: z.literal('redo') }),
  z.object({ action: z.literal('set_music'), music: z.union([musicSchema, z.array(musicSchema).max(50)]).nullable() }),
  z.object({ action: z.literal('set_voice'), voice: z.union([voiceSchema, z.array(voiceSchema).max(50)]).nullable() }),
  z.object({ action: z.literal('set_captions'), captions: captionsSchema.nullable() }),
  z.object({ action: z.literal('cut_clip'), id: elementId, pause: z.number().min(0.2).max(5).optional(), fill: z.boolean().optional() }),
]);

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid action or parameters.' }, 400);
  const body = parsed.data;

  try {
    switch (body.action) {
      case 'set_preset':
        await setCanvasSize(body.preset, { fit: body.fit });
        break;
      case 'select_slide':
        await setActiveSlide(body.slide);
        break;
      case 'add_slide':
        await addSlide();
        break;
      case 'delete_slide':
        await deleteSlide(body.slide);
        break;
      case 'duplicate_slide':
        await duplicateSlide(body.slide);
        break;
      case 'move_slide':
        await moveSlide(body.slide, body.to);
        break;
      case 'add_element':
        await addElement(body.element, body.slide);
        break;
      case 'update_element':
        await updateElement(body.id, body.patch);
        break;
      case 'delete_element':
        await deleteElement(body.id);
        break;
      case 'add_elements':
        await addElements(body.elements);
        break;
      case 'update_elements':
        await updateElements(body.changes);
        break;
      case 'delete_elements':
        await deleteElements(body.ids);
        break;
      case 'set_design_system':
        await setDesignSystem(body.designSystem);
        break;
      case 'move_element':
        await moveElement(body.id, body.index);
        break;
      case 'split': {
        const canvas = await readCanvas();
        const el = body.id ? canvas.slides.flatMap((s) => s.elements).find((e) => e.id === body.id) : undefined;
        if (el && !(el.type === 'video' && el.video)) await splitElement(el.id, body.at);
        else await splitScene(body.slide, body.at);
        break;
      }
      case 'add_effect':
        if (body.everywhere) await addEffectEverywhere({ effect: body.effect, color: body.color, strength: body.strength, from: body.from });
        else await addEffect({ effect: body.effect, slide: body.slide, target: body.target, at: body.at, color: body.color, strength: body.strength, from: body.from });
        break;
      case 'remove_effect':
        await removeEffect({ effect: body.effect, slide: body.slide, target: body.target });
        break;
      case 'add_click':
        await addClick({ slide: body.slide, target: body.target, at: body.at });
        break;
      case 'undo':
      case 'redo':
        await stepHistory(body.action);
        break;
      case 'set_voice':
        await setVoice(body.voice);
        break;
      case 'set_music':
        await setMusic(body.music);
        break;
      case 'set_captions':
        await setCaptions(body.captions);
        break;
      case 'cut_clip':
        await cutClipElement(body.id, { pause: body.pause, fill: body.fill });
        break;
      case 'set_scene':
        await setScene(body.slide, { duration: body.duration, transition: body.transition, camera: body.camera });
        break;
      case 'reorder_element':
        await reorderElement(body.id, body.direction);
        break;
    }
  } catch (err) {
    if (err instanceof CanvasError) return json({ error: err.message }, 400);
    throw err;
  }
  // Always return the latest state so the UI can render right away.
  return answer();
};
