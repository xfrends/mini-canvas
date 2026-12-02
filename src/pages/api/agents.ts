/**
 * GET /api/agents -> [{ id, label, command, available }]
 * List of supported agent CLIs and which ones are installed on this computer.
 */
import type { APIRoute } from 'astro';
import { listAgents } from '../../lib/agents.ts';
import { json } from '../../lib/http.ts';

export const prerender = false;

export const GET: APIRoute = async () => json(await listAgents());
