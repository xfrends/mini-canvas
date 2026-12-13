/**
 * Making music in the Sound tab: the server makes background music as long as the video
 * (lib/music.ts) and it becomes the video's music. Settings say how: composed on this computer
 * (free, in time with the scenes), or by a paid music service.
 */
import { getRenderedCanvas, onCanvasChange } from './canvas-view.ts';
import { reloadUploads } from './uploads.ts';
import { useMusic } from './video.ts';

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

type Engine = 'local' | 'api';
interface Api {
  ready: boolean;
  reason: string;
  providerLabel: string;
}

export function initMusic(): void {
  const mood = $<HTMLSelectElement>('#music-mood');
  const button = $<HTMLButtonElement>('#music-make');
  const note = $('#music-note');
  let working: Engine | null = null;
  let message = '';
  let failed = false;
  let api: Api | null = null;
  let engine: Engine = 'local';

  const length = () => (getRenderedCanvas()?.state.slides ?? []).reduce((sum, slide) => sum + slide.duration, 0);
  const render = (): void => {
    const state = getRenderedCanvas()?.state;
    const ready = engine === 'local' || !!api?.ready;
    button.disabled = working !== null || !state || !ready;
    button.textContent = working ? 'Making music…' : state?.music ? 'Make other music' : 'Make music for this video';
    const how =
      engine === 'local'
        ? 'On this computer (free): composed from simple synthesized instruments, in time with the scenes.'
        : api?.ready
          ? `With ${api.providerLabel} (paid): real-sounding music from a description of the mood, billed to your account. It can take a few minutes and does not follow the changes of scene.`
          : `With the API service (paid), but it is off: ${api?.reason ?? ''} Change it in the music settings below.`;
    button.title = how;
    // Music made for another length no longer ends with the video.
    const stale = !working && !failed && !message && state?.music?.name.startsWith('Music: ') && Math.abs(state.music.duration - length()) > 0.5;
    note.textContent = stale ? 'The video has changed length since this music was made. Make it again so it ends with the video.' : message || how;
    note.classList.toggle('failed', failed || !ready);
  };

  async function make(): Promise<void> {
    if (working) return;
    working = engine;
    failed = false;
    message = engine === 'api' ? 'Asking the music service. This can take a few minutes…' : '';
    render();
    let data: Record<string, unknown> = {};
    let ok = false;
    try {
      const res = await fetch('/api/music', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mood: mood.value }) });
      ok = res.ok;
      data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    } catch {
      data = { error: 'Mini Canvas could not be reached.' };
    }
    working = null;
    if (!ok) {
      failed = true;
      message = typeof data.error === 'string' ? data.error : 'The music could not be made.';
    } else {
      const made = data as { src: string; name: string; duration: number; bpm?: number; volume: number };
      await useMusic(made.src, made.name, made.duration, made.volume);
      message = made.bpm
        ? `Made at ${Math.round(made.bpm)} beats a minute, in time with the scenes. Press the button again for another tune.`
        : `Made by ${api?.providerLabel ?? 'the music service'} and cut to the length of the video. Press the button again for another tune.`;
      void reloadUploads();
    }
    render();
  }

  button.addEventListener('click', () => void make());
  onCanvasChange(render);
  render();
  // Start on the mood chosen in the Settings page, and learn whether the paid service is set up.
  const load = (): void =>
    void fetch('/api/music')
      .then((res) => res.json())
      .then((data: { settings?: { mood?: string; engine?: Engine; api?: Api } }) => {
        if (!api && data.settings?.mood && [...mood.options].some((o) => o.value === data.settings!.mood)) mood.value = data.settings.mood;
        api = data.settings?.api ?? null;
        engine = data.settings?.engine ?? 'local';
        render();
      })
      .catch(() => undefined);
  load();
  // The settings may have been changed (another tab) in the meantime.
  window.addEventListener('focus', load);
}
