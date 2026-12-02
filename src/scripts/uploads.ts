/**
 * Elements tab > Uploads: upload an image to the server, then add it to the active slide.
 * Previously uploaded images appear as a small gallery and can be reused.
 */
import { addImageElement } from './editor.ts';

const input = document.querySelector<HTMLInputElement>('#upload-input')!;
const button = input.closest<HTMLElement>('.upload')!;
const gallery = document.querySelector<HTMLElement>('#upload-list')!;

/** The image's natural size, to keep its ratio when it is added to the canvas. */
function naturalSize(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('The image could not be read.'));
    img.src = src;
  });
}

async function addToCanvas(src: string): Promise<void> {
  const { width, height } = await naturalSize(src);
  await addImageElement(src, width, height);
}

function thumbnail(src: string): HTMLButtonElement {
  const thumb = document.createElement('button');
  thumb.type = 'button';
  thumb.className = 'upload-thumb';
  thumb.title = 'Add to the active slide';
  const img = document.createElement('img');
  img.src = src;
  img.alt = 'Uploaded image';
  img.loading = 'lazy';
  thumb.append(img);
  thumb.addEventListener('click', () => void addToCanvas(src).catch((err) => window.alert(String(err.message ?? err))));
  return thumb;
}

async function loadGallery(): Promise<void> {
  try {
    const res = await fetch('/api/upload', { cache: 'no-store' });
    if (!res.ok) return;
    const files = (await res.json()) as { src: string }[];
    gallery.replaceChildren(...files.map((f) => thumbnail(f.src)));
  } catch {
    /* the gallery is only an extra; ignore failures */
  }
}

async function uploadFile(file: File): Promise<void> {
  const res = await fetch('/api/upload', {
    method: 'POST',
    headers: { 'content-type': file.type || 'application/octet-stream' },
    body: file,
  });
  const body = (await res.json().catch(() => ({}))) as { src?: string; error?: string };
  if (!res.ok || !body.src) throw new Error(body.error ?? `Failed to upload ${file.name}.`);
  await addToCanvas(body.src);
}

export function initUploads(): void {
  void loadGallery();
  input.addEventListener('change', async () => {
    const files = [...(input.files ?? [])];
    if (files.length === 0) return;
    button.classList.add('busy');
    try {
      for (const file of files) await uploadFile(file);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err));
    } finally {
      button.classList.remove('busy');
      input.value = ''; // so the same file can be picked again
      void loadGallery();
    }
  });
}
