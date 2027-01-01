/**
 * JSON file storage utilities for the data/ folder.
 *
 * Folder location: the CANVAS_DATA_DIR env if set, otherwise <cwd>/data.
 * (The Astro server runs from the project root; the MCP server sets this env
 * itself based on its file location so it doesn't depend on cwd.)
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import './env.ts';

export function dataDir(): string {
  return process.env.CANVAS_DATA_DIR ?? path.join(process.cwd(), 'data');
}

export function dataPath(file: string): string {
  return path.join(dataDir(), file);
}

/** Read JSON; returns null if the file doesn't exist or its content is not valid JSON. */
export async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Write JSON atomically (write to a temp file, then rename), so
 * other readers (browser polling, MCP server) never see a half-written file.
 * `mode` = who may read it (0o600 = only this user, for keys).
 */
export async function writeJsonAtomic(file: string, value: unknown, mode?: number): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode });
  await rename(tmp, file);
}
