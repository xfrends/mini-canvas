/**
 * Text to speech for the voice-over (lib/tts.ts). Everything here is about the project of the
 * active design: the settings belong to the project, not to one design.
 *
 * GET  /api/tts -> { project, maxChars, engine, local, api, dialect, own }
 *   `engine`: "local" or "api", the one the settings say makes the voice-over.
 *   `own`: the project has saved voice settings of its own; otherwise it follows the general
 *   settings (the Settings page). GET /api/tts?scope=general reads the general settings.
 *   local: { available, reason, blocked, voices, voice, requirements, device }
 *   api:   { ready, reason, provider, hasKey, keyHint, apiUrl, model, voice, defaults }
 * POST /api/tts -> actions:
 *   { action: "speak", text, engine? }  make the voice-over with the engine of the settings
 *       (`engine` "local" | "api" overrides it); the sound file goes
 *       into the Assets folder of the uploads -> { src, duration, name, folder }
 *   { action: "script", hint? }  write the script from what the video shows, with the design's
 *       agent CLI (lib/voice-script.ts) -> { script, agent }
 *   { action: "settings", engine?, localVoice?, provider?, apiKey?, apiUrl?, model?, voice?, dialect? }
 *       change the project's settings (apiKey left out = keep it, "" = forget it) -> as GET.
 *       With `scope: "general"` the general settings are changed instead.
 *   { action: "forget", projectId }  drop that project's own settings: it follows the general ones
 *
 * The API key is stored on the server and never sent back.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { getActiveDesign, getProjectDesigns, readDesignCanvas } from '../../lib/designs.ts';
import { json, readJsonBody } from '../../lib/http.ts';
import { placeUpload } from '../../lib/library.ts';
import { GENERAL, MAX_TTS_CHARS, apiStatus, forgetSettings, localStatus, projectsWithOwnSettings, readSettings, saveSettings, settingsChangeSchema, speak } from '../../lib/tts.ts';
import { PROJECT_ID_RE } from '../../lib/designs.ts';
import { VideoError } from '../../lib/videos.ts';
import { writeVoiceScript } from '../../lib/voice-script.ts';

export const prerender = false;

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('speak'), engine: z.enum(['local', 'api']).optional(), text: z.string().max(MAX_TTS_CHARS * 2) }),
  z.object({ action: z.literal('script'), hint: z.string().max(300).default('') }),
  settingsChangeSchema.extend({ action: z.literal('settings'), scope: z.enum(['project', 'general']).default('project') }),
  z.object({ action: z.literal('forget'), projectId: z.string().regex(PROJECT_ID_RE) }),
]);

async function status(general = false) {
  const { project } = await getProjectDesigns();
  const [settings, local, own] = await Promise.all([readSettings(general ? GENERAL : project.id), localStatus(), projectsWithOwnSettings()]);
  return {
    project: { id: project.id, name: project.name },
    own: own.includes(project.id),
    engine: settings.engine,
    maxChars: MAX_TTS_CHARS,
    local: { ...local, voice: local.voices.includes(settings.localVoice) ? settings.localVoice : (local.voices[0] ?? '') },
    api: apiStatus(settings),
    dialect: settings.dialect,
  };
}

export const GET: APIRoute = async ({ url }) => json(await status(url.searchParams.get('scope') === 'general'));

// One voice-over at a time: the local engine uses every core it gets.
let busy = false;
let writing = false;

export const POST: APIRoute = async ({ request }) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json({ error: 'Invalid action or parameters.' }, 400);
  const body = parsed.data;
  const { project } = await getProjectDesigns();
  try {
    if (body.action === 'settings') {
      const { action: _action, scope, ...change } = body;
      await saveSettings(scope === 'general' ? GENERAL : project.id, change);
      return json(await status(scope === 'general'));
    }
    if (body.action === 'forget') {
      await forgetSettings(body.projectId);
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
        return json(await writeVoiceScript(canvas, { agent: design.agent, model: design.model }, body.hint, dialect));
      } finally {
        writing = false;
      }
    }
    if (busy) return json({ error: 'Another voice-over is still being made. Wait for it to finish.' }, 409);
    busy = true;
    try {
      const audio = await speak(project.id, body.engine ?? (await readSettings(project.id)).engine, body.text);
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
