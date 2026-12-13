/**
 * Left menu rail + side panel (Chat, Elements, Uploads, Text, Video / Scene, Sound, Subtitles,
 * Designs). Sound and Subtitles are offered only in a video design (video.ts hides them otherwise).
 * Clicking a tab opens its panel; clicking the active tab or the close button in the
 * panel header closes it to give the canvas more room. The last tab is remembered per browser.
 */
const STORAGE_KEY = 'mini-canvas:tab';
const DEFAULT_TAB = 'chat';
/** Phone screen breakpoint; must match the @media in app.css. */
export const MOBILE_QUERY = '(max-width: 760px)';
export const isMobile = () => window.matchMedia(MOBILE_QUERY).matches;

const side = document.querySelector<HTMLElement>('#side')!;
const tabs = [...document.querySelectorAll<HTMLButtonElement>('.rail-btn[data-tab]')];
const title = document.querySelector<HTMLElement>('#side-title')!;
const closeBtn = document.querySelector<HTMLButtonElement>('#side-close')!;
const panes = [...document.querySelectorAll<HTMLElement>('.pane[data-pane]')];

/** Show a tab, or close the side panel when `tab` is null. */
export function showTab(tab: string | null): void {
  const known = tabs.some((t) => t.dataset.tab === tab) ? tab : null;
  side.hidden = !known;
  title.textContent = tabs.find((t) => t.dataset.tab === known)?.textContent?.trim() ?? '';
  // On phones only one bottom panel fits: opening a tab closes the Properties & Layers panel.
  if (known && isMobile()) document.dispatchEvent(new CustomEvent('mini-canvas:close-panel'));
  for (const button of tabs) button.setAttribute('aria-pressed', String(button.dataset.tab === known));
  for (const pane of panes) pane.hidden = pane.dataset.pane !== known;
  try {
    localStorage.setItem(STORAGE_KEY, known ?? '');
  } catch {
    /* localStorage unavailable -> the tab is not remembered */
  }
}

export function initSidebar(): void {
  let initial: string | null = DEFAULT_TAB;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored !== null) initial = stored || null; // empty string = panel closed on purpose
  } catch {
    /* ignore */
  }
  // On phones start with the panel closed so the whole canvas is visible.
  showTab(isMobile() ? null : initial);

  for (const button of tabs) {
    button.addEventListener('click', () => {
      const active = button.getAttribute('aria-pressed') === 'true';
      showTab(active ? null : button.dataset.tab!);
    });
  }
  closeBtn.addEventListener('click', () => {
    const active = tabs.find((t) => t.getAttribute('aria-pressed') === 'true');
    showTab(null);
    active?.focus();
  });
  // Other modules (e.g. the design list) can ask to switch tabs without importing each other.
  document.addEventListener('mini-canvas:show-tab', (event) => {
    showTab((event as CustomEvent<string>).detail);
  });
}
