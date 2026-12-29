/**
 * Text to speech for the voice-over (lib/tts.ts). The settings are general (the Settings page);
 * a project can only choose its own voice (the person you hear).
 *
 * GET  /api/tts -> { project, maxChars, engine, local, api, dialect, own, projectVoice, script }
 *   `script`: { designId, text, from } the voice-over script of the active design, to fill the
 *   Sound tab with: the one kept for it ("saved"), else what its voice-over says ("voice"), else "".
 *   Not with ?scope=general.
 *   `engine`: "local" or "api", the one the settings say makes the voice-over.
 *   `own`: the project chose a voice of its own (`projectVoice`: { voice, localVoice }, '' = the
 *   general one). GET /api/tts?scope=general reads the general settings.
 *   local: { available, reason, blocked, voices, voice, requirements, device }
 *   api:   { ready, reason, provider, hasKey, keyHint, apiUrl, model, voice, defaults }
 * POST /api/tts -> actions:
 *   { action: "speak", text, engine? }  make the voice-over with the engine of the settings
 *       (`engine` "local" | "api" overrides it); the sound file goes
 *       into the Assets folder of the uploads -> { src, duration, name, folder }
 *   { action: "script", hint? }  write the script from what the video shows, with the design's
 *       agent CLI (lib/voice-script.ts) -> { script, agent }; it is kept for the design
 *   { action: "save_script", designId, text }  keep the script of that design ("" forgets it)
 *   { action: "settings", scope: "general", engine?, localVoice?, provider?, apiKey?, apiUrl?, model?, voice?, dialect? }
 *       change the general settings (apiKey left out = keep it, "" = forget it) -> as GET.
 *   { action: "project_voice", voice?, localVoice? }  choose the voice of the active project
 *       ('' = use the general one) -> as GET
 *   { action: "forget", projectId }  drop that project's own voice: it uses the general one
 *
 * The API key is stored on the server and never sent back.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { requireMainUser } from '../../lib/context.ts';
import { canOpenDesign, getActiveDesign, getProjectDesigns, readDesignCanvas } from '../../lib/designs.ts';
import { json, readJsonBody } from '../../lib/http.ts';
import { placeUpload } from '../../lib/library.ts';
import {
  GENERAL,
  MAX_TTS_CHARS,
  apiStatus,
  forgetSettings,
  localStatus,
  projectsWithOwnSettings,
  readProjectVoice,
  readSettings,
  saveProjectVoice,
  saveSettings,
  settingsChangeSchema,
  speak,
} from '../../lib/tts.ts';
import { PROJECT_ID_RE } from '../../lib/designs.ts';
import { VideoError } from '../../lib/videos.ts';
import { readSavedScript, saveScript, voiceOverText, writeVoiceScript } from '../../lib/voice-script.ts';
import { DESIGN_ID_RE } from '../../lib/designs.ts';

export const prerender = false;

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('speak'), engine: z.enum(['local', 'api']).optional(), text: z.string().max(MAX_TTS_CHARS * 2) }),
  z.object({ action: z.literal('script'), hint: z.string().max(300).default('') }),
  z.object({ action: z.literal('save_script'), designId: z.string().regex(DESIGN_ID_RE), text: z.string().max(MAX_TTS_CHARS * 2) }),
  settingsChangeSchema.extend({ action: z.literal('settings'), scope: z.literal('general') }),
  z.object({ action: z.literal('project_voice'), voice: z.string().max(120).optional(), localVoice: z.string().max(80).optional() }),
  z.object({ action: z.literal('forget'), projectId: z.string().regex(PROJECT_ID_RE) }),
]);

async function status(general = false) {
  const project = general ? { id: GENERAL, name: '' } : (await getProjectDesigns()).project;
  const [settings, local, own, projectVoice] = await Promise.all([readSettings(project.id), localStatus(), projectsWithOwnSettings(), readProjectVoice(project.id)]);
  return {
    project: { id: project.id, name: project.name },
    own: own.includes(project.id),
    projectVoice: { voice: projectVoice.voice, localVoice: projectVoice.localVoice },
    engine: settings.engine,
    maxChars: MAX_TTS_CHARS,
    local: { ...local, voice: local.voices.includes(settings.localVoice) ? settings.localVoice : (local.voices[0] ?? '') },
    api: apiStatus(settings),
    dialect: settings.dialect,
  };
}

/** The script to show for the active design: the one kept for it, else what its voice-over says. */
async function activeScript(): Promise<{ designId: string; text: string; from: 'saved' | 'voice' | '' }> {
  const design = await getActiveDesign();
  const saved = await readSavedScript(design.id);
  if (saved.trim()) return { designId: design.id, text: saved, from: 'saved' };
  const canvas = await readDesignCanvas(design.id);
  const heard = canvas ? await voiceOverText(canvas) : '';
  return { designId: design.id, text: heard, from: heard ? 'voice' : '' };
}

export const GET: APIRoute = async ({ url }) => {
  const general = url.searchParams.get('scope') === 'general';
  if (general) requireMainUser();
  return json({ ...(await status(general)), ...(general ? {} : { script: await activeScript() }) });
};

// One voice-over at a time: the local engine uses every core it gets.
let busy = false;
let writing = false;

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid action or parameters.' }, 400);
  const body = parsed.data;
  // The settings hold paid keys and count for everyone's projects.
  if (body.action === 'settings' || body.action === 'forget') requireMainUser();
  try {
    if (body.action === 'settings') {
      const { action: _action, scope: _scope, ...change } = body;
      await saveSettings(change);
      return json(await status(true));
    }
    if (body.action === 'forget') {
      await forgetSettings(body.projectId);
      return json({ ok: true });
    }
    const { project } = await getProjectDesigns();
    if (body.action === 'project_voice') {
      await saveProjectVoice(project.id, { voice: body.voice?.trim(), localVoice: body.localVoice?.trim() });
      return json(await status());
    }
    if (body.action === 'save_script') {
      if (!(await canOpenDesign(body.designId))) return json({ error: 'Design not found.' }, 404);
      await saveScript(body.designId, body.text);
      return json({ ok: true });
    }
    if (body.action === 'script') {
      if (writing) return json({ error: 'A script is already being written. Wait for it to finish.' }, 409);
      writing = true;
      try {
        const design = await getActiveDesign();
        const canvas = await readDesignCanvas(design.id);
        if (!canvas) return json({ error: 'Design not found.' }, 404);
        const { dialect } = await readSettings(project.id);
        const written = await writeVoiceScript(canvas, { agent: design.agent, model: design.model }, body.hint, dialect);
        await saveScript(design.id, written.script);
        return json({ ...written, designId: design.id });
      } finally {
        writing = false;
      }
    }
    if (busy) return json({ error: 'Another voice-over is still being made. Wait for it to finish.' }, 409);
    busy = true;
    try {
      const audio = await speak(project.id, body.engine ?? (await readSettings(project.id)).engine, body.text);
      await saveScript((await getActiveDesign()).id, body.text); // the script the voice-over was made from
      const folder = await placeUpload(audio.src, 'asset');
      return json({ ...audio, folder }, 201);
    } finally {
      busy = false;
    }
  } catch (err) {
    if (err instanceof VideoError) return json({ error: err.message }, err.status);
    throw err;
  }
};
