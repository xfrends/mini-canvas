/**
 * POST /api/v1/mcp -> MCP server over Streamable HTTP, for agents and automations (n8n's MCP
 * Client, Hermes, ...). Needs the same API key as the rest of /api/v1.
 *
 * Unlike the "canvas" MCP server (mcp-server/index.ts), which edits single elements and is meant
 * for the agent CLIs this app starts, this one works at the level of whole designs. Stateless:
 * every request gets its own server, answers are plain JSON, there are no sessions.
 */
import type { APIRoute } from 'astro';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { AGENT_IDS } from '../../../lib/agents.ts';
import { ApiError, createDesignSchema, createFromApi, jobView, listProjects, startChatJob, startMusicJob, startVideoJob, startVoiceOverJob } from '../../../lib/api-actions.ts';
import { canvasView, designView, originOf } from '../../../lib/api-v1.ts';
import { PRESETS } from '../../../lib/canvas.ts';
import { chatInputSchema } from '../../../lib/chat-runner.ts';
import { getDesigns, readDesignCanvas } from '../../../lib/designs.ts';
import { musicRequestSchema } from '../../../lib/music-track.ts';
import { MOODS, MOOD_HINTS, MOOD_IDS } from '../../../lib/music.ts';
import { renderSlidePng } from '../../../lib/render-png.ts';
import { voiceOverSchema } from '../../../lib/voice-over.ts';

export const prerender = false;

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

const text = (value: unknown): Content => ({ type: 'text', text: JSON.stringify(value, null, 2) });

/** Wrap a tool: a refused request is a tool error the agent can read, not a crash. */
function handle<A>(fn: (args: A) => Promise<Content[]>) {
  return async (args: A): Promise<{ content: Content[]; isError?: boolean }> => {
    try {
      return { content: await fn(args) };
    } catch (err) {
      if (!(err instanceof ApiError)) console.error('[mcp http]', err);
      const message = err instanceof ApiError ? err.message : 'Internal error.';
      return { content: [{ type: 'text', text: message }], isError: true };
    }
  };
}

const sizes = Object.entries(PRESETS)
  .map(([id, p]) => `"${id}" = ${p.width}x${p.height} (${p.label})`)
  .join(', ');

const designId = z.string().describe('Design id, from create_design or list_designs');

function createServer(origin: string): McpServer {
  const server = new McpServer(
    { name: 'mini-canvas', version: '1.0.0' },
    {
      instructions:
        'Makes slides, carousels, feed posts, reels and videos. Flow: create_design, then generate with a clear brief ' +
        '(returns a job), then get_status until the job is no longer "running", then export. For a video: after generate ' +
        'add_voice_over (it sets the length of the scenes), then add_music (it is as long as the video), then export mp4; each ' +
        'is a job too. One job works on a design at a time. ' +
        `Links in the answers need the header "Authorization: Bearer <API key>". Footage, music and ` +
        `voice recordings are uploaded over HTTP, not here: POST ${origin}/api/v1/videos?design=<id> or /api/v1/audio?design=<id>.`,
    },
  );

  server.registerTool(
    'list_projects',
    { description: 'List the projects (groups of designs) with their ids, most recently worked on first.', inputSchema: {}, annotations: { readOnlyHint: true } },
    handle(async () => [text((await listProjects()).projects)]),
  );

  server.registerTool(
    'create_design',
    {
      description: `Create an empty design. preset = canvas size: ${sizes}. Use generate to fill it.`,
      inputSchema: {
        title: createDesignSchema.shape.title,
        projectId: createDesignSchema.shape.projectId.describe('Project to put it in, from list_projects; default: that of the design open in the app'),
        preset: createDesignSchema.shape.preset.describe('Canvas size; default "thumbnail"'),
        designSystemUrl: createDesignSchema.shape.designSystemUrl.describe('Website to take the colors and fonts from'),
        designSystem: createDesignSchema.shape.designSystem.describe('Colors and font given directly; wins over designSystemUrl'),
      },
    },
    handle(async (args) => [text(await createFromApi(args, origin))]),
  );

  server.registerTool(
    'list_designs',
    { description: 'List the designs, newest first.', inputSchema: {}, annotations: { readOnlyHint: true } },
    handle(async () => {
      const store = await getDesigns();
      return [text(store.designs.map((design) => designView(design, store.activeId)))];
    }),
  );

  server.registerTool(
    'generate',
    {
      description:
        'Tell the design agent in plain language what to make or change in a design: purpose, audience, the text that must ' +
        'appear, number of slides; say so when it is a video or reel (scene lengths, music). Returns a job at once; the work ' +
        'takes from 30 seconds to many minutes. Call again on the same design to refine it: the agent remembers.',
      inputSchema: {
        designId,
        message: chatInputSchema.shape.message,
        agent: z.enum(AGENT_IDS).optional().describe("Agent CLI to use; default: the design's"),
        model: chatInputSchema.shape.model.describe('Model id of that agent; leave out for the default'),
        images: z.array(z.string()).max(6).optional().describe('`src` values of images uploaded through /api/v1/uploads or /api/v1/images/import'),
      },
    },
    handle(async ({ designId: id, images, ...rest }) => {
      const input = chatInputSchema.safeParse({ ...rest, attachments: images?.map((src) => ({ src })) });
      if (!input.success) throw new ApiError(`Invalid input: ${input.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, 400);
      return [text(jobView(await startChatJob(id, input.data, origin), origin))];
    }),
  );

  server.registerTool(
    'add_voice_over',
    {
      description:
        'Record a voice-over for a video, one recording per scene, and put it on the video in place of the voice-over it has. ' +
        'Each recording starts 0.2 s into its scene, and by default the scenes are made as long as what is said in them. ' +
        'Returns a job at once. If a recording fails the design is not changed.',
      inputSchema: {
        designId,
        scenes: voiceOverSchema.shape.scenes.describe(
          '`slide` = its number (from 1), `text` = what is said there, `say` = the same spelled as it is pronounced, only when the voice would read `text` wrongly ("toko dot co dot id")',
        ),
        engine: voiceOverSchema.shape.engine.describe('"local" = a voice on the server, "api" = the paid service; leave it out for the one in the settings'),
        voice: voiceOverSchema.shape.voice.describe("Voice name or id; leave it out for the project's voice"),
        fitScenes: voiceOverSchema.shape.fitScenes.describe('false = keep the length of the scenes; a recording too long for its scene is then cut off'),
      },
    },
    handle(async ({ designId: id, ...input }) => [text(jobView(await startVoiceOverJob(id, input), origin))]),
  );

  server.registerTool(
    'add_music',
    {
      description:
        'Make background music exactly as long as the video and put it on the video in place of the music it has. Do this last: ' +
        'after the scenes, their animation and the voice-over are final. Returns a job at once.',
      inputSchema: {
        designId,
        ...musicRequestSchema.shape,
        mood: musicRequestSchema.shape.mood.describe(MOOD_IDS.map((id) => `"${id}" = ${MOODS[id]}: ${MOOD_HINTS[id]}`).join('; ')),
        energy: musicRequestSchema.shape.energy.describe('0 (held back) .. 1 (as full as it gets)'),
        bpm: musicRequestSchema.shape.bpm.describe('Leave it out: the tempo is then chosen to fit the scenes'),
        seed: musicRequestSchema.shape.seed.describe('The same seed on the same video gives the same music'),
        sfx: musicRequestSchema.shape.sfx.describe('true = also sound effects for what moves'),
        volume: musicRequestSchema.shape.volume.describe('0..1; default: the one in the settings'),
        lowerUnderVoice: musicRequestSchema.shape.lowerUnderVoice.describe('Turn the music down while the voice-over plays'),
        engine: musicRequestSchema.shape.engine.describe('"local" = composed on the server, "api" = the paid service; leave it out for the one in the settings'),
      },
    },
    handle(async ({ designId: id, ...input }) => [text(jobView(await startMusicJob(id, input), origin))]),
  );

  server.registerTool(
    'get_status',
    {
      description:
        'State of a job from generate, add_voice_over, add_music or export (mp4): "running", "done", "error" or "canceled". A finished ' +
        "generate has the agent's reply and the slide links in `result`, a voice-over or music what was made; a finished mp4 its download address in `file`.",
      inputSchema: {
        jobId: z.string(),
        waitSeconds: z.number().int().min(0).max(50).default(25).describe('Wait up to this long for the job to finish before answering'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ jobId, waitSeconds }) => {
      const until = Date.now() + waitSeconds * 1000;
      for (;;) {
        const job = jobView(jobId, origin);
        if (!job) throw new ApiError('No such job (it may have expired).', 404);
        if (job.status !== 'running' || Date.now() >= until) return [text(job)];
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }),
  );

  server.registerTool(
    'export',
    {
      description:
        'Get the result of a design. "png": one slide as a picture in the answer (`slide`, default 1) plus the links of all ' +
        'slides; "zip" (all PNGs) and "pptx": a download link; "mp4": starts rendering the video and returns a job for get_status.',
      inputSchema: {
        designId,
        format: z.enum(['png', 'zip', 'pptx', 'mp4']),
        slide: z.number().int().min(1).default(1).describe('Slide number, for png'),
      },
    },
    handle(async ({ designId: id, format, slide: number }) => {
      if (format === 'mp4') return [text(jobView(await startVideoJob(id), origin))];
      const canvas = await readDesignCanvas(id);
      if (!canvas) throw new ApiError('Design not found.', 404);
      const view = canvasView(origin, id, canvas);
      if (format !== 'png') return [text({ format, url: view[format] })];
      const slide = canvas.slides[number - 1];
      if (!slide) throw new ApiError(`Slide ${number} does not exist (slide count: ${canvas.slides.length}).`, 404);
      const png = await renderSlidePng(canvas, slide);
      return [
        text({ slide: number, slides: view.slides.map((s) => ({ slide: s.slide, url: s.png })) }),
        { type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png' },
      ];
    }),
  );

  return server;
}

export const POST: APIRoute = async ({ request, url }) => {
  const server = createServer(originOf(request, url));
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
};

/** No sessions and no server-sent messages: only POST is offered (as the MCP specification allows). */
export const ALL: APIRoute = () =>
  new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. Use POST.' }, id: null }), {
    status: 405,
    headers: { 'content-type': 'application/json; charset=utf-8', allow: 'POST' },
  });
