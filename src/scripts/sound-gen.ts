/**
 * What the two Generate dialogs of the Sound tab share ("Generate a voice-over", tts.ts, and
 * "Generate music", music.ts): make a sound, listen to it, then put it on the video. Nothing on
 * the video changes until "Use on the video". The dialog may be closed while the sound is being
 * made: the button in the Sound tab then shows how far it is, and opens the dialog again.
 */
import { getRenderedCanvas, onCanvasChange } from './canvas-view.ts';
import { replaceSound, type Track } from './video.ts';

export interface MadeSound {
  src: string;
  name: string;
  duration: number;
  volume?: number;
  /** Sound effects that go with it, as a clip of their own. */
  effects?: { src: string; name: string; duration: number } | null;
}

export interface GeneratorState {
  /** A sound is being made. */
  working: boolean;
  /** The make button can be pressed (apart from `working`). */
  ready: boolean;
  /** What went wrong, or ''. */
  error: string;
}

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

/** Seconds as m:ss. */
export const clock = (seconds: number): string => {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

/** Length of the video on the canvas, in seconds. */
export const videoLength = (): number => (getRenderedCanvas()?.state.slides ?? []).reduce((sum, slide) => sum + slide.duration, 0);

export function soundGenerator(track: Track, text: { make: string; idle: string; ready: string; what: string; /** Turn a sound that was only made to listen to into a stored one, when it is used. */ keep?: (sound: MadeSound) => Promise<MadeSound> }) {
  const dialog = $<HTMLDialogElement>(`#${track}-gen`);
  const make = $<HTMLButtonElement>(`#${track}-gen-make`);
  const use = $<HTMLButtonElement>(`#${track}-gen-use`);
  const result = $(`#${track}-gen-result`);
  const resultTitle = $(`#${track}-gen-title`);
  const player = $<HTMLAudioElement>(`#${track}-gen-audio`);
  const effect = $(`#${track}-gen-effect`);
  const errorBox = $(`#${track}-gen-error`);
  const opener = $<HTMLButtonElement>(`#${track}-generate`);
  const openerLabel = $(`#${track}-generate-label`);

  let state: GeneratorState = { working: false, ready: false, error: '' };
  let made: MadeSound | null = null;
  let using = false;
  let useError = '';

  function render(next: Partial<GeneratorState> = {}): void {
    state = { ...state, ...next };
    const { working, ready } = state;
    const error = state.error || useError;
    make.disabled = working || !ready || using;
    make.classList.toggle('busy', working);
    make.textContent = working ? 'Making it…' : made ? 'Make another' : text.make;
    // One main button at a time: make the sound first, then use it.
    make.classList.toggle('primary', !made || working);
    use.hidden = !made || working;
    use.disabled = using;
    use.classList.toggle('busy', using);
    result.hidden = !made || working;
    errorBox.hidden = !error;
    errorBox.textContent = error;

    const there = getRenderedCanvas()?.state[track].length ?? 0;
    effect.textContent = working
      ? 'You can close this window, it keeps going.'
      : there === 0
        ? 'You can listen before it goes on the video.'
        : `Using it replaces ${there === 1 ? `the ${text.what}` : `all ${there} ${text.what} clips`} on the video.`;

    opener.classList.toggle('busy', working);
    openerLabel.textContent = working ? 'Making it…' : made ? text.ready : text.idle;
  }

  /** The sound that was made (its file is in Uploads already); null = none. */
  function setResult(sound: MadeSound | null, focus = true): void {
    made = sound;
    useError = '';
    if (sound) {
      resultTitle.textContent = `Ready, ${clock(sound.duration)} long`;
      player.src = sound.src;
    } else {
      player.pause();
      player.removeAttribute('src');
    }
    render();
    if (sound && focus && dialog.open) use.focus();
  }

  use.addEventListener('click', async () => {
    if (!made || using) return;
    using = true;
    useError = '';
    render();
    let done = false;
    try {
      const sound = text.keep ? await text.keep(made) : made;
      done = await replaceSound(track, sound.src, sound.name, sound.duration, sound.volume, sound.effects ?? undefined);
    } catch (err) {
      using = false;
      useError = err instanceof Error ? err.message : 'It could not be stored.';
      return render();
    }
    using = false;
    if (done) {
      dialog.close();
      setResult(null);
    } else {
      useError = 'It could not be put on the video. Wait until the agent is done, then try again.';
      render();
    }
  });
  dialog.addEventListener('close', () => player.pause());
  // A click on the backdrop closes it, as Escape does (what is typed is kept).
  dialog.addEventListener('pointerdown', (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });
  // A sound made for one design is not offered on another.
  document.addEventListener('mini-canvas:design-changed', () => setResult(null));
  onCanvasChange(() => render());

  return {
    make,
    render,
    setResult,
    open(): void {
      render();
      if (!dialog.open) dialog.showModal();
    },
  };
}
