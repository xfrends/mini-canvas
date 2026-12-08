/** GET /api/videos/<name> -> an uploaded video clip, with byte ranges so the player can seek. */
import type { APIRoute } from 'astro';
import { videoResponse } from '../../../lib/videos.ts';

export const prerender = false;

export const GET: APIRoute = ({ params, request }) => videoResponse(params.name ?? '', request.headers.get('range'));
