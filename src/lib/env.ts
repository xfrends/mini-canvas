/**
 * Loads .env into process.env. `astro dev`, `node dist/server/entry.mjs`, and tsx scripts don't
 * do this themselves. Variables already set in the shell still win.
 *
 * Import this module (`import './env.ts'`) in every module that reads process.env, so
 * .env is sure to be loaded before its values are read.
 */
import { existsSync } from 'node:fs';

if (existsSync('.env')) {
  try {
    process.loadEnvFile('.env');
  } catch (error) {
    console.warn('[env] .env could not be read:', error);
  }
}
