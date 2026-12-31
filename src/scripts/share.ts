/**
 * The "Share link" section in the Share button's popover: turn on, copy, or turn off the
 * view-only link (/s/<token>) of the active design. Its state is reloaded each time the popover
 * opens, because the active design can change.
 */
const pop = document.querySelector<HTMLElement>('#pop-share')!;
const onBox = document.querySelector<HTMLElement>('#share-on')!;
const urlInput = document.querySelector<HTMLInputElement>('#share-url')!;
const openLink = document.querySelector<HTMLAnchorElement>('#share-open')!;
const copyButton = document.querySelector<HTMLButtonElement>('#share-copy')!;
const offButton = document.querySelector<HTMLButtonElement>('#share-off')!;
const createButton = document.querySelector<HTMLButtonElement>('#share-create')!;
const localNote = document.querySelector<HTMLElement>('#share-local')!;
const errorNote = document.querySelector<HTMLElement>('#share-error')!;

interface ShareState {
  enabled: boolean;
  url: string | null;
  local: boolean;
}

function show(state: ShareState): void {
  onBox.hidden = !state.enabled;
  createButton.hidden = state.enabled;
  urlInput.value = state.url ?? '';
  openLink.href = state.url ?? '';
  localNote.hidden = !state.local;
}

/** Fetch (GET) or change (POST { enabled }) the link state, then show it. */
async function request(enabled?: boolean): Promise<void> {
  errorNote.hidden = true;
  createButton.disabled = offButton.disabled = true;
  try {
    const res = await fetch('/api/share', {
      cache: 'no-store',
      ...(enabled === undefined
        ? {}
        : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled }) }),
    });
    const data = (await res.json()) as ShareState & { error?: string };
    if (!res.ok) throw new Error(data.error ?? `Failed (${res.status}).`);
    show(data);
  } catch (err) {
    errorNote.textContent = err instanceof Error ? err.message : String(err);
    errorNote.hidden = false;
  } finally {
    createButton.disabled = offButton.disabled = false;
  }
}

let copyTimer: number | undefined;

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(urlInput.value);
  } catch {
    // Clipboard API denied/missing: select the text so it can be copied manually.
    urlInput.select();
    return;
  }
  copyButton.textContent = 'Copied';
  window.clearTimeout(copyTimer);
  copyTimer = window.setTimeout(() => (copyButton.textContent = 'Copy'), 1500);
}

export function initShare(): void {
  pop.addEventListener('toggle', (event) => {
    if ((event as ToggleEvent).newState === 'open') void request();
  });
  createButton.addEventListener('click', () => void request(true));
  offButton.addEventListener('click', () => {
    if (window.confirm('Turn off link? Links you already shared will stop working.')) void request(false);
  });
  copyButton.addEventListener('click', () => void copy());
  urlInput.addEventListener('focus', () => urlInput.select());
}
