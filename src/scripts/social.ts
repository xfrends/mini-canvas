/**
 * "Post to social media" in the Share menu: the dialog that posts the open design through KontenRutin
 * (lib/kontenrutin.ts). It shows one of three parts: connect, compose, or how the post is going.
 *
 * The server does the work, so the dialog may be closed meanwhile; opened again it shows the post that
 * is still on its way. What was typed stays until another design is opened.
 */
import type { Account, Post, PostJob, Submission } from '../lib/kontenrutin.ts';

type Platform = Account['platforms'][number];
type PlatformId = keyof Submission['captions'];
interface View {
  connected: boolean;
  service: string;
  offer: string;
  design: { id: string; title: string; video: boolean; pictures: number; seconds: number; width: number; height: number };
  job: PostJob | null;
  account?: Account;
  notice?: string;
  error?: string;
}

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const dialog = $<HTMLDialogElement>('#post-dialog');
const parts = { load: $('#post-load'), connect: $('#post-connect'), compose: $('#post-compose'), progress: $('#post-progress') };
const errorNote = $('#post-error');
const tokenInput = $<HTMLInputElement>('#post-token');
const list = $('#post-platforms');
const captionsBox = $('#post-captions');
const splitBox = $<HTMLInputElement>('#post-split');
const titleInput = $<HTMLInputElement>('#post-title');
const altInput = $<HTMLInputElement>('#post-alt');
const privacy = $<HTMLSelectElement>('#post-privacy');
const timeInput = $<HTMLInputElement>('#post-time');
const connectButton = $<HTMLButtonElement>('#post-connect-button');
const sendButton = $<HTMLButtonElement>('#post-send');
const againButton = $<HTMLButtonElement>('#post-again');

let view: View | null = null;
/** The design the fields were filled in for. */
let filledFor = '';
/** The captions by platform; '' = the one for all of them. */
let captions: Record<string, string> = {};
let following = 0;

function showPart(name: keyof typeof parts): void {
  for (const [key, part] of Object.entries(parts)) part.hidden = key !== name;
  connectButton.hidden = name !== 'connect';
  sendButton.hidden = name !== 'compose';
  if (name !== 'progress') againButton.hidden = true;
}

function showError(message = ''): void {
  errorNote.textContent = message;
  errorNote.hidden = !message;
  if (message) errorNote.scrollIntoView({ block: 'nearest' });
}

async function request<T extends { error?: string }>(address: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(address, { cache: 'no-store', ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch {
    throw new Error('Mini Canvas could not be reached.');
  }
  const data = (await res.json().catch(() => ({}))) as T;
  if (!res.ok) throw new Error(data.error ?? `Failed (${res.status}).`);
  return data;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function anchor(text: string, href: string): HTMLAnchorElement {
  const a = element('a', text);
  Object.assign(a, { href, target: '_blank', rel: 'noopener noreferrer' });
  return a;
}

// ---------- Compose ----------

/** Why a platform cannot be chosen for this design; '' = it can. */
function obstacle(platform: Platform): string {
  if (!platform.ready) return platform.reason ?? 'Not connected.';
  const { video, pictures } = view!.design;
  if (video || pictures <= platform.images) return '';
  return platform.images === 0 ? 'Takes videos only.' : `Takes at most ${platform.images} pictures.`;
}

const chosen = (): Platform[] => {
  const ids = new Set([...list.querySelectorAll<HTMLInputElement>('input:checked')].map((input) => input.value));
  return view?.account?.platforms.filter((p) => ids.has(p.platform)) ?? [];
};
const captionOf = (id: string) => captions[splitBox.checked ? id : ''] ?? '';

function captionField(id: string, label: string, limit: number): HTMLElement {
  const field = element('label', '', 'post-field');
  const head = element('span', '', 'post-label');
  const count = element('small', '', 'muted');
  const area = element('textarea');
  area.rows = 4;
  area.value = captions[id] ?? '';
  const update = (): void => {
    captions[id] = area.value;
    const length = area.value.trim().length;
    count.textContent = `${length} / ${limit}`;
    count.classList.toggle('over', length > limit);
  };
  area.addEventListener('input', update);
  update();
  head.append(element('span', label), count);
  field.append(head, area);
  return field;
}

/** Redraw what depends on the chosen platforms. */
function showFields(): void {
  const on = chosen();
  const has = (id: PlatformId) => on.some((p) => p.platform === id);
  $('#post-split-row').hidden = on.length < 2;
  if (splitBox.checked && on.length > 0) {
    for (const { platform } of on) captions[platform] ??= captions[''] ?? '';
    captionsBox.replaceChildren(...on.map((p) => captionField(p.platform, `Caption for ${p.label}`, p.caption_limit)));
  } else {
    // One caption has to fit every platform it goes to.
    const limits = (on.length > 0 ? on : (view?.account?.platforms ?? [])).map((p) => p.caption_limit);
    captionsBox.replaceChildren(captionField('', 'Caption', Math.min(...limits)));
  }
  $('#post-youtube').hidden = !has('youtube');
  $('#post-tiktok').hidden = !has('tiktok');
  $('#post-privacy-row').hidden = privacy.options.length < 2;
}

function showTime(): void {
  const later = $<HTMLInputElement>('#post-later').checked;
  $('#post-time-row').hidden = !later;
  sendButton.textContent = later ? 'Schedule' : 'Post now';
}

/** Date and time the way an <input type="datetime-local"> writes them, in the time of this computer. */
const localTime = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function compose(): void {
  const { account, design } = view!;
  showPart('compose');
  if (filledFor !== design.id) {
    filledFor = design.id;
    captions = {};
    $<HTMLFormElement>('#post-form').reset();
    // The name of a design nobody named is not a title to publish.
    titleInput.value = design.title === 'New design' ? '' : design.title.slice(0, 100);
    list.replaceChildren();
  }
  const length = `${Math.floor(design.seconds / 60)}:${String(design.seconds % 60).padStart(2, '0')}`;
  $('#post-media').textContent = `${design.video ? `Video, ${length}` : design.pictures === 1 ? '1 picture' : `Carousel, ${design.pictures} pictures`} · ${design.width} × ${design.height}`;
  $('#post-brand').textContent = account!.brand.name;

  const before = new Set(chosen().map((p) => p.platform));
  list.replaceChildren(
    ...account!.platforms.map((platform) => {
      const why = obstacle(platform);
      const label = element('label', '', 'choice');
      const input = element('input');
      Object.assign(input, { type: 'checkbox', value: platform.platform, disabled: Boolean(why), checked: !why && before.has(platform.platform) });
      const name = element('span', platform.label);
      name.append(element('small', why || (platform.username ? `@${platform.username.replace(/^@/, '')}` : 'Connected'), 'muted'));
      label.append(input, name);
      return label;
    }),
  );
  $<HTMLAnchorElement>('#post-accounts').href = account!.accounts_url;

  const levels = account!.platforms.find((p) => p.platform === 'tiktok')?.privacy_levels ?? [];
  const level = privacy.value;
  // No choice beforehand: TikTok wants the person who posts to make it.
  privacy.replaceChildren(new Option('Choose', ''), ...levels.map((l) => new Option(l.label, l.value)));
  if (levels.some((l) => l.value === level)) privacy.value = level;

  $('#post-alt-row').hidden = design.video;
  timeInput.min = localTime(new Date());
  timeInput.max = localTime(new Date(Date.now() + 90 * 86_400_000));
  timeInput.value ||= localTime(new Date(Math.ceil(Date.now() / 3_600_000 + 1) * 3_600_000));
  sendButton.disabled = !account!.subscription.active;
  showFields();
  showTime();
  if (!account!.subscription.active) showError('The KontenRutin subscription of this brand has ended. Renew it there to post.');
}

/** What is still missing, in the order of the form; or the request. */
function submission(): Submission | string {
  const on = chosen();
  if (on.length === 0) return 'Choose at least one platform.';
  const split = splitBox.checked;
  for (const p of on) {
    const length = captionOf(p.platform).trim().length;
    if (length === 0) return split ? `Write a caption for ${p.label}.` : 'Write a caption.';
    if (length > p.caption_limit) return `The caption is too long for ${p.label}: ${length} of ${p.caption_limit} characters.`;
  }
  const has = (id: PlatformId) => on.some((p) => p.platform === id);
  const kids = document.querySelector<HTMLInputElement>('[name=post-kids]:checked')?.value;
  if (has('youtube') && !titleInput.value.trim()) return 'Write a title for YouTube.';
  if (has('youtube') && !kids) return 'Answer whether the video is made for kids.';
  if (has('tiktok') && privacy.options.length > 1 && !privacy.value) return 'Choose who can see the TikTok post.';
  const later = $<HTMLInputElement>('#post-later').checked;
  const at = new Date(timeInput.value);
  if (later && !(at.getTime() > Date.now())) return 'Choose a time that is still to come.';
  return {
    designId: view!.design.id,
    title: has('youtube') ? titleInput.value : '',
    alt: view!.design.video ? '' : altInput.value,
    captions: Object.fromEntries(on.map((p) => [p.platform, captionOf(p.platform)])),
    ...(has('tiktok') && { tiktok: { privacy: privacy.value, comments: $<HTMLInputElement>('#post-comments').checked, promotion: $<HTMLInputElement>('#post-promotion').checked } }),
    ...(has('youtube') && { madeForKids: kids === 'yes' }),
    ...(later && { publishAt: at.toISOString() }),
  };
}

// ---------- On its way ----------

const STEPS = { rendering: 'Drawing the design…', uploading: 'Uploading to KontenRutin…', sending: 'Sending…' } as const;
const STATES: Record<string, string> = { published: 'Posted', failed: 'Not posted', scheduled: 'Scheduled' };

function headline(post: Post): string {
  if (post.status === 'scheduled' && post.scheduled_at) {
    return `Scheduled for ${new Date(post.scheduled_at).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}.`;
  }
  const texts: Record<string, string> = {
    publishing: 'KontenRutin is posting it. This can take a few minutes.',
    published: 'Posted.',
    partial: 'Posted on some platforms. Send the rest again from KontenRutin.',
    publish_failed: 'It could not be posted. Send it again from KontenRutin.',
  };
  return texts[post.status] ?? 'KontenRutin has it.';
}

function showJob({ status, progress, post, error }: PostJob): void {
  if (status === 'error') {
    compose();
    showError(error ?? 'The design could not be posted.');
    return;
  }
  showPart('progress');
  const bar = $<HTMLProgressElement>('#post-bar');
  const results = $('#post-results');
  const busy = status !== 'done';
  bar.hidden = !busy;
  $('#post-closing').hidden = !busy && post?.status !== 'publishing';
  $('#post-open').hidden = busy;
  againButton.hidden = busy;
  if (status !== 'done') {
    $('#post-step').textContent = STEPS[status];
    if (status === 'sending') bar.removeAttribute('value');
    else bar.value = progress;
    results.replaceChildren();
    return;
  }
  $('#post-step').textContent = headline(post!);
  $<HTMLAnchorElement>('#post-open').href = post!.url;
  results.replaceChildren(
    ...post!.platforms.map((target) => {
      const row = element('li');
      const state = element('span', STATES[post!.status === 'scheduled' ? 'scheduled' : target.status] ?? 'Posting…', target.status === 'failed' ? 'over' : 'muted');
      row.append(element('strong', target.label), target.url ? anchor('See the post', target.url) : state);
      if (target.error) row.append(element('small', target.error, 'muted'));
      return row;
    }),
  );
}

const ended = (job: PostJob) => job.status === 'error' || (job.status === 'done' && job.post?.status !== 'publishing');

/** Ask how the post is going until it is there, or the dialog is closed. */
async function follow(job: PostJob): Promise<void> {
  const mine = ++following;
  for (let misses = 0; ; ) {
    if (mine !== following || !dialog.open) return;
    showJob(job);
    if (ended(job)) return;
    await new Promise((resolve) => setTimeout(resolve, job.status === 'done' ? 5000 : 700));
    try {
      job = (await request<{ job: PostJob; error?: string }>(`/api/social/posts?id=${encodeURIComponent(job.id)}`)).job;
      misses = 0;
    } catch (err) {
      if (++misses < 5) continue;
      if (mine === following) showError((err as Error).message);
      return;
    }
  }
}

// ---------- The dialog ----------

function show(next: View): void {
  view = next;
  for (const a of dialog.querySelectorAll<HTMLAnchorElement>('[data-post-link]')) a.href = a.dataset.postLink === 'offer' ? next.offer : next.service;
  if (next.job) return void follow(next.job);
  if (next.connected) return compose();
  showPart('connect');
  showError(next.notice);
}

async function load(): Promise<void> {
  following++;
  showError();
  showPart('load');
  try {
    show(await request<View>('/api/social'));
  } catch (err) {
    showError((err as Error).message);
  }
}

/** Run what a button does, with the button off meanwhile. */
async function busy(button: HTMLButtonElement, task: () => Promise<void>): Promise<void> {
  showError();
  button.disabled = true;
  try {
    await task();
  } catch (err) {
    showError((err as Error).message);
  } finally {
    button.disabled = false;
  }
}

const connect = () =>
  busy(connectButton, async () => {
    const next = await request<View>('/api/social', { token: tokenInput.value });
    tokenInput.value = '';
    show(next);
  });

const send = () =>
  busy(sendButton, async () => {
    const body = submission();
    if (typeof body === 'string') throw new Error(body);
    const { job } = await request<{ job: PostJob; error?: string }>('/api/social/posts', body);
    void follow(job);
  });

export function initSocial(): void {
  $('#post-social').addEventListener('click', () => {
    $('#pop-share').hidePopover();
    dialog.showModal();
    void load();
  });
  $<HTMLFormElement>('#post-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!connectButton.hidden) void connect();
    else if (!sendButton.hidden && !sendButton.disabled) void send();
  });
  for (const button of dialog.querySelectorAll('[data-post-close]')) button.addEventListener('click', () => dialog.close());
  againButton.addEventListener('click', () => void load());
  list.addEventListener('change', showFields);
  splitBox.addEventListener('change', showFields);
  for (const radio of dialog.querySelectorAll('[name=post-when]')) radio.addEventListener('change', showTime);
  const leave = $<HTMLButtonElement>('#post-disconnect');
  leave.addEventListener('click', () => {
    if (window.confirm('Disconnect from KontenRutin? Posts that are scheduled there stay scheduled.')) void busy(leave, async () => show(await request<View>('/api/social', { disconnect: true })));
  });
}
