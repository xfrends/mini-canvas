/** Shared data shapes and helpers for the /api/v1 endpoints (API for other applications). */
import type { CanvasState } from './canvas.ts';
import { json } from './http.ts';
import { DESIGN_ID_RE, busyReason, getDesigns, type Design } from './designs.ts';
import './env.ts';

export const notFound = () => json({ error: 'Design not found.' }, 404);
/** Something is working on design `id` (isChatRunning in designs.ts). */
export const busy = (id: string) => json({ error: busyReason(id) }, 409);

/** A design as the API client sees it (the conversation id in the CLI is left out). */
export function designView(design: Design, activeId: string) {
  return {
    id: design.id,
    projectId: design.projectId,
    title: design.title,
    agent: design.agent,
    model: design.model,
    active: design.id === activeId,
    createdAt: design.createdAt,
    updatedAt: design.updatedAt,
  };
}

/**
 * Base address for building download and share links: CANVAS_PUBLIC_URL if set, otherwise
 * the origin the client used (Host header, plus X-Forwarded-Proto when behind a reverse proxy).
 */
export function originOf(request: Request, url: URL): string {
  const configured = process.env.CANVAS_PUBLIC_URL?.trim().replace(/\/+$/, '');
  if (configured && /^https?:\/\//.test(configured)) return configured;
  const forwarded = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const protocol = forwarded === 'https' || forwarded === 'http' ? `${forwarded}:` : url.protocol;
  return `${protocol}//${request.headers.get('host') ?? url.host}`;
}

/** Canvas summary + download links for each slide. */
export function canvasView(origin: string, designId: string, canvas: CanvasState) {
  const base = `${origin}/api/v1/designs/${designId}`;
  return {
    preset: canvas.preset,
    width: canvas.width,
    height: canvas.height,
    activeSlide: canvas.activeSlide,
    slideCount: canvas.slides.length,
    slides: canvas.slides.map((slide, i) => ({
      slide: i + 1,
      elementCount: slide.elements.length,
      duration: slide.duration,
      transition: slide.transition,
      png: `${base}/slides/${i + 1}.png`,
      svg: `${base}/slides/${i + 1}.svg`,
    })),
    zip: `${base}/download`,
    pptx: `${base}/pptx`,
    video: `${base}/video`,
  };
}

/** Find a design from the URL parameter; undefined if the id is invalid or doesn't exist. */
export async function findDesign(id: string | undefined): Promise<{ design: Design; activeId: string } | undefined> {
  if (!id || !DESIGN_ID_RE.test(id)) return undefined;
  const store = await getDesigns();
  const design = store.designs.find((s) => s.id === id);
  return design ? { design, activeId: store.activeId } : undefined;
}
