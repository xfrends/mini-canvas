/**
 * A design's design system: color palette, typeface, and style notes.
 * Stored inside the design's canvas (canvas.json -> designSystem), so it moves
 * along with the design and the agent can read it via get_canvas.
 */
import { z } from 'zod';

const color = z.string().trim().min(1).max(64);

export const designSystemSchema = z.object({
  name: z.string().trim().min(1).max(80),
  /** Where the design system came from: a URL, an .md file name, or "form". Informational only. */
  source: z.string().trim().max(300).default('form'),
  colors: z.object({
    background: color.describe('Slide background color'),
    text: color.describe('Main text color'),
    primary: color.describe('Primary brand color'),
    secondary: color.describe('Supporting color'),
    accent: color.describe('Accent/emphasis color'),
  }),
  fontFamily: z.enum(['sans', 'serif', 'mono']).default('sans'),
  /** Free-form style notes (Markdown): tone, usage rules, etc. */
  notes: z.string().max(20_000).default(''),
});

export type DesignSystem = z.infer<typeof designSystemSchema>;

export const DEFAULT_COLORS: DesignSystem['colors'] = {
  background: '#ffffff',
  text: '#111827',
  primary: '#2563eb',
  secondary: '#64748b',
  accent: '#f59e0b',
};
