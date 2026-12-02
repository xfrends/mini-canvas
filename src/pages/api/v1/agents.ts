/** GET /api/v1/agents -> [{ id, label, command, available, models }] */
import type { APIRoute } from 'astro';
import { listAgents } from '../../../lib/agents.ts';
import { json } from '../../../lib/http.ts';

export const prerender = false;

export const GET: APIRoute = async () => json(await listAgents());
