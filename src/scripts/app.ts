/** Entry point for the browser scripts. */
import { initCanvas } from './canvas-view.ts';
import { initChat } from './chat-view.ts';
import { initDesignSystem } from './design-system.ts';
import { initEditor } from './editor.ts';
import { initExport } from './export.ts';
import { initLayers } from './layers.ts';
import { initPropsData } from './props-data.ts';
import { initResizers } from './resize.ts';
import { initShare } from './share.ts';
import { initSheet } from './sheet.ts';
import { initSidebar } from './sidebar.ts';
import { initToolbar } from './toolbar.ts';
import { initUploads } from './uploads.ts';
import { initTimeline } from './timeline.ts';
import { initVideo } from './video.ts';

// Sign-in session expired (or the server restarted with another account): the API answers 401, back to sign-in.
const nativeFetch = window.fetch.bind(window);
window.fetch = async (...args) => {
  const res = await nativeFetch(...args);
  if (res.status === 401 && new URL(res.url).origin === location.origin) location.assign('/login');
  return res;
};

initSidebar();
initSheet();
initResizers();
initCanvas();
initEditor();
initToolbar();
initPropsData();
initLayers();
initUploads();
initVideo();
initTimeline();
initDesignSystem();
initChat();
initExport();
initShare();
