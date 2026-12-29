/**
 * The editor inside the mobile app (mobile/): its web view cannot save a file by itself, so files
 * are handed to the app, which offers to save or share them. In a browser they are downloaded.
 *
 * Messages to the app are JSON: { type: 'file', id, name, mime, data (base64), last } for a file
 * made in the page, in parts, and { type: 'download', url, name } for one the app fetches itself.
 */
interface AppBridge {
  postMessage(message: string): void;
}

const bridge = (window as { ReactNativeWebView?: AppBridge }).ReactNativeWebView;

export const inApp = Boolean(bridge);

/** Bytes per part; a multiple of 3, so the base64 of the parts can simply be joined. */
const PART = 3 * 256 * 1024;

function toBase64(part: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('Failed to read the file.'));
    reader.readAsDataURL(part);
  });
}

/** Save a file made in the page. */
export async function saveBlob(blob: Blob, filename: string): Promise<void> {
  if (bridge) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    for (let at = 0; at === 0 || at < blob.size; at += PART) {
      const data = await toBase64(blob.slice(at, at + PART));
      bridge.postMessage(JSON.stringify({ type: 'file', id, name: filename, mime: blob.type, data, last: at + PART >= blob.size }));
    }
    return;
  }
  const url = URL.createObjectURL(blob);
  clickLink(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Download the MP4 of a finished export. */
export async function saveExport(jobId: string): Promise<void> {
  if (bridge) {
    // The app's downloader has no session cookie: it gets a link that works for a short while.
    const res = await fetch(`/api/export-video/link?id=${encodeURIComponent(jobId)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('Could not start the download.');
    const { url, name } = (await res.json()) as { url: string; name: string };
    bridge.postMessage(JSON.stringify({ type: 'download', url: new URL(url, location.href).href, name }));
    return;
  }
  // A plain link download: the browser streams the file to disk and names it from the response.
  clickLink(`/api/export-video/file?id=${encodeURIComponent(jobId)}`, '');
}

function clickLink(href: string, filename: string): void {
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
}
