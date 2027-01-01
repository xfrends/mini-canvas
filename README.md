# Mini Canvas + Chat Agent

A local web app: a chat panel on the left, a canvas on the right. Chat is forwarded to the
**Claude Code CLI** (`claude`), Codex or Antigravity that is already installed and signed in on this
laptop, or to an LLM API with your own key, and the agent edits the canvas through a small MCP server in this repo. A design can be a single
image, a carousel, a slide deck, or a short video for YouTube, Reels and Shorts with animated
elements, a camera, clips, subtitles, a voice-over read from a script and background music made
for the video. Slides and videos each get their own editor: a slide strip for slides, a
timeline for videos. Designs are grouped in projects, and the pictures, clips and
music you upload sit in folders that tell the agent what to follow and what to use.

## Results

Both designs below were made by the agent from a chat prompt and exported as PNG.

A 7-slide deck (1200 × 675):

![7-slide deck made by the agent](docs/screenshots/result-slide.png)

A 6-slide Instagram feed carousel (1080 × 1440):

![6-slide feed carousel made by the agent](docs/screenshots/result-feed.png)

A 46-second reel for Reels / Shorts (1080 × 1920), built and exported in the video editor:
[docs/videos/reel-fitur-video.mp4](docs/videos/reel-fitur-video.mp4).

## Screenshots

**Start page.** Projects on the left, every design as a card on the right; click a card to open it.

![Start page with the list of projects and designs as cards](docs/screenshots/ui-home.png)

**Chat.** Ask the agent to build or change the design; its replies stay in the panel next to the canvas.

![Chat panel with a conversation next to the canvas](docs/screenshots/ui-chat.png)

**Uploads.** Images, video and music in the References, Assets and Raw video folders; the agent
is told what is in each and how to use it. **This design** holds the open design's own files,
**Shared** the ones every design of the project uses. Click a file to choose what to do with it.

![Uploads menu with the This design and Shared tabs, and the menu of one picture, next to a Reels canvas](docs/screenshots/ui-uploads.png)

**Elements.** Shapes, lines, flowchart and network items to add by hand; the selected
element can be edited in the toolbar and in the Properties + Layers panel.

![Elements panel with a flowchart node selected](docs/screenshots/ui-elements.png)

**Text.** Heading and body presets, with font, size and style controls in the toolbar.

![Text panel with a title selected](docs/screenshots/ui-text.png)

**Designs.** The designs of the open project, each kept with its own canvas, slides and design system.

![Designs panel listing saved designs](docs/screenshots/ui-designs.png)

**Video editor.** Elements, subtitles, voice-over and music as rows in the timeline under the
canvas, for one scene or (as here) the whole video. Voice-over and music are clips to move, trim
and split; the selected one has its settings on the right. The Sound tab on the left lists the
recordings and music to use, and generates new ones.

![Video editor: the Sound tab, a Reels canvas, and the timeline of the whole video with split voice-over and music](docs/screenshots/ui-video.png)

## Prerequisites

- Node.js 22 or newer
- Claude Code CLI installed, on `PATH`, and signed in (`claude` runs in the terminal); or Codex or
  Antigravity; or no CLI and the key of an LLM API (see "An LLM API instead of a CLI")
- Optional, for video: `ffmpeg` and `ffprobe` on `PATH` (uploading clips and exporting MP4)
- Optional, for subtitles and automatic cuts: speech-to-text. Either run
  `scripts/install-whisper.sh` once (builds [whisper.cpp](https://github.com/ggml-org/whisper.cpp)
  and downloads a ~570 MB model into `~/.local/share/mini-canvas/whisper/`; free, nothing leaves
  the computer, but on a laptop without a GPU it takes longer than the clip itself), or add
  the key of an OpenAI-compatible transcription service in Settings
- Optional, for a voice-over made on this computer: run `scripts/install-piper.sh` once
  ([Piper](https://github.com/rhasspy/piper)); or use a paid voice service, set up in Settings.
  Background music needs nothing installed

## Install & run

```bash
npm install
npm run dev        # open http://127.0.0.1:4321
```

Production mode (still a single Node process):

```bash
npm run build
npm start          # node dist/server/entry.mjs on 127.0.0.1:4321
```

To put it on a server with HTTPS, see [DEPLOY.md](DEPLOY.md) (in Indonesian).

Run the commands from the project root — the server uses the current working directory to
find `mcp.json`, `CLAUDE.md`, and `data/`.

Other commands:

- `npm test`: the tests in `test/`, about 10 seconds. Needs ffmpeg; never touches `data/`.
- `npm run test:ui`: the editor in a real browser (Playwright), at desktop and phone size, about 20 seconds. Uses the Chrome, Chromium or Brave that is
  installed, or the one in `UI_BROWSER=<path>`; without any, run `npx playwright install chromium` first.
- `npm run typecheck`: tsc.
- `npm run mcp`: run the MCP server on its own for debugging.

GitHub runs both kinds of tests for every pull request.

## How to use it

**Start page.** The app opens on a file browser. If sign-in is configured (see Security), the
sign-in page comes first.

- On the left: search (by design title), **Recents** (every design, newest first), **All
  projects**, and the list of projects. A project is a group of designs, for example one client
  or one campaign. The **+** next to "Projects" (or **New project**) asks for a name.
- On the right: the designs as cards, each with a picture of its first slide, its title and when
  it was last edited. Click a card to open that design in the editor. The two buttons at the top
  switch between cards and a list.
- Click a project to see only its designs; **New design** there starts a design in that project.
  Next to the project's name are the buttons to rename or delete it (deleting a project deletes
  its designs). With sign-in, **Members** lets other users into the project (see below).
- Pointing at a design shows the buttons to rename or delete it.
- Designs made before projects existed are in a project called "My designs".

In the editor, the project's name in the top bar leads back to the start page. The Designs
menu lists only the designs of that project; when there is more than one project, each design has
a folder button to move it to another one. The Uploads menu has two tabs: **This design**
(files of the open design only; new uploads go here) and **Shared** (files every design of the
project sees, e.g. a logo). A file moves between them with its menu or by dragging it onto the
other tab; files of a deleted design become shared in its project.

The editor's layout: a **top bar**, a **left menu** with tabs (Chat, Elements, Uploads, Text, Video, Designs; in a video design
Scene and Sound take the place of Video),
the canvas in the middle, and the **Properties + Layers** panel on the right. Click the active
tab to close its left panel and give the canvas more room.

The top bar, from left to right: the project (click to go back to the projects), the title of the active design (click to rename it), the canvas
size (click to change the size), the design's design system, then on the right the slide status
and zoom, the button that opens/closes the right panel, and **Share**. Behind that button are the
downloads (a PNG of the slide on screen, a ZIP of all slides when there is more than one, or an
editable PowerPoint file), **Post to social media** and
the **Share link**.

- **Chat**: type a request to the agent, e.g. *"Make an article thumbnail with a big title and a
  dark blue background"*. The reply text appears gradually; tool use is shown as chips such as
  `🔧 add_element` (red when rejected, e.g. an element out of bounds). **Stop** cancels the reply
  in progress (the `claude` process is killed). Closing the page or losing the connection does not: the
  agent works on, and the reply is picked up when the design is open again. Messages always go to the active design.
- **Uploads**: everything you uploaded, in folders. **Upload images, video or sound** takes several
  files at once: images (PNG, JPEG, GIF, WebP, max. 10 MB), video and music (see Video below).
  Uploading only stores the file; click a picture or a clip for a menu of what to do with it (add
  it to the active slide, use it as the background or fill the frame, add it on a new slide, open
  it in a new tab, or share it with the project / keep it to this design). A sound
  file has two buttons, **Music** and **Voice**, that put it on the video's music track or its
  voice-over track, in place of the one there (the play button lets you listen first). These lists
  hold the files you can use, not what is on the video: the voice-over and music in use are
  opened from their rows in the timeline (volume, start, Remove). The
  Sound tab lists the same files.
  - **Files belong to a design.** Two tabs at the top: **This design** and **Shared** (every
    design of the same project). A design and the agent working on it see its own files plus the
    project's shared ones; other projects never see them. New uploads go to the tab that is open.
    Move a file to the other tab with its menu or by dragging it onto the tab. Each tab has its
    own folders. Deleting a design turns its files into shared files of its project. Files from
    before this existed were sorted once: a project's files became shared in that project; files
    that were shared by all projects went to the one project whose canvases use them, and the
    rest stay visible in Shared everywhere.
  - Three top folders are fixed: **References** (material for the agent to work from; files
    attached in the chat land here), **Assets** (pictures and clips to place in designs) and
    **Raw video** (clips to be edited; video only, shown for the YouTube and Reels sizes).
  - Make your own folders inside them with the folder-plus button; rename or delete them with the
    buttons on the folder (deleting a folder moves its files up, it never deletes files).
  - The arrow in front of a folder minimizes or expands it (remembered per browser).
  - Click a folder to select it: new uploads go there. Move a file by dragging it onto a folder,
    or with the small button in its corner.
  - The agent is told what is in the folders with every chat message, and how to use each:
    **References** are examples to follow (style, layout, pacing), **Assets** are the material
    to put in the carousel or video, **Raw video** is the footage a video is built from. So
    "make a reel like my reference" works without attaching anything, and so does "use the
    photos in Assets / Launch".
  - **A reference video is actually looked at.** The agent cannot play a clip, so the tool
    `watch_video` gives it still frames spread over the video, the seconds where the picture cuts
    (the pacing) and what is said. From those it copies the opening, shot length, subtitle style
    and on-screen text. A video keeps the file name it was uploaded with (hover over it in
    Uploads), so you can point at it by name: "edit this like Cara RANS.mp4".
    Its speech is transcribed in the background when you upload it to References (and for older
    references when you next send a chat message); locally that takes a few minutes per video,
    and until it is done the agent works from the frames and cuts only.
  - Files are stored in `data/uploads/`, `data/videos/` and `data/audio/`; the folders, and which
    project each file belongs to, in `data/library.json`.
- **Elements**: click to add to the active slide.
  - **Shapes**: Rectangle, Rounded rectangle, Circle, Triangle, Diamond, Pentagon,
    Hexagon, Star, Speech bubble, Heart, Cursor.
  - **Effects**: for the whole slide **Backdrop** (a wash of light), **Dots** (a grid behind it),
    **Vignette** (darker edges) and **Grain** (a film texture). They switch on and off; those that are
    on are listed below with their strength, color and direction, and a box puts them on every slide.
    **Glow**, **Shadow** and **Corners** (marks around it) are part of one element: select it and switch
    them on under Effects in Properties. They move, resize, animate and are copied with it. In a video also **Ripple** (a ring from the selected element) and
    **Cursor click** (a cursor travels to it and clicks), both at the playhead; select the next
    element and press Cursor click again for the cursor's next click.
  - **Lines**: Line, Dashed line, Arrow, Double arrow (thickness, direction, dashes, and both
    ends are set from the toolbar; 8 directions).
  - **Flowchart**: Start/End, Process, Decision, Data, Document, Subprocess, and
    Connector items, each standing on its own with its label inside.
  - **Network**: Internet, Router, Switch, Firewall, Server, Database, PC, Laptop,
    Smartphone, Wi-Fi, and Printer items (an icon with its label below).
  - **Icons**: Check, Cross, Info, Warning, Location, Phone, Email, Calendar, Person.
  - **Table**: cell contents and the number of rows/columns are set in the Properties panel.
  - **Chart**: Bar, Line, Pie, Donut; the type and data are set in the Properties panel.
  - **Connecting items**: select an element, click the **Connect** button in the small bar
    next to it, then click the target element (`Esc` to cancel). The connector line attaches to
    both elements and moves along when either one is moved or resized; deleting an element
    also deletes its lines. Click a line to select it: the label is entered in the Properties
    panel, and the color, thickness, and arrowhead are set from the toolbar. Any element can be
    connected, including plain shapes, text, and images.
- **Text**: Heading 1 through Heading 6 and Body text, each shown in its own size.
- **Designs**: one design = one canvas + one conversation with the agent.
  **New design** first asks what you are making: slides or an image (Slide, IG Feed) or a
  video (Reels / Shorts, YouTube). That sets the size and the editor: slides get the slide
  strip, a video gets the timeline. Then comes the **design system** (see below), then
  creates a new canvas with that design system's background color. Each design is listed with a
  picture of its first slide and the day it last changed; click another design to load
  its canvas and conversation. Pointing at a design shows its buttons: the pencil renames it (the initial title is taken from the first
  message); the two squares duplicate it (same canvas, slides and design system; the copy opens right
  away with a new, empty conversation and no share link); the bin deletes the design along with
  its canvas. A design cannot be deleted or moved while the agent is working on it.

- **Design system** (required for every new design): a name, five colors (Background, Text,
  Primary, Secondary, Accent), a font, and style notes. The dialog runs in three steps:
  1. **Source**: choose **Website**, **.md file** or **Exported file**;
  2. **Import**: for a website, enter its address then **Fetch** (the server reads the site's
     HTML and CSS and guesses its colors and font; it is a heuristic, so check the result); for
     an .md file, its contents become the style notes and labeled `#hex` colors (e.g.
     "Primary: #c8553d", "Background: #1b1410") are used as the palette; for an exported file,
     choose a `.design-system.json` file and it is taken over as is;
  3. **Review**: the imported result can be adjusted before saving. **Re-import** goes back to
     step 1. **Export** downloads the design system as `<name>.design-system.json`, to import
     into a new design (or share with someone else) through the **Exported file** source.

  After that: new slides automatically get the Background color, new elements use the design
  system's colors and font, the Properties panel shows the palette as color buttons, and the
  agent is required to follow it (read through `get_canvas`). The button named after the design
  system in the top bar opens the same dialog directly at the Review step; older designs that
  do not have one yet can fill it in there.

- **Manual editing on the canvas.** Click an element to select it, drag to move it, pull
  its handles to resize it. The small bar next to the selected element holds **Duplicate** and
  **Delete**. Keyboard: `Delete` deletes, `Ctrl+D` duplicates, arrows nudge 1 px (`Shift` = 10 px),
  `Esc` deselects. Elements cannot leave the canvas bounds. Manual edits and the agent write
  to the same file, so you can take turns.
- **Several elements at once**: `Shift`+click them, drag a box over an empty part of the canvas (or the
  background), or `Ctrl+A`; in the Layers panel `Shift`/`Ctrl`+click. With a finger: select one and press
  **Select more** in the small bar, then tap the others. They are moved, nudged, copied, duplicated,
  locked and deleted together (one undo), and the toolbar lines them up: left, centers, right, top,
  middles, bottom, and equal space between three or more. What lies inside a selected card moves with it.
- **Groups**: select several elements and press **Group** (Ctrl+G). A click then picks all of them, and they move,
  resize (by a corner) and turn as one; double-click changes a single one. Ctrl+Shift+G takes the group apart.
- **Replace a picture**: select it and press **Replace picture…**, then click another one in Uploads. Its place, size and
  motion stay. A rectangle takes a picture the same way.
- **Your own templates**: **Save as a template…** in the Templates menu keeps this design, or one slide of it. In
  another design it takes on that design's size, colors and font (or keeps its own look). Only you see yours.
- **Templates** (left menu): ready-made slides (Tips, Product, Report) laid out in the size, colors and font of the
  open design; in a video they come with motion. Click a slide to add it after the open one, or add the whole set.
  An empty slide is replaced.
- **Style** in Properties: a gradient to a second color and a border for shapes, an outline for text, a border
  for pictures, and the space between the letters and lines of a text. In PowerPoint a shape with a gradient and a
  picture with a border become pictures, and text with a gradient gets its first color.
- **Turn**: drag the round handle next to the selected element. It sticks to eighths of a circle; Shift
  turns in steps of 15°, Ctrl freely. The exact angle is **Turn (°)** in Properties. Video clips and
  connectors stay upright.
- **Guides**: an element that is dragged or resized sticks to the edges and middle of the canvas, its 5%
  margin, and the edges and middles of other elements; a pink line shows with what. Hold `Ctrl` to
  place it freely.
- **Slides**: drag a thumbnail (or a scene in the timeline) to change the order. The two sheets on it make
  a copy right after it. Right-click, or hold with a finger, for Duplicate, Move left, Move right and Delete.
- **Right-click** an element (on the canvas, in the Layers panel or on its timeline row) for its
  menu: Copy, Paste, Duplicate, Delete, bring to front / forward / backward / to back, Lock, and
  in a video also Pin and Motion settings; on a timeline row, "Add keyframe here" adds one at the
  moment you clicked.
- **Copy and paste**: `Ctrl+C` / `Ctrl+V`. The copy can be pasted on another slide, in another
  design or in another tab.
- **Lock** (the padlock in the small bar, or the menu): a locked element cannot be dragged,
  resized, nudged or deleted until it is unlocked; handy for backgrounds.
- **Undo and redo**: the two arrows in the top bar, or `Ctrl+Z` and `Ctrl+Shift+Z` / `Ctrl+Y`
  (`Cmd` on a Mac). Every change to the design is a step, up to 80, including what the agent
  did in the chat and the video settings (scene lengths, camera, keyframes, sound, subtitles).
  Which slide is open is not a step. The history belongs to the open design and starts empty
  when you open another one (it is kept in `data/history/`).
- **The floating toolbar** above the canvas changes its contents to match the selected layer:
  - text: font (Sans/Serif/Mono), font size (− number +), color, bold, italic,
    underline, strikethrough, uppercase, alignment (left/center/right);
  - rectangle: color and rounded corners; line/arrow: color, thickness, direction;
  - circle, triangle, table, chart, flowchart/network items: color; image: no color;
  - connector line: color, thickness, arrowhead;
  - all types: transparency and **Position** (align to the left/center/right/top/middle/bottom of the canvas).
- **The right panel** (the panel icon button at the top right, open by default) has two sections, Properties on top and Layers below:
  - **Layers**: all elements of the active slide, frontmost on top. Click a row to select it, drag
    a row to change the stacking order, or use the up/down arrows.
  - **Properties**: for the selected layer: X, Y, Width, Height (numbers, clamped to the canvas
    bounds), Color (a color picker, or type a CSS value such as `#ff5a36` / `tomato`), and Text
    (multi-line) for text elements; for tables: cell contents plus adding/deleting rows and columns;
    for charts: the chart type and its data series. Double-clicking text on the canvas opens its text field directly.
- The canvas size button in the top bar converts the canvas to another preset through a
  confirmation dialog. Elements are not deleted. With **Fit elements** (on by default) the
  background is stretched to fill the new size and the content is scaled and then centered;
  without it element positions are left alone. Applies to all slides.
- **Single image or carousel.** The canvas holds one or more slides of the same size:
  1 slide = a single image, several slides = a carousel (maximum 60). Just ask in chat,
  e.g. *"Make a 5-slide carousel about tips for writing headlines"*, or add slides yourself with
  the **+** button in the strip below the canvas. Click a thumbnail to switch slides, **×** to delete it.
  The slide on screen is the "active slide": that is where the agent works when you say "this slide".
- **Share → Download all slides (ZIP)** downloads all slides (`slide-01.png`, …) in one archive.
- **Share → Download this slide (PNG)** saves the slide on screen as a PNG, always at the
  current canvas size. Need another size? Change the size first, then download.
- **Share → Download as PowerPoint (PPTX)** saves all slides in one `.pptx`, built on the server
  (`src/lib/export-pptx.ts`). Text, rectangles, circles, triangles, preset shapes, lines, arrows,
  tables and photos become PowerPoint objects that can still be edited; the slide background
  becomes the PowerPoint slide background. Charts, flowchart/network nodes, connectors and speech
  bubbles are placed as transparent pictures, drawn by the same renderer as the canvas, so they
  look the same. Fonts map to Arial, Georgia and Consolas. Text the canvas squeezes to fit its box
  gets a smaller font instead, since PowerPoint cannot squeeze letters.
- **Share → Post to social media** posts the design to Instagram, Threads, Facebook, TikTok, LinkedIn
  and YouTube, now or at a later time. It goes through [KontenRutin](https://app.kontenrutin.web.id),
  a paid service by the maker of Mini Canvas; nothing else here needs it. To connect, create a token in
  KontenRutin (your brand, Integrations, "Create token") and paste it in the dialog. Every user connects
  with their own token, for one brand. Slide and IG Feed sizes are posted as pictures (a carousel when there are
  several), video sizes as an MP4. The server renders and uploads, so the page may be closed meanwhile.
  Only the finished pictures or video, and what you type in the dialog, are sent. The tokens are in
  `data/kontenrutin.json`, readable only by the account the server runs as, and never reach the browser.
  Agents and `/api/v1` cannot post.
- **Import PowerPoint** (on the start page, inside a project) turns a `.pptx` into a design that can be
  edited (`src/lib/pptx/`); Google Slides and Keynote can save one too. Texts, shapes, lines, pictures,
  tables, simple charts and SmartArt drawings land where they were, with the colors of the theme and
  the background and logo of the layout. Shapes the canvas does not have become pictures, letters are set
  in the canvas typefaces, and tables come in as separate cells. Animations, sounds, videos (shown as
  a still), speaker notes and hidden slides are not brought along; after the import a list says what
  was left out of the slides. Limits: 95 MB and 60 slides.
- **Share → Share link** creates a `/s/<token>` address: the design as a slideshow that fills the
  window, which anyone holding the link can open without signing in. Next and back with the arrow keys,
  space, a click or a swipe; a bar at the bottom left (shown while the mouse moves) has the slide
  list, full screen (`F`), a pointer (`L`) and auto-play; `B` and `W` make the screen black or white, a
  number and Enter goes to a slide, and `#3` at the end of the address opens slide 3. Fade and slide
  transitions are shown.
  A design that is a **video** (scenes in a video size, or anything with motion, a camera, a clip,
  sound or subtitles) plays there instead, straight from the canvas: no file is rendered. The page has
  play and pause (space, or a click), a seek bar, sound (`M`) and full screen (`F`), and no tool to
  edit; `?slides` shows its scenes as slides. The files a shared video plays are served under
  `/s/<token>/files/`, only those the design uses, and only while the link is on.
  `/s/<token>/all` lists all slides, to look through or download. The contents always
  follow the latest canvas, and the design title is shown there too. **Turn off link** makes
  the old address invalid. To make it reachable from outside this computer: set `CANVAS_PUBLIC_URL`
  to your domain, list its host in `CANVAS_ALLOWED_HOSTS`, and forward `/s/*` and `/_astro/*`
  (the script and fonts of shared videos) in the reverse proxy (see the reverse proxy section below).

| Preset      | Size        | Use               |
| ----------- | ----------- | ----------------- |
| `thumbnail` | 1200 × 675  | Slide (default) |
| `ig-feed`   | 1080 × 1440 | IG Feed           |
| `ig-reels`  | 1080 × 1920 | Reels / Shorts (vertical video) |
| `youtube`   | 1920 × 1080 | YouTube (video)   |

### Video

A video is a design whose slides are scenes. Choose **Reels / Shorts** or **YouTube** under
**New design** and it opens in the video editor.

- **This scene**: how many seconds the active slide stays on screen (4 by default) and how it
  comes in from the previous one: **Cut**, **Fade** or **Slide** (half a second). The scenes and
  their seconds are in the timeline under the canvas.
- **Video clips**: upload them in the **Uploads** menu, which takes MP4, MOV, WebM and most other formats, up to 500 MB
  and 60 minutes. Clips a browser cannot play (HEVC from a phone, for example) are converted to
  MP4 once, at upload. Click a clip there to add it to the active slide as an element: move, resize and
  restack it like an image (it is cropped to its box the same way), and put text, shapes or
  pictures over or under it. The first clip on a slide sets the scene to the clip's length. Per
  clip you can set the second where it starts and turn its sound off. A clip shorter than its
  scene holds its last frame. Wherever the slide is a still picture (canvas, PNG, PowerPoint,
  share link) the clip shows as its poster frame with a play badge.
- **Where the video tools are.** A video design (a video size, or any design given scene
  lengths, clips, sound or motion) has its own tools; a slide design hides them. The settings of
  whatever you click in the timeline open in the **Properties** panel on the right: an element
  (with **Motion in the video**), a scene (length, transition, clips), the **Camera** row, the
  **Subtitles** row, the voice-over bar or the music bar. With nothing selected, Properties shows
  the scene. The left rail keeps what adds things: **Scene** (preview and download) and
  **Sound** (make or choose a voice-over, choose music). The timeline replaces the slide strip.
  In a slide design there is one **Video** tab; its button opens the slide's length in Properties.
- **Animation**: select an element on the canvas and choose how it **comes in** (fade, rise,
  drop, slide, pop, out of pixels, or, for text, word by word or letter by letter, starting in
  another color if you like), at which second of the scene it starts and how
  long it takes; optionally the second at which it **leaves** and how. Stack two elements in the
  same place, one leaving when the other comes in, to swap content in place. Video clips cannot
  be animated. The canvas keeps showing every element in its final state; the motion is seen in
  the preview and the exported file.
- **Morph**: give an element of two scenes in a row the same **Morph name** and let the second scene
  come in with **Morph**: the first turns into the second (place, size, corners, color), what is the
  same on both stays, and the rest fades (`src/scripts/morph.ts`).
- **Motion keyframes**: under **Motion in the video** in the Properties panel, **Add keyframe** gives the selected element a moment of
  its own motion: at that second it is moved (right / down, in px from where it is drawn),
  resized, turned and faded as the fields say. The element glides from one keyframe to the next
  (smoothly, at an even pace, starting slowly or landing softly), and rests where it is drawn
  before the first. A field left empty keeps the value of the keyframe before it. This is how a
  cursor travels to a button, a switch slides on, or a card grows. Keyframes show as small marks
  on the element's row in the timeline: click a mark to edit that keyframe, double-click the row
  to add one at that moment.
- **Placing the subtitles**: click the Subtitles row of the timeline; a "Subtitles" bar appears on
  the canvas. Drag it to where the words should be, up or down and sideways (it snaps to the
  middle; double-click centers it). A long phrase is kept inside the picture.
- **Timeline zoom**: the − / + buttons at the right of the timeline, or `Ctrl` + scroll over the
  rows, zoom in on the scene; zoomed in, the rows scroll sideways under their names. Click the
  percentage to see the whole scene again.
- **Playhead and Split**: drag in the timeline's ruler to move the red playhead; the canvas
  shows the video at that moment (entrances, motion, camera, subtitles) until you press the
  canvas or change something, which returns it to editing. Play (or
  `Space`) plays the video on the canvas itself from there, with the playhead following into the
  next scenes. Play again, `Space`, `Esc` or a click on the picture stops at that moment. (With
  the timeline closed, Preview opens the player in a window instead.) The scissors button, or `S`, splits at the playhead:
  with an ordinary element selected, that element leaves there and a copy takes over, so each
  part can be changed on its own; otherwise the scene is split in two, which cuts its video clip
  (the second scene goes on where the first stopped; times, keyframes and the camera are carried
  over). Right-click a bar for "Split here" / "Cut the clip here" at the pointer instead.
- **Camera**: click the **Camera** row of the timeline; its keyframes open in Properties and a
  yellow frame on the canvas shows what the marked keyframe looks at. Drag the frame to move the
  camera, drag a corner or scroll over it to zoom. **Add camera keyframe** adds one (or double-click
  the Camera row; click a mark there to edit it): **Zoom** (1 = the
  whole scene, 2 = twice as close, up to 8) and the point that sits in the middle of the picture
  (**Across** and **Down**, in percent of the scene). The camera glides between its keyframes
  like an element does, so a scene can push in on a detail and pull back out. An element with
  **Stays put when the camera moves** (a title, a step label) is not moved and is drawn above
  the camera's picture; subtitles never move. A scene without video clips stays sharp at any
  zoom; in a scene with clips the finished picture is enlarged, so text over a clip softens
  when zoomed far in (pin it to keep it sharp).
- **Timeline**: a video design has a timeline under the canvas in place of the slide strip
  (the video editor has no slide strip; a slide design has no timeline). **+** at the end of
  the scenes adds a scene, **×** on the open scene deletes it and the two sheets beside it duplicate it;
  drag a scene sideways to move it. The scenes are blocks as wide as their time on screen (click to
  open one, drag its right edge to change its length). Under them, each element of the open
  scene has a bar for the time it is on screen: drag the bar to move it, its ends to set when
  the element appears and leaves, and the white handle to set how long its entrance takes; the
  menu beside the name picks the entrance. Subtitles are shown as a row of their own. Click the
  ruler to preview from that moment.
- **Subtitles and automatic cuts** need speech-to-text (see below). Under a clip in **This
  scene**, **Transcribe** turns what is said into words with their times. After that,
  **Edit transcript** lets you fix misheard words, and **Cut at pauses** replaces the scene by
  one scene per stretch of speech, dropping the silences between them. Turn on **Subtitles** (click the Subtitles row of the timeline) to
  show the words a few at a time while they are said, on every scene, with size, words at once,
  height on screen and an optional dark plate. **Word being said** marks the current word, in a
  color or in a box of that color.
- **Subtitles for the voice-over**: under Voice-over, **Transcribe for subtitles** does the same
  for the voice-over track (recorded or made from a script), and **Edit transcript** fixes
  misheard words. With Subtitles on, its words are shown in every scene it is heard in.
- **Settings** (in the menu of the start page, above Integrate) starts with **AI agents**: for
  Claude Code, Codex and Antigravity it shows whether the CLI is installed, its version and where it
  is, with the steps to install it and sign in (signing in stays in the CLI: Mini Canvas stores no
  agent accounts or keys), and **Agent for new designs** sets the agent and model a new design
  starts with (`data/agents.json`; existing designs keep theirs). *LLM API* sets up the agent that needs no CLI. Below that it holds the settings of the two sound
  generators. Settings and Integrate open in place on the start page, beside the menu
  (the address gets `#settings` / `#integrations`); `/settings` and `/integrations` still work as pages. *Voice-over generator*: the dialect, the voice on this computer and the paid API
  service (key, voice, model). Every project uses these settings; a project can only pick a
  different voice in the editor (Sound, then Voice for this project), and the page lists the
  projects that did, with a button to put them back on the general voice.
  *Subtitles*: speech to text on this computer or with a paid service (key, model, address).
  *Stock photos*: the free keys of Pexels and Unsplash. These two are kept in `data/services.json` and count
  at once, without a restart; keys in `.env` still work, and one saved in Settings wins.
  *Music generator*: the mood to start from, the volume of newly made music, and an optional paid
  service (ElevenLabs Music, up to 10 minutes, or Stability AI Stable Audio, up to 3:10): its API
  key, model and extra style words. **Make the voice-over** and **Make the music**
  on this page choose, for each, between *On this computer* and *With the API service*; the Sound
  tab then has one button for each that uses that choice (a project with its own voice settings
  chooses in its dialog). With the paid music service a description of the mood and length is sent to the service, and the
  result is cut to the video's length with a fade-out. ElevenLabs is also sent the parts of the video
  and their lengths; Stable Audio does not follow the scene changes. Stored in
  `data/tts.json` (key `*`) and `data/music.json`.
- **Make the music** (Sound tab, **Generate music**) composes background music on this
  computer (free, offline, nothing is downloaded): choose a mood (Motion, Calm, Upbeat, Corporate,
  Cinematic, Product, Lo-fi, House, Trap), how much **energy** it has and, if you like, a tempo. It is
  synthesized electronic music, exactly as long as the video; its parts (intro, build, drop, break,
  outro) begin on the changes of scene. You get three takes to compare; only the one you use is
  kept in Uploads. Make it again after changing the length of the video.
  - The mood **Motion** has no beat or tune of its own: the music is made of the movements in the
    video. What comes in, slides, grows, pops, is clicked or zoomed in on is played as notes that rise,
    fall and move left and right as it does, and it goes quiet when the picture rests.
  - **Sound effects** for what moves (a whoosh under a change of scene, a pop, a click where a cursor
    is pressed, ticks under words that appear one by one, an impact on a camera punch-in) come as a
    second clip on the music track with the other moods: turn it down or delete it without touching the music.
- **Music** and **Voice-over** are two separate sound tracks over the whole video. Upload a sound
  file in the **Uploads** menu (MP3, WAV, M4A, OGG and most other sound files, up to 100 MB) and
  press **Music** or **Voice** on it. In the timeline each is a row of its own (**Voice-over**, **Music**) below the elements, showing the part heard in the open scene; click the row for its volume and other settings in Properties.
  - The music is made of clips, each a row of its own in the timeline (**Music 1**, **Music 2**…),
    like the layers of a scene. Drag a bar to move it, drag its ends to trim it, right-click it to
    **Split here** or **Delete**, or press S to split the clip whose settings are open at the playhead.
    Pressing **Music** on a sound file in the Sound tab adds it as another clip at the playhead (the
    first one starts with the video). In Properties each clip has its **File** (swap it for another
    sound file in the same place), volume, **Starts at second**, **Fade in** and **Fade out** (at its
    own start and end; out is 1 second by default), whether it **plays its file again** when the file
    ends before the clip does, **Split at the playhead** and **Delete**. Clips that overlap are mixed.
    Generated music for the whole video takes the place of all the clips.
  - The voice-over is made of clips in the same way (**Voice-over 1**, **Voice-over 2**…): move, trim,
    split, swap and delete them like the music. Pressing **Voice** on a sound file adds it at the
    playhead; a voice-over made from the script takes the place of all the clips. With **Turn the
    music down while it plays** the music drops to the level of **Music under the voice** (30% by
    default) under that clip and comes back after it. The subtitles follow the clips: a part that is
    cut off or deleted is not subtitled, a part that is moved takes its words along.
  - Subtitles (click the Subtitles row): size, words at once, height and sideways position,
    typeface, text color, bold, capitals, the plate behind the words (on/off, color, opacity) and
    how the word being said is marked.
  - The preview and the downloaded MP4 follow all of these the same way.
  - In the timeline both tracks are drawn at the bottom, under the element rows, against the whole video.
- **Voice-over and music** (Sound tab): each section lists every sound file of the Uploads
  (listen, then **Use**), with an upload button that stores the file in Assets and uses it right
  away, and a **Generate** button that opens a dialog in the middle of the screen to make one
  (from a script, or music composed for the video). You listen to the result in the dialog first:
  nothing on the video changes until **Use on the video**, which replaces the clips of that track. The
  dialog may be closed while it works; the button then shows when the result is ready.
- **Voice-over from a script** (Generate a voice-over): write the script and press **Make the voice-over**.
  The dialog compares how long the script takes to say with the length of the video. The result is
  stored in Uploads (Assets); **Use on the video** puts it on the voice-over track.
  - **Write the script from this video** asks the design's agent (Claude Code, Codex or
    Antigravity) to write it: it gets what every scene shows (texts, tables, charts, what is said
    in clips) and how long each lasts, and answers with one line per scene that fits the length
    of the video, in the language of the slides. Edit it before choosing a voice.
  - **On this computer**: free, made locally with [Piper](https://github.com/rhasspy/piper);
    nothing leaves the computer. Install it once with `scripts/install-piper.sh` (Indonesian and
    US English voices; pass other Piper voice names to add more). Minimum: 64-bit Linux or
    macOS, 2 CPU cores, 2 GB of memory, 300 MB of disk. On a computer below that, or without the
    installation, the button is turned off and the reason is shown under it.
    **Your own voice**: `scripts/train-piper-voice.ipynb` is a Google Colab notebook that trains
    a Piper voice from one to two hours of your recordings (on Colab's GPU; training needs one,
    speaking does not). Put the two files it makes in `~/.local/share/mini-canvas/piper/voices/`
    and the voice appears in the voice settings.
  - **With API (paid)**: the script is sent to a speech service and billed to your account
    there: OpenAI or any service with the same `/audio/speech` API, ElevenLabs, or Google
    Cloud Text-to-Speech (an API key of a Google Cloud project with that API turned on).
  - **Dialect or way of speaking** (in the voice settings, e.g. "Logat Jawa", "Jakarta santai"):
    the script is written in it. For the sound it depends on the engine: the OpenAI `gpt-4o`
    voices also speak with that accent; with ElevenLabs, Google (`id-ID`, `jv-ID`, `su-ID`, ...)
    and the local voice the accent is that of the voice you pick.
  - **Voice for this project** picks only which voice speaks (the local voice, or the voice id
    of the service set in Settings); empty = the general voice. Everything else (the way it is
    made, the service, its key, model and the dialect) is general, on the Settings page. All of
    it is stored in `data/tts.json`; the key is never sent back to the browser.
- **Preview** plays the scenes in the browser, with clips, sound and transitions, starting from
  the slide being edited (Space = play/pause, drag the bar to seek).
- **Download MP4** (also in **Share**) renders the file on the server with ffmpeg: H.264 + AAC,
  30 fps, at the canvas size (1920 × 1080 for YouTube, 1080 × 1920 for Reels and Shorts), up to
  15 minutes. Rendering takes about as long as the video itself; the button shows the progress.
  The sound of the file is brought to one loudness, -14 LUFS with true peaks of at most -1 dBTP (as YouTube,
  Instagram and TikTok play it), so it can be louder or softer than the preview; the balance between voice, music
  and clips stays. Sound that is mostly silence with a few short peaks may stay softer.
- **Editing a raw video with the agent** (experimental): upload the raw clip (and attach any screenshots or
  photos in the chat), then ask, for example, "edit this into a short with subtitles and a
  title". The agent reads the transcript, cuts out pauses and bad takes, adds subtitles, a title
  card, emphasis text on the key statements, and shows your pictures while they are talked about.
- The agent can set the timing too ("make this a 20 second reel with fades"); it cannot upload
  clips or render the file.

### Attachments in chat

A chat message can carry up to 6 attachments: click the paperclip button, **paste an image from
the clipboard** (Ctrl+V in the message field), or drag files onto the Chat panel.

- **Images** (PNG, JPEG, GIF, WebP, max. 10 MB) are stored through the same upload path as the
  Elements tab. The agent is told the `src` and the file path, so it can look at the contents and
  place the image on the canvas as an `image` element. The agent's read permission is opened only
  for the `data/uploads/` folder, and only on messages that carry attachments (Claude Code:
  `Read(...)`; Codex: `-i`; Antigravity: `read_file(...)`).
- **Text files** (.md, .txt, .csv, .json, max. 200 KB) are not stored on the server: their
  contents are inserted into the message (truncated at 12,000 characters).

### Side panels

The left panel (Chat, Elements, Uploads, Text, Video or Scene and Sound, Designs) and the right panel (Properties & Layers) can be
closed with the × button in the panel header; the left panel is reopened from the menu, the right
panel from the button in the top bar. Both widths are set by dragging the panel edge that faces
the canvas (double-click to return to the default width; left/right arrows while the handle is
focused). The slide strip or timeline under the canvas has the same kind of handle on its top
edge: drag it up to give the strip or timeline more room and the canvas less (the thumbnails and
the timeline's tracks grow with it; double-click to return to the default height; up/down arrows
while focused). The strip and the timeline each keep their own height. All sizes and the
open/closed state are remembered per browser.

### Choosing an agent

In the Chat panel header there is a small pill (e.g. "Claude Code · Haiku"); click it to choose the **Agent**: Claude Code (`claude`), Codex CLI (`codex`), or
Antigravity (`agy`), or **API** (see "An LLM API instead of a CLI"). Only CLIs installed on this computer's PATH can be chosen; the rest
are shown as "not installed". Each CLI uses its own sign-in, so sign in once in the
terminal first (e.g. run `agy`, `codex`, or `claude`).
The list is checked again each time the pill is opened, so a CLI installed while the page is
open shows up without a reload. With none installed, the canvas still works; the Chat panel says
which CLIs it can use, with a **Check again** button, and does not send messages.

- Next to it is the **model** choice for that agent. The list is taken from the CLI itself
  (`codex debug models`, `agy models`; for Claude Code it is the aliases `fable`, `opus`, `sonnet`,
  `haiku`). "Default model" means following the CLI's settings. Changing the model does not break the conversation.
- The choice applies per design. Changing the agent in the middle of a design starts a new
  conversation in that CLI (history cannot be carried between CLIs); the canvas stays.
- All agents use the same canvas MCP server and instructions (`CLAUDE.md`; `AGENTS.md` is a
  symlink to that file for Codex and Antigravity).
- Each agent's permissions are limited to the canvas tools: Claude Code through `--allowedTools`
  (plus web reading), Codex through the `read-only` sandbox + upfront approval for the `canvas`
  MCP only, Antigravity through per-turn `--settings`: allowed `mcp(canvas/*)` and `read_url(*)`;
  denied `command(*)`, `write_file(*)`, and `execute_url(*)` (terminal commands, file writes, browser). Antigravity reads its MCP list from
  `.agents/mcp_config.json`, which is written automatically when that agent is used. The data
  folder is passed to the MCP server through the `--data-dir` argument.
- The commands can be overridden through the environment variables `CLAUDE_BIN`, `CODEX_BIN`, `AGY_BIN`.
- Claude Code shows the reply per token; Codex and Antigravity per message chunk.
- Tool steps (`get_canvas`, `add_element`, ...) are shown as a single status line whose contents
  change while the agent works, not one bubble per step.

### An LLM API instead of a CLI

Without any CLI, Mini Canvas can work with an LLM service directly. The owner sets it up in
**Settings**, under **LLM API**; the agent **API** can then be chosen in the Chat panel, writes
voice-over scripts, and is `agent: "api"` for `/api/v1` and its MCP server.

- **Service**: *Claude (Anthropic)*, *OpenAI*, or *Other service (OpenAI-compatible)*: anything that
  speaks Chat Completions, such as OpenRouter, Gemini, or Ollama on your own network (address and
  model are required there, the key is not). The model must be able to use tools and look at pictures.
  **Test the saved settings** asks it one short question.
- **It is paid per use**, not by subscription: a design takes many steps, each sends the whole
  conversation with pictures of the slides. What is the same every time is cached by the service
  where it can be. The server's log has one line per message with the tokens it took.
- **Tools**: the canvas tools of the CLIs (the same MCP server), `view_image`, `read_web_page` (public
  addresses only) and web search. Claude and OpenAI search by themselves, billed by them; for another
  service, or another address, enter a key of Tavily. At most about 10 searches per message.
- **Limits**: 150 steps per message. A conversation that gets long is replaced by a short record of
  what was said; the canvas itself is always read again.
- **Invited users** cannot use it, unless the owner ticks **Allow invited users**.
- The key and settings are in `data/llm.json`, readable only by the account the server runs as. The browser gets only
  the last characters. A key belongs to its service and address: changing either forgets it. Keys in
  `.env` are not used for this.

### Several users

With sign-in turned on, more people can use one Mini Canvas:

- **You are the owner**: the account in `.env`. Only you can let people in: **Users** on the start page
  makes an invitation link, which you send yourself (it works once, for 7 days). Whoever opens it
  chooses their own username and password. There you also remove users, or make a link with which
  someone chooses a new password.
- **Every project has an owner**: the user who made it. The owner lets other users in with **Members**
  in the project. Nobody else sees the project, not even the owner of the Mini Canvas.
- **Members** open the project and make, edit, chat about, rename and duplicate its designs. Whoever
  makes a design, it belongs to the owner of the project. Only that owner renames or deletes the
  project, deletes its designs, moves them to another project, and chooses the members.
- When you remove a user, their projects are not deleted: they become yours.
- Settings and Integrate are for the owner of the Mini Canvas. Everyone's chats, voice-overs and
  music run on the agents and paid services set up there, so they count toward the owner's accounts.
  Invited users can choose Claude Code and Codex, not Antigravity (it cannot be kept from reading
  the server's own files), and the LLM API only if the owner allows it in Settings.
- Two people can have the same design open and see each other's changes within a second; when both
  change the same element at once, the last change counts. Chat messages are kept in each browser.

Projects from before there were users belong to the owner. The first start converts `data/designs.json`
and leaves the old version next to it as `designs.before-users.json`.

### On a tablet or a phone

There is an app for Android and iOS in [`mobile/`](mobile/README.md): you sign in with the address of
your server, your username and your password.

On a tablet held sideways every panel is there, as on a computer. Held upright, one panel is open at
a time: the menu's panel or Properties & Layers. On a touch screen, two fingers zoom and move the canvas
(**Fit** goes back to the whole canvas), and pressing and holding an element, a layer or a timeline row
opens the menu that a right-click opens.

On screens 760 px wide or narrower the arrangement changes: the menu (Chat, Elements, Uploads, Text, Video or Scene and Sound, Designs)
becomes a tab bar at the bottom of the screen, and the opened panel appears as a bottom sheet while
the canvas shrinks to fill the remaining space above it. The Properties & Layers panel (the button
in the top bar) uses the same place, so only one panel is open at a time. The top bar is reduced to
icons, and the toolbar becomes a single row that can be scrolled sideways.

The server only accepts connections from this computer itself (127.0.0.1). To open it from a phone
or tablet, put it behind HTTPS with sign-in, see [DEPLOY.md](DEPLOY.md).

## API for other apps

The same information, filled in with this server's address, API key, presets and installed
agents, is available inside the app: **Integrate** on the start page opens
`/integrations`, a guide with copyable examples for curl, JavaScript, Python and n8n.

Other apps **on the same computer** can use Mini Canvas through `/api/v1`: creating
designs, sending chat to the agent, attaching images, and downloading the results. (The server
still only listens on `127.0.0.1`, so this API cannot be called from another computer.)

**API key.** Every request must carry `Authorization: Bearer <key>` (or the `X-API-Key`
header). The key is created automatically in `data/api-key.json`; show it with:

```bash
npm run api-key
```

You can set the key yourself through the `CANVAS_API_KEY` environment variable (at least 16 characters).
This key belongs to this app; it is not the credential of any agent CLI. Requests from a browser on
another origin are allowed (CORS) as long as they carry the key.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1` | Endpoint summary |
| `GET /api/v1/agents` | The agents (CLIs, and `api` = the LLM API set up in Settings), which are available, and their models |
| `GET /api/v1/projects` | The projects: `{ projects: [{ id, name, designs, createdAt, updatedAt }] }` |
| `POST /api/v1/projects` | The project called `{ name }`, made if there is none (capitals and spaces around the name do not count) → `{ project: { id, name }, created }`, `201` if it was made, `200` if it was there |
| `GET /api/v1/designs` | List of designs |
| `POST /api/v1/designs` | Create a design: `{ title?, projectId?, preset?, designSystem?, designSystemUrl? }` (without `projectId` it goes into the project of the active design) |
| `GET /api/v1/designs/:id` | Design details, canvas contents, download links |
| `PATCH /api/v1/designs/:id` | Rename a design and/or move it to another project: `{ title?, projectId? }` → `{ design }` |
| `DELETE /api/v1/designs/:id` | Delete a design |
| `POST /api/v1/designs/:id/duplicate` | Copy a design: `{ title?, projectId? }` → `201 { design, canvas }` |
| `POST /api/v1/designs/:id/chat` | Send a message: `{ message, agent?, model?, attachments?, stream?, async? }` |
| `POST /api/v1/uploads` | Upload an image (raw body or multipart field `file`) → `{ src }`; `?project=<id>` shares it in that project only |
| `POST /api/v1/videos` | Upload a video clip (raw body, or multipart field `file` up to 100 MB): `?design=&name=&folder=raw\|asset\|reference&shared=1` → `{ video, poster, duration, … }` |
| `POST /api/v1/audio` | Upload music or a voice recording, the same way → `{ src, duration, name, folder }` |
| `POST /api/v1/images/import` | Download an image from a public URL into the uploads: `{ url, projectId? }` → `{ src, width, height }` (SVG becomes PNG) |
| `POST /api/v1/images/svg` | Draw SVG markup into a PNG in the uploads: `{ svg, width?, projectId? }` → `{ src, width, height }` |
| `GET /api/v1/images/search` | Stock photos: `?query=&orientation=&count=` → `{ providers, photos }`; needs a Pexels or Unsplash key (Settings) |
| `GET /api/v1/designs/:id/slides/:n.png` | Download one slide as PNG (`:n.svg` for SVG) |
| `GET /api/v1/designs/:id/download` | Download all slides as a ZIP of PNGs |
| `GET /api/v1/designs/:id/pptx` | Download all slides as one editable PowerPoint file (`.pptx`) |
| `GET /api/v1/designs/:id/video` | Render the design as an MP4 video (each slide a scene); waits until done, so use a long timeout |
| `POST /api/v1/designs/:id/voice-over` | Record a voice-over, one recording per scene, as a job: `{ scenes: [{ slide, text, say? }], engine?, voice?, fitScenes? }` → `202 { job }`, see [Voice-over and music](#voice-over-and-music) |
| `POST /api/v1/designs/:id/music` | Make music as long as the video, as a job: `{ mood, energy?, bpm?, seed?, sfx?, volume?, lowerUnderVoice?, fadeIn?, fadeOut?, engine? }` → `202 { job }` |
| `POST /api/v1/designs/:id/video` | Render the MP4 as a job: `{ loudness? }` → `202 { job }`; `loudness: false` leaves the sound as loud as it was mixed |
| `GET /api/v1/jobs/:id` | State of a job; `DELETE` stops a running chat job |
| `GET /api/v1/jobs/:id/file` | The MP4 of a finished video job (kept for 30 minutes) |
| `POST /api/v1/mcp` | MCP server over HTTP, see [MCP over HTTP](#mcp-over-http) |

A complete example flow:

```bash
KEY=$(npm run -s api-key)
API=http://127.0.0.1:4321/api/v1

# 1. Create a design (the design system may come from a website; without it a neutral palette is used)
SID=$(curl -s -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"title":"Promo poster","preset":"ig-feed","designSystemUrl":"example.com"}' \
  $API/designs | jq -r .design.id)

# 2. Upload an image to attach
SRC=$(curl -s -H "Authorization: Bearer $KEY" -F file=@logo.png $API/uploads | jq -r .src)

# 3. Send a chat (waits for the agent to finish, then replies with JSON)
curl -s -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{\"message\":\"Make a promo poster, put the attached logo at the top\",\"agent\":\"claude\",\"attachments\":[\"$SRC\"]}" \
  $API/designs/$SID/chat

# 4. Download the result
curl -s -H "Authorization: Bearer $KEY" -o slide-1.png $API/designs/$SID/slides/1.png
curl -s -H "Authorization: Bearer $KEY" -o all.zip    $API/designs/$SID/download
curl -s -H "Authorization: Bearer $KEY" -o deck.pptx  $API/designs/$SID/pptx
```

Things to know:

- **Chat reply** (without `stream`): `{ ok, reply, steps: [{ tool, ok }], errors, design, canvas }`;
  `canvas.slides[].png` holds the download link for each slide. With `"stream": true` the reply is
  Server-Sent Events: `start`, `text`, `tool`, `error`, then `done`. The shape is the same for all three agents.
- **Jobs.** With `"async": true` a chat answers `202 { job }` as soon as the agent has started and goes
  on without the connection. Ask `GET /api/v1/jobs/:id` every 10 seconds or so until `status` is no
  longer `running` (`done`, `error` or `canceled`); `result` then holds the normal chat reply. Without
  `async`, closing the connection stops the agent. Jobs are kept in memory: a server restart forgets
  them, and a chat's answer is kept for 24 hours.
- **Editing raw video**: upload the clip with `POST /api/v1/videos?design=<id>`, then ask for the edit in
  a chat on that design; the agent finds the clip by itself. `design` is the active design if left out.
- **One agent at a time per design.** A second chat on a design while the agent is still working there
  gets a `409`. Chats on different designs can run at the same time (Antigravity: one at a time).
- **Whose designs.** The API key acts as the owner of the Mini Canvas: it reaches their projects and
  those they are a member of, not the other users' projects.
- **Attachments**: images only (PNG, JPEG, GIF, WebP, max. 10 MB, 6 per message). For text files,
  insert their contents into `message`.
- **Projects and pictures**: an image given a project (`?project=` or `projectId`) is listed for every design
  of that project and for no other. Without one it is listed in all projects of the owner.
- **Moving and copying** work on the design in the address and leave the one that is open in the app
  open. A design an agent, a voice-over or music job is working on cannot be renamed, moved, copied or
  deleted (`409`).
- **PNGs are rendered on the server** (no browser) with the same renderer as the view, then
  rasterized by resvg. They match the Download button in the UI: both draw with the fonts that come with
  Mini Canvas (`fonts/`: Noto Sans, Liberation Serif, Liberation Mono). Writing systems those do not
  have (such as Arabic or Japanese) use the fonts of the computer that draws. Emoji are taken from Noto Color Emoji
  (`fonts-noto-color-emoji` on Debian and Ubuntu); without that font they come out as empty boxes.
- Status codes: `400` invalid body, `401` wrong key, `404` design/slide not found,
  `409` something is working on the design, `415` unsupported upload format, `422` the design system website
  could not be read, or the voice or music service is not set up, `501` ffmpeg or the local voice is not
  installed.

### Voice-over and music

Together with a chat these make a whole video without opening the app. Each answers `202 { job }`; ask
`GET /api/v1/jobs/:id` until `status` is `done` and start the next one then. Keep this order: the voice-over
sets the length of the scenes, and the music is as long as the video.

```bash
post() { curl -s -H "Authorization: Bearer $KEY" -H 'content-type: application/json' -d "$2" "$API$1"; }
job() { while s=$(curl -s -H "Authorization: Bearer $KEY" "$API/jobs/$1"); [ "$(jq -r .job.status <<<"$s")" = running ]; do sleep 5; done; echo "$s"; }

# A project (the same one every time) with a design in it
PID=$(post /projects '{"name":"Weekly tips"}' | jq -r .project.id)
SID=$(post /designs "{\"title\":\"Tip 1\",\"preset\":\"ig-reels\",\"projectId\":\"$PID\"}" | jq -r .design.id)
job "$(post /designs/$SID/chat '{"message":"Make a reel of 2 scenes about ...","async":true}' | jq -r .job.id)"

# What is said in each scene; `say` = the same spelled as it is pronounced
job "$(post /designs/$SID/voice-over '{"scenes":[
  {"slide":1,"text":"Three tips for better coffee."},
  {"slide":2,"text":"More on kopi.id","say":"More on kopi dot i d"}]}' | jq -r .job.id)"
job "$(post /designs/$SID/music '{"mood":"calm","volume":0.5}' | jq -r .job.id)"

VIDEO=$(job "$(post /designs/$SID/video '{}' | jq -r .job.id)" | jq -r .job.file)
curl -s -H "Authorization: Bearer $KEY" -o tip-1.mp4 "$VIDEO"
```

- **Voice-over.** `engine` is `local` (Piper) or `api` (the paid service), `voice` a voice of it; left out, the
  project's own voice is used, then the general settings. Silence at both ends of a recording is cut. The
  recordings take the place of the whole voice-over track; each starts 0.2 s into its scene and never
  runs into the next one. The result of the job is `{ total, scenes: [{ slide, src, duration, start, sceneDuration }] }`,
  in seconds (`start` = second of the video).
  - `fitScenes` (default `true`) makes each of these scenes as long as its recording + 0.6 s, rounded up to half a
    second, and at least 2.5 s (the first slide) or 4.5 s (the others). Other scenes keep their length. Elements
    that come in later than the new length are not seen, so let animations start early.
  - With `fitScenes: false` the scenes keep their length. A recording that is too long is cut off at the end of its
    scene; `cut` in the result says how many seconds are not heard.
  - If one recording fails, the job ends with `error` and the design is exactly as it was.
- **Music.** `mood` is `motion`, `calm`, `upbeat`, `corporate`, `cinematic`, `product`, `lofi`, `house` or `trap`. It takes the
  place of everything on the music track. Defaults: `sfx: false` (`true` adds sound effects as a second
  clip), `lowerUnderVoice: true`, `fadeIn: 0`, `fadeOut: 1`, and `volume` and `engine` from the settings. `motion` is always
  made on this computer. Give the `seed` of a result to get that music again.
- **One after another.** Recordings and music are made one job at a time on the whole server; a job that waits its turn is
  `running` too. Until it is done, a chat on that design gets a `409`.

### MCP over HTTP

`/api/v1/mcp` is an MCP server (Streamable HTTP, same API key) for agents such as Hermes or n8n's
AI Agent. Its tools work on whole designs:

| Tool | What it does |
| --- | --- |
| `list_projects`, `list_designs`, `list_agents` | What there is: projects, designs, agents and their models |
| `create_design` | An empty design, in `projectId` if you like |
| `search_images`, `import_image`, `draw_svg`, `upload_image` | Pictures for `generate`; the last three take a `projectId` too |
| `upload_media` | A video clip, music or voice recording for a design, as base64, up to 25 MB; larger files go to `/videos` and `/audio` |
| `generate`, `add_voice_over`, `add_music` | Each returns a job |
| `get_status`, `cancel_job` | The state of a job; stop a running `generate` |
| `export` | `png`, `zip`, `pptx` or `mp4` (a job; `loudness: false` as in the API) |

Making projects, and renaming, moving, copying or deleting designs, is only in the REST API. (The stdio server in `mcp-server/` is another one: it edits single elements of
the active design and is meant for the agent CLIs this app starts.)

- **Hermes** (`~/.hermes/config.yaml`):

  ```yaml
  mcp_servers:
    mini_canvas:
      url: http://127.0.0.1:4321/api/v1/mcp
      headers:
        Authorization: "Bearer <key>"
      timeout: 120
  ```

- **n8n**: *MCP Client Tool* node, transport *HTTP Streamable*, the same address, authentication
  *Bearer* or *Header Auth*. This needs an n8n version whose node offers HTTP Streamable.

### Calling the API from another server (n8n, Hermes, etc.)

By default the API can only be called from this computer. If your n8n/Hermes runs on another
machine and this computer has a public IP, do not open the app's port directly to the internet:
the chat endpoint runs an agent CLI signed in with your account, and its only guard
is the API key. Put an HTTPS reverse proxy in front of it; the app itself keeps listening on
`127.0.0.1`.

What you need: a domain that points to this computer's public IP (e.g. `canvas.example.com`),
and ports 80 and 443 open (for automatic HTTPS certificates).

**1. Run the app with two extra settings**

```bash
npm run build
CANVAS_ALLOWED_HOSTS=canvas.example.com \
CANVAS_PUBLIC_URL=https://canvas.example.com \
CANVAS_API_KEY="$(openssl rand -base64 32)" \
npm start
```

- `CANVAS_ALLOWED_HOSTS`: extra hosts (comma-separated) the server answers to. On those hosts
  `/api/v1` and `/s/` share links always work. **The UI itself opens there only when sign-in is
  configured** (`CANVAS_LOGIN_USER` and `CANVAS_LOGIN_PASSWORD`); without it the UI stays
  reachable only through `127.0.0.1`.
- `CANVAS_PUBLIC_URL`: the public address used to build the download links in API replies
  and the share links.
- `CANVAS_API_KEY`: optional; without it the key in `data/api-key.json` is used. Save the value,
  because the `openssl rand` above produces a new key every time it runs.

**2. Set up the reverse proxy.** An example with [Caddy](https://caddyserver.com) (`/etc/caddy/Caddyfile`),
which handles HTTPS certificates itself and only forwards `/api/v1`:

```caddyfile
canvas.example.com {
	# Only the API is exposed; the UI and other endpoints are not.
	# For share links, add /s/* and /_astro/* to this path list.
	@api path /api/v1 /api/v1/*
	handle @api {
		# Optional but recommended: only accept your n8n/Hermes server's IP.
		# @outside not remote_ip 203.0.113.10
		# respond @outside 403

		reverse_proxy 127.0.0.1:4321 {
			# Chat waits for the agent to finish; allow up to 10 minutes.
			transport http {
				response_header_timeout 10m
			}
			# Do not hold back reply chunks in stream mode.
			flush_interval -1
		}
	}
	handle {
		respond 404
	}
}
```

To put the whole app on the domain (UI behind sign-in), set `CANVAS_LOGIN_USER` and
`CANVAS_LOGIN_PASSWORD`, then forward everything instead of only `/api/v1`: replace the `@api` and
`handle` blocks above with a single `reverse_proxy 127.0.0.1:4321 { ... }` using the same options.
Serve it over HTTPS (Caddy does this by itself) and keep the proxy's default `Host`,
`X-Forwarded-Proto` and `X-Forwarded-For` headers: the app uses them for the cookie's `Secure`
flag, for share-link addresses, and to limit sign-in attempts per client (8 wrong tries, then a
15-minute wait). Anyone who signs in can run the agent on this machine, so use a long password.

Then `sudo systemctl reload caddy`. (nginx works too: forward `location /api/v1` to
`http://127.0.0.1:4321` with `proxy_set_header Host $host;`, `proxy_read_timeout 600s;`, and
`proxy_buffering off;`.)

**3. Test from another machine**

```bash
curl -s -H "Authorization: Bearer $KEY" https://canvas.example.com/api/v1/agents
```

A `401` reply means the key is wrong; `403` means the domain is not in `CANVAS_ALLOWED_HOSTS` yet.

**4. Use it in n8n** (*HTTP Request* node)

| Task | Node settings |
| --- | --- |
| All requests | Header `Authorization` = `Bearer <key>` (save it as a *Header Auth* credential) |
| Get a project | `POST https://canvas.example.com/api/v1/projects`, JSON body `{ "name": "..." }`; use `project.id` |
| Create a design | `POST https://canvas.example.com/api/v1/designs`, JSON body `{ "title": "...", "preset": "ig-feed", "projectId": "..." }` |
| Send a chat | `POST .../designs/{{ $json.design.id }}/chat`, JSON body `{ "message": "...", "agent": "claude" }`; raise **Options → Timeout** to 600000 ms |
| Attach an image | `POST .../uploads`, Body Content Type *Form-Data*, field `file` of type *n8n Binary File*; use the `src` from the reply in `attachments` |
| Download the result | `GET` to `canvas.slides[0].png` from the chat reply, **Response Format** = *File* |
| Upload raw video | `POST .../videos?design=<id>&name=clip.mp4`, Body Content Type *n8n Binary File* |
| Long work as a job | Add `"async": true` to the chat body (or `POST .../voice-over`, `.../music`, `.../video`), then loop *Wait* 10 s → `GET {{ $json.job.url }}` until `job.status` is not `running` |

Notes:

- n8n in **Docker on the same computer** needs no proxy: run the container with
  `--network host` and call `http://127.0.0.1:4321/api/v1/...`.
- Without a domain (IP only) automatic HTTPS is not available. The safe option is a private tunnel
  (Tailscale or `ssh -L 4321:127.0.0.1:4321 user@public-ip` from the n8n server), which needs
  no settings at all in this app.
- The API key is equivalent to a password: anyone holding it can run the agent with your CLI
  account. Replace the key if it has ever leaked (delete `data/api-key.json` or change `CANVAS_API_KEY`,
  then restart the server).
- Only one chat can run at a time on a design (`409` on a clash); arrange your workflow to run
  sequentially.

## How it works

```
Browser ──POST /api/chat──▶ Astro (Node) ──spawn──▶ claude -p … ──stdio──▶ MCP server "canvas"
   ▲            SSE ◀──────── stdout stream-json                               │
   └──GET /api/canvas (polling 1 s)────▶ data/canvases/<id>.json ◀ read/write ─┘
```

1. **`POST /api/chat`** (`src/pages/api/chat.ts`) receives `{ message }` and then
   runs, through `child_process.spawn` with an argument array (no shell):

   ```
   claude -p --output-format stream-json --verbose --include-partial-messages
          --mcp-config '{ the "canvas" server, with --design <id> }' --strict-mcp-config
          --tools Read,WebFetch,WebSearch,ToolSearch --disallowedTools <the private files>
          --allowedTools "mcp__canvas__*" WebFetch WebSearch [--resume <conversation id of the active design>] -- <message>
   ```

   Each JSON line from stdout is forwarded to the browser as SSE (`event: claude`).
   Messages are sent to the active design: the `session_id` from the CLI is recorded on that design in
   `data/designs.json` and used for `--resume` on the next message. If the request is canceled, the process gets a `SIGTERM` (then `SIGKILL`
   if needed). A failed spawn or an exit code ≠ 0 is sent as `event: error` along with
   the tail of stderr.

   Three things that deliberately differ slightly from the usual `-p <message>` form:
   - the message is placed after `--`, because a message starting with `-` would be treated as an option by the CLI;
   - `--include-partial-messages` so that text streams per token;
   - `--strict-mcp-config` so that only the canvas MCP server is loaded (other MCPs belonging to
     your account are left out, and startup is faster). Remove this flag in `chat.ts` if you do not want it.

2. **The MCP server** (`mcp-server/index.ts`, stdio transport, started for one design)
   provides `get_canvas`, `add_element`, `update_element`, `delete_element`,
   `clear_canvas`, `add_slide`, `delete_slide`, `move_slide`, `select_slide`, `set_canvas_size`, `check_slide`,
   `restack_element` (which element is in front), `list_uploads`,
   the video tools `set_scene`, `watch_video` (frames, cuts and speech of an uploaded clip;
   `src/lib/watch.ts`), `get_transcript`, `fix_transcript`, `cut_clip`, `split_at` (split a
   scene or an element at a second), `set_captions`, `set_sound` (music and voice-over from
   uploaded files: choose, volume, start, remove),
   and the image tools `search_images`, `import_image`, `draw_svg` (`src/lib/images.ts`): stock
   photo search, download from a public URL (private and local network addresses are refused),
   and SVG drawn by the agent, sanitized and rendered to PNG. All three save into `data/uploads/`.
   `add_effect` (`src/lib/effects.ts`) gives a slide light and depth with a named finishing effect
   drawn from the design system: backdrop, dots, ripple, vignette and grain are layers, stacked where
   their kind belongs; glow, shadow and corners are part of their element (`effects`). `add_cursor` adds a mouse cursor that travels to elements and clicks them.
   Input is validated with zod, and elements whose box leaves the canvas bounds are rejected.
   All tools read/write the canvas of that design, `data/canvases/<id>.json`.

   The agent cannot see the canvas, so the server also acts as a design harness
   (`src/lib/lint.ts`): `add_element` / `update_element` refuse text that would be squeezed into
   a box too narrow for it and say how to fix it, and `check_slide` returns the slide's design
   problems (text fit, size, overlap, contrast, off-palette colors, margins, density) together
   with a rendered picture of the slide. `CLAUDE.md` tells the agent to run it after every slide
   and gives the layout, type-scale and color rules it designs by.

   The same harness covers the finish. A short request ("make a reel about X") names no technique,
   so the agent's instructions carry them ("Craft" in `CLAUDE.md`): passes for structure, light and
   depth, motion and camera. Images (feed posts, carousels, slides) are `plain`, without effects,
   unless you ask for a look or an effect by name; a video gets a look with effects by default
   (`clean`, `cinematic`, `bold` or `editorial`) unless you ask for a plain one. `check_slide`
   reports, for a video, a slide with no light or depth and timing
   that does not work (nothing moves, everything arrives at once, text gone before it can be
   read, an element that never shows, a late hook), and with `at` it returns the slide as the
   video shows it at given seconds, so the agent can look at its motion. You can steer it with
   the same words in chat: "pakai look cinematic", "tambah glow di angkanya", "tanpa grain".

3. **The canvas** (`src/scripts/canvas-view.ts`) polls `GET /api/canvas` every 1 second and
   renders the state as SVG with a `viewBox` at the original size, then scales it to fit the screen.

4. **`CLAUDE.md`** holds the agent instructions (always `get_canvas` first, adapt the layout to
   the ratio, reply briefly in the user's language). The CLI loads it automatically because it is run
   from the project root.

### Designs and data files

Every design has its canvas in `data/canvases/<id>.json`, with its undo steps in `data/history/<id>/`.
`data/designs.json` stores `{ active, designs, projects }`: `active` is the design each user has open, each
design names its project in `projectId`, and each project its `ownerId` and `members`. The design system is
stored inside the design's canvas (`designSystem`), so it moves along with the design. Invited users are in
`data/users.json` (passwords as scrypt hashes). Every request runs as one user on one design
(`src/lib/context.ts`); who may open what is decided in `src/lib/designs.ts`. The chat history shown in the panel
is stored in the browser (localStorage) per design; what the agent remembers is still managed by the `claude` CLI.

### Format of `data/canvases/<id>.json`

```json
{
  "preset": "ig-feed",
  "width": 1080,
  "height": 1440,
  "activeSlide": 1,
  "slides": [
    {
      "id": "sl_x1y2z3",
      "duration": 4,
      "transition": "none",
      "elements": [
        { "id": "el_ab12cd", "type": "rect", "x": 0, "y": 0, "width": 1080, "height": 1440, "fill": "#1e2a44", "text": "" }
      ]
    }
  ]
}
```

`activeSlide` is 1-based. `duration` (seconds) and `transition` (`none`, `fade`, `slide`, `morph`) are the
slide's timing in the exported video; `camera` is the slide's camera keyframes
(`[{ t, zoom, x, y, ease }]`: second of the slide, zoom 1..8, and the point at the center of the
picture as shares of the slide's width and height; `[]` = no camera). `captions` at the root is
the look of the subtitles (`{ size, position, color, maxWords, plate, highlight, highlightColor }`), or `null`. `music` at the root is the video's background track
(`{ src, volume, name, duration }`, `src` pointing to `/api/audio/...` in `data/audio/`), or `null`.
`voice` is the voice-over track (`{ src, volume, name, duration, start, duck }`: `start` = the
second it begins, `duck` = turn the music down while it plays), or `null`. Files in the old format (`elements` directly at the root) are automatically read
as a single slide.

`type` can be `rect`, `circle`, `triangle`, `text`, `line`, `arrow`, `image`, `video`, `table`, `chart`,
`polygon` (other shapes through `shape`), `node` (flowchart/network/icon items), or `connector`
(connector lines).
Type-specific data: `src` (image; for a video, its poster frame), `video` + `trimStart` + `muted` (video), `animIn` + `animStart` + `animDuration` + `animOut` + `animEnd` (animation in the video), `keyframes` (`[{ t, dx, dy, scale, rotate, opacity, ease }]`: its own motion during the slide) + `pinned` (not moved by the slide's camera), `strokeWidth` + `direction` (line/arrow), `cells` (table),
`chartType` + `data` (chart), `kind` (node), `from` + `to` + `arrow` (connector). Each element also stores styles: `opacity`, `radius`, `fontFamily`, `bold`, `italic`, `underline`,
`strike`, `uppercase`, `align` (older elements without these fields automatically use the default values).

Images may only point to uploaded files (`/api/uploads/...`); the file type is detected from
its contents, not from its name. Video clips may only point to `/api/videos/...` (stored in
`data/videos/`, each with a small `.json` holding its length and size).

`x`,`y` is the top-left corner of the bounding box for all types. `circle` is drawn as an
ellipse that fits the box; `text` uses the box height as the font size (divided by the number of lines)
and is compressed when it is wider than its box. Later elements sit on top.

## Structure

```
astro.config.mjs        SSR + Node standalone adapter, host 127.0.0.1
mcp.json                MCP configuration to start the canvas server by hand
CLAUDE.md               agent instructions
mcp-server/index.ts     MCP server "canvas"
src/lib/canvas.ts       canvas model, validation, operations (used by API + MCP)
src/lib/designs.ts     projects and designs (canvas + conversation), switch/create/delete
src/lib/design-*.ts     design system schema + extraction from a website
src/lib/library.ts      upload library: folders of uploaded images and clips
src/lib/videos.ts       video clips: upload, ffprobe check, conversion, poster, range serving
src/lib/audio.ts        background music: upload, conversion to AAC, range serving
src/lib/voice-script.ts the script for a voice-over, written by the agent from the scenes
src/lib/tts.ts          voice-over from a script: local engine (Piper) or a paid API, settings per project
src/lib/voice-over.ts   a voice-over recorded and placed scene by scene (API)
src/lib/music.ts        background music for a video: composed here or by a paid API; its settings
src/lib/music-track.ts  music made for a design and put on it in one go (API)
src/lib/music/          the composer: styles, arrangement, synth, drums, sound effects, mastering
src/lib/cues.ts         what happens when in a video (scenes, entrances, clicks), for its sound
src/lib/agent-settings.ts  the agent and model new designs start with
src/lib/llm-agent.ts    the agent "API": the loop of model and tools, and the conversations it keeps
src/lib/llm-services.ts the three formats it speaks: Claude, OpenAI, Chat Completions
src/lib/llm-settings.ts its service, key and model, from the Settings page
src/lib/web.ts          reading web pages and searching the web, for that agent
src/lib/transcribe.ts   speech to text for clips (local whisper.cpp or an API), stored per clip
src/lib/auto-edit.ts    cutting a clip into scenes at the speaker's pauses
src/scripts/morph.ts    the morph transition: a scene that begins with what is left of the one before
src/scripts/captions.ts subtitles as timed elements (shared by preview and export)
src/lib/effects.ts      finishing effects the agent asks for by name (backdrop, dots, glow, shadow, corners, ripple, ...) and the clicking cursor
src/lib/lint.ts         design checks for the agent: text fit, contrast, layout, and for video light, depth and timing
src/lib/export-video.ts design -> MP4 with ffmpeg (scenes, layers, animation frames, transitions, music, voice-over, loudness)
src/scripts/animation.ts element animation, motion keyframes and the camera as pure functions of time (shared by preview and export)
src/lib/video-jobs.ts   video export as a background job with progress
src/lib/pptx/           importing a PowerPoint file: package, colors, outlines, text layout, tables, charts
src/pages/s/[token]/    the share link: slideshow or video, all slides, one slide as a PNG, a video's files
src/scripts/player.ts   plays a design as a video in the browser (the editor's Play, and shared videos)
src/lib/store.ts        atomic JSON read/write
src/middleware.ts       only accepts local Host/Origin; requires sign-in when an account is set in env
src/pages/api/          chat.ts, canvas.ts, designs.ts, projects.ts, upload.ts, library.ts, uploads/[name].ts
src/pages/index.astro   the start page: projects and designs
src/pages/settings.astro  Settings: AI agents, LLM API, voice-over, music, subtitles, stock photos
src/pages/project/[id].astro  the editor, for the designs of one project
src/scripts/            browser scripts (left menu, chat, canvas + slide strip, timeline, editor, toolbar, Layers panel, download)
data/                   designs.json, users.json, canvases/, history/, uploads/, videos/, audio/ (created automatically)
```

## Security

- The server only listens on `127.0.0.1` (dev: `astro.config.mjs`; production: `HOST` in `npm start`).
- The middleware rejects requests with a non-loopback `Host` header or an `Origin` from another site,
  so that other web pages in the browser cannot give the agent orders.
- Hosts other than loopback are accepted only when listed in `CANVAS_ALLOWED_HOSTS` (used when
  placed behind a reverse proxy). There `/api/v1` and `/s/` share links always work; the UI and the
  rest of `/api` work only when sign-in is configured, and answer `403` otherwise.
- Requests that change state must carry an `Origin` matching `Host`, and sign-in is limited to
  8 wrong attempts per client per 15 minutes.
- `/s/<token>` share links are read-only and need no sign-in; their guard is a random 128-bit token
  in the address, so treat the link like a file you send.
- UI sign-in (optional): set `CANVAS_LOGIN_USER` and `CANVAS_LOGIN_PASSWORD` in env or in the
  `.env` file (example: `.env.example`), then restart the server. The UI and `/api` other than
  `/api/v1` then require signing in at `/login`; the session is kept in a signed cookie for 7 days,
  and changing the password signs everyone out. This is the owner; the users they invite are in
  `data/users.json` (see "Several users"). When both variables are empty, the UI is open without sign-in. `/api/v1` is not affected and keeps using the API key.
- Exception: `/api/v1` may be called from other origins, but requires the API key
  (`data/api-key.json`, not tracked by git). Anyone holding that key can run the agent
  on this computer, so treat it like a password.
- This app never reads or stores the credentials/tokens of any agent CLI. (The key of an LLM API is one
  you enter yourself; see "An LLM API instead of a CLI".)
  Authentication is handled entirely by each CLI; only the conversation id and its title are stored.
- The agent is only allowed to use the canvas tools, read the web, and view attached images. Terminal
  commands and file edits are denied, and so is reading `.env` and the JSON files in `data/` (except by
  Antigravity, which only the owner can use). The per-CLI rules are in `src/lib/agents.ts`.

## Notes

- Every chat message is one `claude -p` invocation and uses your Claude account's quota.
- Optional variables: `CLAUDE_BIN` (path to the `claude` binary), `CANVAS_DATA_DIR` (location of the data folder),
  `PORT` (production mode port).

## License

Open source under the [Apache License 2.0](LICENSE) — free to use, modify, fork, and redistribute,
including commercially.

**Credit is required.** If you fork this project or rebuild it under a new name or branding, you must
keep the attribution in [NOTICE](NOTICE) and show it in your version (a NOTICE file, the README/docs,
or an "About"/credits screen), for example:

> Based on Mini Canvas by Frendi Triarista (https://frendi.web.id)

Copyright 2026 Frendi Triarista ([frendi.web.id](https://frendi.web.id)).
