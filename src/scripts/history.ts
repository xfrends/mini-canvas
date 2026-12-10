/**
 * Undo and redo: the two buttons in the top bar and Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y.
 *
 * The history is kept by the server (lib/canvas.ts): every change to the design is a step,
 * whoever made it, so what the agent did in the chat can be undone too. Opening another design
 * starts an empty history.
 */
import { onHistoryChange, postAction } from './canvas-view.ts';
import { flushPending } from './editor.ts';

const undoButton = document.querySelector<HTMLButtonElement>('#undo')!;
const redoButton = document.querySelector<HTMLButtonElement>('#redo')!;

let busy = false;

async function step(action: 'undo' | 'redo'): Promise<void> {
  if (busy || (action === 'undo' ? undoButton : redoButton).disabled) return;
  busy = true;
  try {
    // An edit still being typed is saved first, so it is the step that gets undone.
    await flushPending();
    await postAction({ action });
  } finally {
    busy = false;
  }
}

export function initHistory(): void {
  onHistoryChange(({ undo, redo }) => {
    undoButton.disabled = undo === 0;
    redoButton.disabled = redo === 0;
  });
  undoButton.addEventListener('click', () => void step('undo'));
  redoButton.addEventListener('click', () => void step('redo'));
  document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    // In a text field these keys undo the typing, as everywhere else.
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, dialog, [contenteditable]')) return;
    event.preventDefault();
    void step(key === 'y' || event.shiftKey ? 'redo' : 'undo');
  });
}
