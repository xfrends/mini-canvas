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
      'GET /api/v1/agents': 'Installed agent CLIs and their models',
      'GET /api/v1/designs': 'List designs',
      'POST /api/v1/designs': 'Create a design { title?, preset?, designSystem? | designSystemUrl? }',
      'GET /api/v1/designs/:id': 'Design details + canvas contents + download links',
      'DELETE /api/v1/designs/:id': 'Delete a design',
      'POST /api/v1/designs/:id/chat': 'Send a message { message, agent?, model?, attachments?, stream? }',
      'POST /api/v1/uploads': 'Upload an image (raw body or multipart "file" field) -> { src }',
      'POST /api/v1/images/import': 'Download an image from a public URL into the uploads { url } -> { src, width, height }',
      'POST /api/v1/images/svg': 'Draw SVG markup into a PNG in the uploads { svg, width? } -> { src, width, height }',
      'GET /api/v1/images/search': 'Stock photo search ?query=&orientation=&count= (needs PEXELS_API_KEY or UNSPLASH_ACCESS_KEY)',
      'GET /api/v1/designs/:id/slides/:n.png': 'Download one slide as PNG (or .svg)',
      'GET /api/v1/designs/:id/download': 'Download all slides as a ZIP of PNGs',
      'GET /api/v1/designs/:id/pptx': 'Download all slides as one editable PowerPoint file (.pptx)',
      'GET /api/v1/designs/:id/video': 'Render the design as an MP4 video (each slide a scene); waits until it is done',
    },
    docs: `${originOf(request, url)}/api/v1`,
  });
