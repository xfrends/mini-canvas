/**
 * Making music in the Sound tab: the server makes background music as long as the video
 * (lib/music.ts) and it becomes the video's music. Settings say how: composed on this computer
 * (free, in time with the scenes), or by a paid music service.
 */
import { getRenderedCanvas, onCanvasChange } from './canvas-view.ts';
import { reloadUploads } from './uploads.ts';
import { clock, soundGenerator, videoLength, type MadeSound } from './sound-gen.ts';

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

type Engine = 'local' | 'api';
interface Api {
  ready: boolean;
  reason: string;
  providerLabel: string;
}

export function initMusic(): void {
  const moods = [...document.querySelectorAll<HTMLInputElement>('input[name="music-mood"]')];
  const lengthNote = $('#music-length');
  const how = $('#music-how');
  const engineBox = $('#music-engine');
  const staleNote = $('#music-stale');
  /** The dialog the moods are in, opened from the Sound tab: make, listen, use. */
  const generator = soundGenerator('music', { make: 'Make the music', idle: 'Generate music', ready: 'Music ready: listen', what: 'music' });
  let working = false;
  let failure = '';
  let api: Api | null = null;
  let engine: Engine = 'local';
  /** Counts the designs opened, to drop music made for another one. */
  let design = 0;

  const render = (): void => {
    const state = getRenderedCanvas()?.state;
    const ready = engine === 'local' || !!api?.ready;
    for (const mood of moods) mood.disabled = working;
    lengthNote.textContent = ready ? `${clock(videoLength())}, as long as the video` : `${api?.providerLabel ?? 'The music service'} is not ready`;
    how.textContent =
      engine === 'local'
        ? 'On this computer, free: simple instruments, in time with the scenes.'
        : api?.ready
          ? `${api.providerLabel}, paid: billed to your account each time. Can take a few minutes.`
          : (api?.reason ?? '');
    engineBox.classList.toggle('off', !ready);
    // Music made for another length no longer ends with the video.
    const made = state?.music.length === 1 ? state.music[0] : undefined;
    staleNote.hidden = working || !made?.name.startsWith('Music: ') || Math.abs(made.duration - videoLength()) <= 0.5;
    generator.render({ working, ready: ready && !!state, error: failure });
  };

  async function make(): Promise<void> {
    if (working) return;
    working = true;
    failure = '';
    const madeFor = design;
    render();
    let data: Record<string, unknown> = {};
    let ok = false;
    try {
      const mood = moods.find((m) => m.checked)?.value;
      const res = await fetch('/api/music', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mood }) });
      ok = res.ok;
      data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    } catch {
      data = { error: 'Mini Canvas could not be reached.' };
    }
    working = false;
    if (ok) void reloadUploads();
    // Another design was opened in the meantime: the file waits in the Uploads.
    if (madeFor === design) {
      if (ok) generator.setResult(data as unknown as MadeSound);
      else failure = typeof data.error === 'string' ? data.error : 'The music could not be made.';
    }
    render();
  }

  generator.make.addEventListener('click', () => void make());
  $('#music-generate').addEventListener('click', () => {
    render();
    generator.open();
  });
  document.addEventListener('mini-canvas:design-changed', () => {
    design += 1;
    failure = '';
    render();
  });
  onCanvasChange(render);
  render();
  // Start on the mood chosen in the Settings page, and learn whether the paid service is set up.
  const load = (): void =>
    void fetch('/api/music')
      .then((res) => res.json())
      .then((data: { settings?: { mood?: string; engine?: Engine; api?: Api } }) => {
        const chosen = !api && moods.find((m) => m.value === data.settings?.mood);
        if (chosen) chosen.checked = true;
        api = data.settings?.api ?? null;
        engine = data.settings?.engine ?? 'local';
        render();
      })
      .catch(() => undefined);
  load();
  // The settings may have been changed (another tab) in the meantime.
  window.addEventListener('focus', load);
}
