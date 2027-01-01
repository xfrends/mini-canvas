/**
 * GET /api/v1 -> API summary and list of endpoints.
 * Every /api/v1 endpoint needs the `Authorization: Bearer <API key>` header (see README).
 */
import type { APIRoute } from 'astro';
import { originOf } from '../../../lib/api-v1.ts';
import { json } from '../../../lib/http.ts';

export const prerender = false;

export const GET: APIRoute = ({ request, url }) =>
  json({
    name: 'Mini Canvas API',
    version: 1,
    endpoints: {
      'GET /api/v1/agents': 'The agents (CLIs, and the LLM API set up in Settings), which are available, and their models',
      'GET /api/v1/projects': 'List projects { projects: [{ id, name, designs, createdAt, updatedAt }] }',
      'POST /api/v1/projects': 'The project with this name, made if there is none { name } -> { project: { id, name }, created }',
      'GET /api/v1/designs': 'List designs',
      'POST /api/v1/designs': 'Create a design { title?, projectId?, preset?, designSystem? | designSystemUrl? }',
      'GET /api/v1/designs/:id': 'Design details + canvas contents + download links',
      'PATCH /api/v1/designs/:id': 'Rename a design and/or move it to another project { title?, projectId? } -> { design }',
      'DELETE /api/v1/designs/:id': 'Delete a design',
      'POST /api/v1/designs/:id/duplicate': 'Copy a design { title?, projectId? } -> { design, canvas }',
      'POST /api/v1/designs/:id/chat': 'Send a message { message, agent?, model?, attachments?, stream?, async? }; async: true answers at once with a job',
      'POST /api/v1/designs/:id/voice-over': 'Record a voice-over scene by scene, as a job { scenes: [{ slide, text, say? }], engine?, voice?, fitScenes? }',
      'POST /api/v1/designs/:id/music': 'Make music as long as the video, as a job { mood, energy?, bpm?, seed?, sfx?, volume?, lowerUnderVoice?, fadeIn?, fadeOut?, engine? }',
      'POST /api/v1/designs/:id/video': 'Render the MP4 video as a job { loudness? }; the sound is brought to -14 LUFS unless loudness is false',
      'GET /api/v1/jobs/:id': 'State of a chat, voice-over, music or video job, with its result once it is done',
      'DELETE /api/v1/jobs/:id': 'Stop a running chat job',
      'GET /api/v1/jobs/:id/file': 'Download the MP4 of a finished video job',
      'POST /api/v1/mcp': 'MCP server (Streamable HTTP): list_projects, list_agents, create_design, list_designs, search_images, import_image, draw_svg, upload_image, upload_media, generate, add_voice_over, add_music, get_status, cancel_job, export',
      'POST /api/v1/videos': 'Upload a video clip (raw body or multipart "file" field) ?design=&name=&folder=raw|asset|reference&shared=1',
      'POST /api/v1/audio': 'Upload music or a voice recording, same way as a video clip',
      'POST /api/v1/uploads': 'Upload an image (raw body or multipart "file" field) ?project= (shared in that project only) -> { src }',
      'POST /api/v1/images/import': 'Download an image from a public URL into the uploads { url, projectId? } -> { src, width, height }',
      'POST /api/v1/images/svg': 'Draw SVG markup into a PNG in the uploads { svg, width?, projectId? } -> { src, width, height }',
      'GET /api/v1/images/search': 'Stock photo search ?query=&orientation=&count= (needs a Pexels or Unsplash key in Settings)',
      'GET /api/v1/designs/:id/slides/:n.png': 'Download one slide as PNG (or .svg)',
      'GET /api/v1/designs/:id/download': 'Download all slides as a ZIP of PNGs',
      'GET /api/v1/designs/:id/pptx': 'Download all slides as one editable PowerPoint file (.pptx)',
      'GET /api/v1/designs/:id/video': 'Render the design as an MP4 video (each slide a scene); waits until it is done',
    },
    docs: `${originOf(request, url)}/api/v1`,
  });
