/** GET /api/audio/<name> -> uploaded background music, with byte ranges so the player can seek. */
import type { APIRoute } from 'astro';
import { audioResponse } from '../../../lib/audio.ts';

export const prerender = false;

export const GET: APIRoute = ({ params, request }) => audioResponse(params.name ?? '', request.headers.get('range'));
