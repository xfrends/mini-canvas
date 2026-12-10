/**
 * Making music in the Sound tab: the server makes background music as long as the video
 * (lib/music.ts) and it becomes the video's music. Two ways, like the voice-over: composed on
 * this computer (free, in time with the scenes), or by the paid music service set up in Settings.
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
  const local = $<HTMLButtonElement>('#music-make');
  const paid = $<HTMLButtonElement>('#music-api');
  const note = $('#music-note');
  let working: Engine | null = null;
  let message = '';
  let failed = false;
  let api: Api | null = null;

  const length = () => (getRenderedCanvas()?.state.slides ?? []).reduce((sum, slide) => sum + slide.duration, 0);
  const render = (): void => {
    const state = getRenderedCanvas()?.state;
    local.disabled = working !== null || !state;
    local.textContent = working === 'local' ? 'Making music…' : 'On this computer';
    paid.disabled = working !== null || !state || !api?.ready;
    paid.textContent = working === 'api' ? 'Making music…' : 'With API (paid)';
    paid.title = api?.ready
      ? `Made by ${api.providerLabel} from a description of the mood: it sounds like real music, costs credits there, and takes up to a few minutes. It does not follow the changes of scene.`
      : `Off: ${api?.reason ?? 'not loaded yet.'} Set it up in Settings (start page), under Music generator.`;
    // Music made for another length no longer ends with the video.
    const stale = !working && !failed && !message && state?.music?.name.startsWith('Music: ') && Math.abs(state.music.duration - length()) > 0.5;
    note.textContent = stale ? 'The video has changed length since this music was made. Make it again so it ends with the video.' : message;
    note.classList.toggle('failed', failed);
  };

  async function make(engine: Engine): Promise<void> {
    if (working) return;
    working = engine;
    failed = false;
    message = engine === 'api' ? 'Asking the music service. This can take a few minutes…' : '';
    render();
    let data: Record<string, unknown> = {};
    let ok = false;
    try {
      const res = await fetch('/api/music', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ engine, mood: mood.value }) });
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

  local.addEventListener('click', () => void make('local'));
  paid.addEventListener('click', () => void make('api'));
  onCanvasChange(render);
  render();
  // Start on the mood chosen in the Settings page, and learn whether the paid service is set up.
  const load = (): void =>
    void fetch('/api/music')
      .then((res) => res.json())
      .then((data: { settings?: { mood?: string; api?: Api } }) => {
        if (!api && data.settings?.mood && [...mood.options].some((o) => o.value === data.settings!.mood)) mood.value = data.settings.mood;
        api = data.settings?.api ?? null;
        render();
      })
      .catch(() => undefined);
  load();
  // The key may have been added in Settings (another tab) in the meantime.
  window.addEventListener('focus', load);
}
