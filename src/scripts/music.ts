/**
 * Making music in the Sound tab: the server makes background music as long as the video
 * (lib/music.ts) and it becomes the video's music. Settings say how: composed on this computer
 * (free, in time with the scenes), or by a paid music service.
 *
 * On this computer it makes a few takes to choose from. Those are only for listening: a take is
 * its seed, and the one that is used is made again from it and stored then, so the Uploads do not
 * fill up with music nobody chose.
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

/** Takes made at once on this computer. */
const TAKES = 3;

interface Take {
  /** What it was made from: sent again (without `preview`) to store it. */
  request: Record<string, unknown>;
  url: string;
}

const post = (body: object) => fetch('/api/music', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const errorOf = async (res: Response): Promise<string> => {
  const data = (await res.json().catch(() => ({}))) as { error?: unknown };
  return typeof data.error === 'string' ? data.error : 'The music could not be made.';
};

export function initMusic(): void {
  const moods = [...document.querySelectorAll<HTMLInputElement>('input[name="music-mood"]')];
  const energy = $<HTMLInputElement>('#music-energy');
  const bpm = $<HTMLInputElement>('#music-bpm');
  const sfx = $<HTMLInputElement>('#music-sfx');
  const options = $('#music-options');
  const takesBox = $('#music-takes');
  const kept = $('#music-kept');
  const lengthNote = $('#music-length');
  const how = $('#music-how');
  const engineBox = $('#music-engine');
  const staleNote = $('#music-stale');
  let takes: Take[] = [];
  let chosen = 0;
  /** The take being made now; the server makes one thing at a time, so storing waits for it. */
  let making: Promise<unknown> = Promise.resolve();
  /** Counts the runs: a new one, another design or using a take stops the takes still to come. */
  let run = 0;

  /** The dialog the moods are in, opened from the Sound tab: make, listen, use. */
  const generator = soundGenerator('music', {
    make: 'Make the music',
    idle: 'Generate music',
    ready: 'Music ready: listen',
    what: 'music',
    async keep(sound) {
      const take = takes[chosen];
      if (!take) return sound; // from the paid service: stored already
      run += 1;
      renderTakes(false);
      await making;
      const res = await post(take.request).catch(() => null);
      if (!res) throw new Error('Mini Canvas could not be reached.');
      if (!res.ok) throw new Error(await errorOf(res));
      void reloadUploads();
      return (await res.json()) as MadeSound;
    },
  });
  let working = false;
  let failure = '';
  let api: Api | null = null;
  let engine: Engine = 'local';
  const mood = () => moods.find((m) => m.checked)?.value;
  /** Motion music follows the canvas move by move: it is always made on this computer. */
  const using = (): Engine => (mood() === 'motion' ? 'local' : engine);
  /** Counts the designs opened, to drop music made for another one. */
  let design = 0;

  const render = (): void => {
    const state = getRenderedCanvas()?.state;
    const ready = using() === 'local' || !!api?.ready;
    for (const input of [...moods, energy, bpm, sfx]) input.disabled = working;
    options.hidden = using() !== 'local';
    // The tempo and the effects are the movements themselves there.
    bpm.closest('label')!.hidden = sfx.closest('label')!.hidden = mood() === 'motion';
    lengthNote.textContent = ready ? `${clock(videoLength())}, as long as the video` : `${api?.providerLabel ?? 'The music service'} is not ready`;
    how.textContent =
      using() === 'local'
        ? `On this computer, free: ${mood() === 'motion' ? 'every movement is played as a sound' : 'composed to the scenes'}, ${TAKES} takes to choose from.`
        : api?.ready
          ? `${api.providerLabel}, paid: billed to your account each time. Can take a few minutes.`
          : (api?.reason ?? '');
    engineBox.classList.toggle('off', !ready);
    // Music made for another length no longer ends with the video.
    const made = state?.music.find((clip) => clip.name.startsWith('Music: '));
    staleNote.hidden = working || !made || made.length > 0 || Math.abs(made.duration - videoLength()) <= 0.5;
    generator.render({ working, ready: ready && !!state, error: failure });
  };

  const choose = (index: number, focus: boolean): void => {
    chosen = index;
    generator.setResult({ src: takes[index]!.url, name: '', duration: videoLength() }, focus);
  };
  const renderTakes = (coming: boolean): void => {
    takesBox.hidden = takes.length === 0;
    kept.textContent = takes.length > 0 ? 'The take you use is kept in the Sound tab.' : 'Also kept in the Sound tab.';
    takesBox.replaceChildren(
      ...takes.map((_, i) => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        Object.assign(input, { type: 'radio', name: 'music-take', checked: i === chosen });
        input.addEventListener('change', () => choose(i, false));
        label.append(input, `Take ${i + 1}`);
        return label;
      }),
      ...(coming ? [Object.assign(document.createElement('span'), { className: 'muted', textContent: 'Making another…' })] : []),
    );
  };
  const dropTakes = (): void => {
    run += 1;
    for (const take of takes) URL.revokeObjectURL(take.url);
    takes = [];
    chosen = 0;
    renderTakes(false);
  };

  /** Make the takes one after another; the first can be heard while the others are made. */
  async function makeTakes(request: Record<string, unknown>): Promise<void> {
    const mine = run;
    for (let i = 0; i < TAKES; i++) {
      const seed = Math.floor(Math.random() * 2 ** 31);
      const made = post({ ...request, seed, preview: true }).then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : Promise.reject(new Error(await errorOf(res)))));
      making = made.catch(() => undefined);
      let url: string;
      try {
        url = await made;
      } catch (err) {
        // A later take that fails leaves the ones there are.
        if (mine === run && takes.length === 0) failure = err instanceof TypeError ? 'Mini Canvas could not be reached.' : (err as Error).message;
        if (mine === run) renderTakes(false);
        return;
      }
      if (mine !== run) return URL.revokeObjectURL(url);
      takes.push({ request: { ...request, seed }, url });
      renderTakes(i < TAKES - 1);
      if (i === 0) {
        working = false;
        choose(0, true);
        render();
      }
    }
  }

  async function make(): Promise<void> {
    if (working) return;
    working = true;
    failure = '';
    const madeFor = design;
    dropTakes();
    const mine = run;
    render();
    const motion = mood() === 'motion';
    if (using() === 'local') {
      await making; // of the run before
      const tempo = Number(bpm.value);
      await makeTakes({ engine: 'local', mood: mood(), energy: Number(energy.value) / 100, ...(!motion && tempo >= 50 && tempo <= 180 ? { bpm: tempo } : {}), sfx: sfx.checked });
    } else {
      const asked = post({ mood: mood(), sfx: sfx.checked }).catch(() => null);
      making = asked;
      const res = await asked;
      if (res?.ok) void reloadUploads();
      // Another design was opened in the meantime: the file waits in the Uploads.
      if (madeFor === design) {
        if (res?.ok) generator.setResult((await res.json()) as MadeSound);
        else failure = res ? await errorOf(res) : 'Mini Canvas could not be reached.';
      }
    }
    // A newer run, or another design, has its own say about this.
    if (mine !== run) return;
    working = false;
    render();
  }

  for (const input of moods) input.addEventListener('change', render);
  generator.make.addEventListener('click', () => void make());
  $('#music-generate').addEventListener('click', () => {
    render();
    generator.open();
  });
  document.addEventListener('mini-canvas:design-changed', () => {
    design += 1;
    failure = '';
    working = false;
    dropTakes();
    render();
  });
  onCanvasChange(render);
  render();
  // Start on the mood chosen in the Settings page, and learn whether the paid service is set up.
  const load = (): void =>
    void fetch('/api/music')
      .then((res) => res.json())
      .then((data: { settings?: { mood?: string; engine?: Engine; api?: Api } }) => {
        const first = !api && moods.find((m) => m.value === data.settings?.mood);
        if (first) first.checked = true;
        api = data.settings?.api ?? null;
        engine = data.settings?.engine ?? 'local';
        render();
      })
      .catch(() => undefined);
  load();
  // The settings may have been changed (another tab) in the meantime.
  window.addEventListener('focus', load);
}
