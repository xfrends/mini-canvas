/** Entry point for the browser scripts. */
import { initCanvas } from './canvas-view.ts';
import { initChat } from './chat-view.ts';
import { initDesignSystem } from './design-system.ts';
import { initEffects } from './effects.ts';
import { initStyle } from './style.ts';
import { initEditor } from './editor.ts';
import { initExport } from './export.ts';
import { initCameraGizmo } from './camera-gizmo.ts';
import { initSubtitleGizmo } from './subtitle-gizmo.ts';
import { initContextMenu } from './context-menu.ts';
import { initFonts } from './fonts.ts';
import { initHistory } from './history.ts';
import { initLayers } from './layers.ts';
import { initPropsData } from './props-data.ts';
import { initResizers } from './resize.ts';
import { initShare } from './share.ts';
import { initSheet } from './sheet.ts';
import { initSidebar } from './sidebar.ts';
import { initTemplates } from './templates.ts';
import { initToolbar } from './toolbar.ts';
import { initSlides } from './slides.ts';
import { initSocial } from './social.ts';
import { initTouch } from './touch.ts';
import { initUploads } from './uploads.ts';
import { initTimeline } from './timeline.ts';
import { initVideo } from './video.ts';
import { initMusic } from './music.ts';
import { initTts } from './tts.ts';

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
initFonts();
initCanvas();
initTouch(); // before the editor: a second finger must not reach it
initEditor();
initToolbar();
initEffects();
initStyle();
initPropsData();
initLayers();
initHistory();
initContextMenu();
initSlides();
initSubtitleGizmo();
initCameraGizmo();
initUploads();
initTemplates();
initVideo();
initTts();
initMusic();
initTimeline();
initDesignSystem();
initChat();
initExport();
initShare();
initSocial();
