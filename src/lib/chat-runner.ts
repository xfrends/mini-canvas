/**
 * Chat core: runs the agent CLI for one message on the ACTIVE design and
 * reports progress through a callback. Used by two paths:
 * - /api/chat                    (the Chat panel in the browser)
 * - /api/v1/designs/:id/chat    (API for other applications)
 *
 * Events reported:
 *   design  { designId }        once; our design id, not the id in the CLI
 *   claude   <raw JSON line>      Claude Code output as is
 *   agent    <AgentEvent>         other CLIs' output in the uniform shape
 *   error    { message }          spawn failed / exit code != 0
 *   done     { code }             always last
 *
 * Authentication is entirely up to each CLI; no credentials are read or
 * stored here.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { AGENTS, AGENT_IDS, MODEL_RE, isAgentAvailable, type AgentDef, type RunContext } from './agents.ts';
import {
  chatFinished,
  chatStarted,
  forgetClaudeSession,
  getActiveDesign,
  isChatRunning,
  recordChat,
  setDesignAgent,
  type Design,
} from './designs.ts';
import { listLibrary, rootOf, type LibraryItem } from './library.ts';
import { prepareTranscripts } from './transcribe.ts';
import { UPLOAD_SRC_RE, uploadFileOf } from './uploads.ts';

export const chatInputSchema = z.object({
  message: z.string().trim().min(1).max(60_000),
  agent: z.enum(AGENT_IDS).optional(),
  /** null = the CLI's default model; omitted = use the design's model. */
  model: z.string().regex(MODEL_RE).nullable().optional(),
  /** Attached images: uploaded `src` + original size (only a note for the agent). */
  attachments: z
    .array(
      z.object({
        src: z.string().regex(UPLOAD_SRC_RE),
        width: z.number().int().positive().max(20_000).optional(),
        height: z.number().int().positive().max(20_000).optional(),
      }),
    )
    .max(6)
    .default([]),
});
export type ChatInput = z.infer<typeof chatInputSchema>;

/**
 * Harness: appended to every message sent to the agent. The instructions, tool descriptions and
 * tool results are all in English, which pulls agents toward answering in English (or mixing
 * languages mid-turn); a reminder right next to the user's words keeps the reply in their language.
 */
const LANGUAGE_NOTE =
  "\n\n[Reply in the same language as the user's message above, including any progress notes " +
  'between tool calls. Write slide text in that language too unless the user asked for another.]';

/**
 * Harness: a short request ("make a reel about X") names no technique, and the agent then tends to
 * stop at a layout that is correct but, for a video, flat and still. The passes that finish a design are in its
 * instructions ("Craft"); a reminder next to the user's words is what makes it run them unasked.
 * It is worded so that a small edit stays a small edit.
 */
const CRAFT_NOTE =
  '\n\n[If this asks for a new design, slide, carousel or video: take it through the passes in "Craft" in your ' +
  'instructions (structure; for a video also light and depth, motion and camera) and look at the result with check_slide ' +
  '(an animated slide also with `at`) before you answer. A video gets effects by default: pick one look, say which in a ' +
  'progress note, and use add_effect, unless the user or the design system asks for a plain one. An image (feed post, ' +
  'carousel, slides, thumbnail) stays plain: use add_effect there only if the user or the design system asks for an ' +
  'effect or for a look that has them. If it is a small edit or a question, change only what was asked.]';

/** Files listed per top folder in the note; the agent gets the rest from list_uploads. */
const LIBRARY_LISTED = 8;

/** What each top folder of the upload library is for, as an instruction to the agent. */
const LIBRARY_ROLES: Record<string, string> = {
  reference:
    'examples to FOLLOW. Look at them first (open the file paths) and match their style: layout, colors, type, ' +
    'the kind of pictures. For a video call watch_video with its `video` path FIRST (frames, cuts and what is said) and ' +
    'match its pacing, structure, subtitle style and on-screen text. Do not place them in the design unless asked.',
  asset:
    'the material to USE in the carousel, slide or video: logos, photos, screenshots, clips, music. Prefer these over ' +
    'drawing or importing something else, and place the ones that fit what each slide says.',
  raw:
    'the footage a video is BUILT FROM. When the user asks for a video, start from these clips (add the clip to a ' +
    'slide, then follow "Editing a raw talking video" in your instructions) instead of an empty canvas.',
};

/**
 * A note about the user's upload library (Uploads menu), added to every message while the
 * library has files: which folders have what, and what the agent must do with each.
 */
export async function libraryNote(message = ''): Promise<{ note: string; hasFiles: boolean }> {
  const library = await listLibrary().catch(() => null);
  if (!library || library.items.length === 0) return { note: '', hasFiles: false };

  const pathOf = (place: string) => {
    const own = library.folders.find((f) => f.id === place);
    const root = library.roots.find((r) => r.id === (own?.parent ?? place));
    return own ? `${root?.name} / ${own.name}` : (root?.name ?? '');
  };
  const describe = async (item: LibraryItem): Promise<string> => {
    const where = `[${pathOf(item.folder)}${item.shared ? ', shared by the designs of this project' : ''}]`;
    if (item.kind === 'audio') return `${where} sound "${item.audio?.name || 'Music'}"${item.audio ? ` ${item.audio.duration}s` : ''}, src: ${item.src} (goes on the video as music or voice-over with set_sound, when the user asks for it)`;
    // A clip is looked at through its poster frame, which is an uploaded image.
    const file = await uploadFileOf(item.src);
    const look = file ? `, file: ${file}` : '';
    if (item.kind === 'video' && item.video) {
      const v = item.video;
      return `${where} video ${v.name ? `"${v.name}" ` : ''}${v.duration}s ${v.width}x${v.height}, src (poster): ${item.src}, video: ${v.video}${look} (poster frame only; watch_video shows the rest)`;
    }
    return `${where} image, src: ${item.src}${look}`;
  };

  const sections: string[] = [];
  for (const root of library.roots) {
    const inside = new Set([root.id, ...library.folders.filter((f) => f.parent === root.id).map((f) => f.id)]);
    const items = library.items.filter((item) => inside.has(item.folder));
    if (items.length === 0) continue;
    const listed = await Promise.all(items.slice(0, LIBRARY_LISTED).map(describe));
    const more = items.length > listed.length ? `\n   … and ${items.length - listed.length} more: call list_uploads.` : '';
    sections.push(
      `- ${root.name} (${items.length} file${items.length === 1 ? '' : 's'}): ${LIBRARY_ROLES[root.id] ?? ''}\n` +
        listed.map((line, i) => `   ${i + 1}. ${line}`).join('\n') +
        more,
    );
  }
  // Reference videos get their transcript started here, so watch_video has the words in time.
  const references = library.items.filter((item) => item.video?.hasAudio && rootOf(library, item.folder) === 'reference');
  // A video the user names in this message goes first: it is the one the agent will look at.
  const asked = (item: LibraryItem) => (item.video?.name && message.toLowerCase().includes(item.video.name.toLowerCase()) ? 0 : 1);
  void prepareTranscripts([...references].sort((a, b) => asked(a) - asked(b)).map((item) => item.video!.video));
  if (sections.length === 0) return { note: '', hasFiles: false };
  return {
    hasFiles: true,
    note:
      `\n\n[The user's upload library (Uploads menu) for this design${library.design.title ? ` "${library.design.title}"` : ''}, with the files shared by all designs of the project "${library.project.name}". Whenever you make or change a design, use what is in it; ` +
      'a folder inside a top folder says what its files are for. If the request has nothing to do with these files ' +
      '(a small edit, a question), leave them alone.]\n' +
      sections.join('\n'),
  };
}

export type ChatEventName = 'design' | 'claude' | 'agent' | 'error' | 'done';
export type ChatEmit = (event: ChatEventName, data: unknown) => void;

/** A chat request rejected before the agent runs; `status` = the matching HTTP code. */
export class ChatRejected extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface PreparedChat {
  design: Design;
  agent: AgentDef;
  /** The user's original message (for the design title). */
  message: string;
  resumeId: string | null;
  args: string[];
}

/** Project root = the server's cwd; this is where mcp.json and CLAUDE.md/AGENTS.md live. */
const PROJECT_ROOT = process.cwd();
const STDERR_LIMIT = 4000;

/**
 * Check the request and prepare its CLI command. Throws ChatRejected if the
 * agent is not installed, an attachment is missing, or another agent is still working.
 */
export async function prepareChat(input: ChatInput): Promise<PreparedChat> {
  // Only one agent may edit the working canvas at a time.
  if (isChatRunning()) throw new ChatRejected('The agent is still working. Wait for it to finish or stop it first.', 409);

  // The design is fixed once at the start; while the chat runs, the server rejects switching designs.
  const design = await getActiveDesign();
  const agentId = input.agent ?? design.agent;
  const agent = AGENTS[agentId];
  if (!(await isAgentAvailable(agentId))) {
    throw new ChatRejected(
      `${agent.label} is not installed on this computer (command \`${agent.bin}\` not found).`,
      400,
    );
  }
  // Switching agents = a new conversation in that CLI (the canvas stays).
  const resumeId = agentId === design.agent ? design.claudeSessionId : null;
  // The design's model applies only to the same agent; another agent starts from its default model.
  const model = input.model !== undefined ? input.model : agentId === design.agent ? design.model : null;

  // Image attachments: make sure the files exist, then tell the agent their src and location.
  const images: { src: string; file: string; size: string }[] = [];
  for (const item of input.attachments) {
    const file = await uploadFileOf(item.src);
    if (!file) throw new ChatRejected('Attachment not found. Upload the image again.', 400);
    images.push({ src: item.src, file, size: item.width && item.height ? `, ${item.width}x${item.height} px` : '' });
  }
  const attachmentNote =
    images.length === 0
      ? ''
      : `\n\n[Attachments from the user: ${images.length} image(s)]\n` +
        images.map((img, i) => `${i + 1}. src: ${img.src} (file: ${img.file}${img.size})`).join('\n') +
        '\nView the image contents via the file path if needed. To place it on the canvas, use add_element ' +
        'with type "image" and the src above, and keep its original aspect ratio.';
  const library = await libraryNote(input.message);
  const prompt = input.message + attachmentNote + library.note + CRAFT_NOTE + LANGUAGE_NOTE;

  await setDesignAgent(design.id, agentId, model);
  const context: RunContext = {
    message: prompt,
    model,
    images: images.map((img) => img.file),
    readUploads: images.length > 0 || library.hasFiles,
    resumeId,
    root: PROJECT_ROOT,
  };
  try {
    await agent.prepare?.(context);
  } catch (err) {
    throw new ChatRejected(`Failed to prepare ${agent.label}: ${String(err)}`, 500);
  }
  // Args are an array and there is NO shell, so the message is never interpreted by a shell.
  return { design, agent, message: input.message, resumeId, args: agent.args(context) };
}

/**
 * Run the agent CLI to completion. `signal` stops it (client canceled /
 * connection dropped). The promise resolves after the `done` event is reported.
 */
export function runChat(chat: PreparedChat, signal: AbortSignal, emit: ChatEmit): Promise<void> {
  const { design, agent, message, resumeId, args } = chat;

  return new Promise((resolve) => {
    let finished = false;
    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      emit('done', { code });
      resolve();
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(agent.bin, args, {
        cwd: PROJECT_ROOT,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'], // stdin closed: the CLI doesn't wait for input
      });
    } catch (err) {
      emit('error', { message: `Failed to run ${agent.label}: ${String(err)}` });
      finish(null);
      return;
    }

    const killChild = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      // If it's still hanging on after 3 seconds, force it.
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 3000).unref();
    };
    if (signal.aborted) killChild();
    else signal.addEventListener('abort', killChild, { once: true });

    // Mark the agent as working until its process has really ended.
    chatStarted();
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        chatFinished();
      }
    };
    child.once('close', release);
    child.once('error', release);

    let announced: string | undefined;
    let gotAnswer = false; // true once the agent has answered
    let stderrTail = '';
    let spawnFailed = false;

    // stdout: one JSON object per line.
    const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity });
    lines.on('line', (line) => {
      if (!line.trim()) return;
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        return; // not JSON (e.g. a stray warning) -> ignore
      }
      if (!event || typeof event !== 'object') return;

      // The conversation id appears in each CLI's early events.
      const conversation = agent.conversationId(event);
      if (conversation && conversation !== announced) {
        announced = conversation;
        emit('design', { designId: design.id });
        // Save the conversation id so the next message in this design resumes it.
        recordChat(design.id, conversation, message).catch((err) =>
          console.error('[chat] failed to save design:', err),
        );
      }

      if (agent.answered(event)) gotAnswer = true;
      if (agent.translate) for (const translated of agent.translate(event)) emit('agent', translated);
      else emit('claude', line);
    });

    // stderr: keep only its tail for the error message.
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-STDERR_LIMIT);
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      spawnFailed = true;
      const hint =
        err.code === 'ENOENT'
          ? `Command \`${agent.bin}\` not found on PATH. Make sure ${agent.label} is installed.`
          : err.message;
      emit('error', { message: `Failed to run ${agent.label}: ${hint}` });
      finish(null);
    });

    // Finished only after the process exits AND all stdout lines have been sent.
    let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    let linesDone = false;
    const maybeFinish = () => {
      if (!exit || !linesDone || spawnFailed) return;
      const hint = agent.stderrHint?.(stderrTail);
      if (signal.aborted) {
        /* stopped by the user: no error message needed */
      } else if (exit.code !== 0 && resumeId && !gotAnswer) {
        // Resume failed before the agent answered: the old conversation no longer exists in the CLI.
        // Forget its id so the next message starts a new conversation on this canvas.
        forgetClaudeSession(design.id).catch(() => undefined);
        emit('error', {
          message:
            `This design's old conversation can't be resumed (its history was not found in ${agent.label}). ` +
            'Resend your message to start a new conversation on this canvas.',
        });
      } else if (exit.code !== 0) {
        const detail = stderrTail.trim() || (exit.signal ? `stopped by signal ${exit.signal}` : 'no message');
        emit('error', { message: hint ?? `${agent.label} exited with code ${exit.code ?? '-'}: ${detail}` });
      } else if (hint) {
        emit('error', { message: hint });
      }
      finish(exit.code);
    };
    lines.on('close', () => {
      linesDone = true;
      maybeFinish();
    });
    child.on('close', (code, sig) => {
      signal.removeEventListener('abort', killChild);
      exit = { code, signal: sig };
      maybeFinish();
    });
  });
}

/**
 * Wrap the chat run as a Server-Sent Events Response. `map` transforms each
 * event before it is sent (return an empty list to drop it).
 */
export function chatEventStream(
  chat: PreparedChat,
  request: Request,
  map: (event: ChatEventName, data: unknown) => { event: string; data: unknown }[] = (event, data) => [{ event, data }],
): Response {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  request.signal.addEventListener('abort', () => abort.abort(), { once: true });
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit: ChatEmit = (name, payload) => {
        for (const { event, data } of map(name, payload)) {
          if (closed) return;
          const text = typeof data === 'string' ? data : JSON.stringify(data);
          try {
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${text}\n\n`));
          } catch {
            closed = true; // the client is gone
          }
        }
      };
      void runChat(chat, abort.signal, emit).then(() => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
    // Called when the client closes the connection / the fetch is aborted.
    cancel() {
      closed = true;
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}
