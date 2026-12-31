/** The page of a shared video (components/SharePlayer.astro): the player, its bar and its keys. Nothing here can change the design. */
import type { Word } from './captions.ts';
import { addFonts, loadFonts } from './faces.ts';
import { VideoPlayer } from './player.ts';
import type { CanvasState } from './render.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const { state, words } = JSON.parse($('video-data').textContent!) as { state: CanvasState; words: Record<string, Word[]> };
const [stage, start, playButton, seek, time, mute, full, bar] = [$('stage'), $<HTMLButtonElement>('start'), $<HTMLButtonElement>('play'), $<HTMLInputElement>('seek'), $('time'), $<HTMLButtonElement>('mute'), $<HTMLButtonElement>('full'), $('bar')];
const { body, documentElement: root } = document;

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

const player = new VideoPlayer(stage, state, new Map(Object.entries(words)), {
  remote: true,
  onFrame: showTime,
  onEnd: () => {
    showTime(player.total);
    sync();
  },
  onWait: (waiting) => body.classList.toggle('waiting', waiting),
});

/** Before it has played, the picture is a moment from the first scene: at 0 its elements may not be there yet. */
let begun = false;

function showTime(seconds: number): void {
  time.textContent = `${clock(seconds)} / ${clock(player.total)}`;
  seek.value = String(Math.round((seconds / player.total) * 1000));
  seek.style.setProperty('--done', `${(seconds / player.total) * 100}%`);
  seek.setAttribute('aria-valuetext', `${clock(seconds)} of ${clock(player.total)}`);
}

function sync(): void {
  body.classList.toggle('playing', player.playing);
  playButton.setAttribute('aria-label', player.playing ? 'Pause' : 'Play');
  playButton.title = `${player.playing ? 'Pause' : 'Play'} (Space)`;
  start.hidden = player.playing;
  start.setAttribute('aria-label', player.position >= player.total ? 'Play again' : 'Play');
  wake();
}

function toggle(): void {
  if (player.playing) player.pause();
  else {
    if (!begun) player.seek(0);
    begun = true;
    player.play();
  }
  sync();
}

function go(seconds: number): void {
  begun = true;
  player.seek(seconds);
  showTime(player.position);
  sync();
}

function setMuted(muted: boolean): void {
  player.muted = muted;
  body.classList.toggle('muted', muted);
  mute.setAttribute('aria-pressed', String(muted));
}

const isFull = () => Boolean(document.fullscreenElement);
function toggleFull(): void {
  if (isFull()) void document.exitFullscreen();
  else void root.requestFullscreen().catch(() => undefined);
}

// ---------- The bar goes away while the video plays and the mouse rests ----------
let hide = 0;
function wake(): void {
  body.classList.remove('idle');
  window.clearTimeout(hide);
  hide = window.setTimeout(() => {
    if (player.playing && !bar.matches(':hover') && !bar.querySelector(':focus-visible')) body.classList.add('idle');
  }, 2500);
}

playButton.addEventListener('click', toggle);
start.addEventListener('click', toggle);
stage.addEventListener('pointerup', (event) => {
  if (event.button !== 0) return;
  // With a finger there is nothing to move over the picture: the first tap brings back the bar.
  if (event.pointerType === 'touch' && player.playing && body.classList.contains('idle')) return wake();
  toggle();
});
seek.addEventListener('input', () => go((Number(seek.value) / 1000) * player.total));
mute.addEventListener('click', () => setMuted(!player.muted));
full.addEventListener('click', toggleFull);
addEventListener('pointermove', wake);
bar.addEventListener('focusin', wake);
document.addEventListener('fullscreenchange', () => full.setAttribute('aria-pressed', String(isFull())));

addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if ((event.key === ' ' || event.key === 'Enter') && (event.target as Element).closest('button, a')) return;
  const step = (by: number) => go(Math.min(player.total - 0.05, player.position + by));
  const act = (
    {
      ' ': toggle,
      k: toggle,
      ArrowRight: () => step(5),
      ArrowLeft: () => step(-5),
      Home: () => go(0),
      m: () => setMuted(!player.muted),
      f: toggleFull,
    } as Record<string, () => void>
  )[event.key.length === 1 ? event.key.toLowerCase() : event.key];
  if (!act) return;
  event.preventDefault();
  act();
});

mute.hidden = !player.hasSound;
full.hidden = !root.requestFullscreen; // iPhone
addFonts();
// Subtitles are measured before they are drawn, so their typeface must be there first.
const fonts = new Set(state.slides.flatMap((slide) => slide.elements.filter((el) => el.type === 'text').map((el) => el.fontFamily)));
void loadFonts([...fonts.add(state.captions?.font ?? 'sans')]).then(() => {
  if (!begun) player.seek(Math.min(player.total, state.slides[0]!.duration) * 0.6);
  showTime(0);
  sync();
  start.disabled = playButton.disabled = seek.disabled = false;
  body.classList.add('ready');
});
