/**
 * A voice-over script written from the video itself: what every scene shows and for how long
 * goes to the design's agent (Claude Code, Codex, Antigravity or the LLM API), which answers with the
 * words to speak. No tools are involved: one question, one text answer.
 *
 * The CLI runs in an empty folder, so the canvas instructions of this project (CLAUDE.md) and
 * its MCP server stay out of it.
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AGENTS, CODEX_LOCKED, isAgentAvailable, mayUseAgent, type AgentId } from './agents.ts';
import type { CanvasState } from './canvas.ts';
import { isMainUser } from './context.ts';
import { DESIGN_ID_RE } from './designs.ts';
import { LlmError, askLlm } from './llm-services.ts';
import { llmService } from './llm-settings.ts';
import { dataPath } from './store.ts';
import { readTranscript } from './transcribe.ts';
import { MAX_TTS_CHARS } from './tts.ts';
import { VideoError } from './videos.ts';

/** Words a voice speaks per second at a calm pace (Indonesian and English are close). */
const WORDS_PER_SECOND = 2.2;

const seconds = (n: number) => `${Math.round(n * 10) / 10}s`;

/** What the video shows, scene by scene, as text for the writer. */
export async function videoOutline(canvas: CanvasState): Promise<{ outline: string; total: number; hasContent: boolean }> {
  const lines: string[] = [];
  let at = 0;
  let hasContent = false;
  for (const [i, slide] of canvas.slides.entries()) {
    lines.push(`Scene ${i + 1} (${seconds(at)} to ${seconds(at + slide.duration)}, ${seconds(slide.duration)} long):`);
    // In the order the viewer meets them: by the moment they appear, then top to bottom.
    const shown = [...slide.elements].sort((a, b) => (a.animStart ?? 0) - (b.animStart ?? 0) || a.y - b.y);
    let empty = true;
    for (const el of shown) {
      if (el.type === 'text' && el.text?.trim()) {
        lines.push(`  - text on screen: "${el.text.replace(/\s+/g, ' ').trim()}"`);
      } else if ((el.type === 'node' || el.type === 'connector') && el.text?.trim()) {
        lines.push(`  - diagram label: "${el.text.replace(/\s+/g, ' ').trim()}"`);
      } else if (el.type === 'table' && el.cells?.length) {
        lines.push(`  - table: ${el.cells.map((row) => row.join(' | ')).join(' / ').slice(0, 400)}`);
      } else if (el.type === 'chart' && el.data?.length) {
        lines.push(`  - ${el.chartType ?? 'bar'} chart: ${el.data.map((d) => `${d.label} = ${d.value}`).join(', ').slice(0, 400)}`);
      } else if (el.type === 'video' && el.video) {
        const from = el.trimStart ?? 0;
        const transcript = await readTranscript(el.video);
        const said = (transcript?.words ?? [])
          .filter((w) => w.start >= from && w.start < from + slide.duration)
          .map((w) => w.text)
          .join(' ');
        lines.push(
          said && !el.muted
            ? `  - video clip in which someone already says: "${said.slice(0, 600)}" (do not talk over this; leave this scene silent or add at most a few words)`
            : said
              ? `  - muted video clip; in it someone says: "${said.slice(0, 600)}"`
              : '  - video clip (its picture is not described)',
        );
      } else if (el.type === 'image') {
        lines.push('  - a picture (not described)');
        continue; // a picture alone gives the writer nothing to go on
      } else continue;
      empty = false;
    }
    if (empty) lines.push('  - (nothing to read in this scene)');
    else hasContent = true;
    at += slide.duration;
  }
  return { outline: lines.join('\n'), total: at, hasContent };
}

function prompt(outline: string, total: number, hint: string, dialect: string): string {
  const words = Math.max(8, Math.round(total * WORDS_PER_SECOND));
  return [
    'Write the voice-over script for a short video. Below is what the video shows, scene by scene, with the time of each scene.',
    '',
    outline,
    '',
    'Rules:',
    `- The video is ${seconds(total)} long. The whole script must be speakable in that time at a calm pace: at most ${words} words in total, and for each scene about ${WORDS_PER_SECOND} words per second of that scene.`,
    dialect
      ? `- Write it the way people speak in this dialect or style: "${dialect}". Use its typical words, particles and sentence rhythm, written the way it is pronounced, but keep it understandable to a general audience and keep names and product terms as they are on screen.`
      : '- Write in the language of the text on screen.',
    '- One line per scene, in scene order, with nothing else on the line: no scene numbers, no timestamps, no labels, no quotes, no stage directions. A scene that needs no words gets no line.',
    '- Do not just read the on-screen text aloud: say what it means, in natural spoken sentences that connect from one scene to the next. Open with a hook and end with the call to action if the video has one.',
    '- Use only facts that are in the video. No emoji, no symbols, no markdown; write numbers the way they are spoken if they would be read wrongly.',
    hint ? `- The user also asks: ${hint}` : '',
    '',
    'Answer with the script only. Do not use any tools and do not ask questions.',
  ]
    .filter((line, i, all) => line !== '' || all[i - 1] !== '')
    .join('\n');
}

function runCli(bin: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 3 * 60 * 1000);
    child.stdout.on('data', (chunk: Buffer) => {
      if (out.length < 8 * 1024 * 1024) out += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err = (err + chunk.toString('utf8')).slice(-2000);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 || out.trim()) resolve(out);
      else reject(new Error(`${path.basename(bin)} exited with ${code}: ${err.trim().slice(-400)}`));
    });
  });
}

const jsonLines = (out: string): any[] =>
  out.split('\n').flatMap((line) => {
    try {
      return line.trim().startsWith('{') ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });

/** Ask one agent a question and return its text answer; no tools, no project context. */
async function ask(agent: AgentId, model: string | null, question: string, cwd: string): Promise<string> {
  if (agent === 'api') {
    const service = llmService();
    if ('missing' in service) throw new LlmError(service.missing);
    return askLlm(service, question, model ?? undefined);
  }
  const bin = AGENTS[agent].bin;
  if (agent === 'claude') {
    const out = await runCli(
      bin,
      ['-p', ...(model ? ['--model', model] : []), '--output-format', 'json', '--strict-mcp-config', '--tools', '', '--', question],
      cwd,
    );
    const result = JSON.parse(out.trim().split('\n').pop() ?? '{}') as { result?: string; is_error?: boolean };
    if (result.is_error) throw new Error(`claude: ${String(result.result).slice(0, 300)}`);
    return result.result ?? '';
  }
  if (agent === 'codex') {
    const out = await runCli(
      bin,
      ['exec', ...CODEX_LOCKED, ...(isMainUser() ? [] : ['--ignore-user-config']), '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"', ...(model ? ['-c', `model=${JSON.stringify(model)}`] : []), '--', question],
      cwd,
    );
    const messages = jsonLines(out).filter((e) => e.type === 'item.completed' && e.item?.type === 'agent_message' && e.item.text);
    return String(messages.at(-1)?.item.text ?? '');
  }
  const out = await runCli(bin, ['--output-format', 'stream-json', ...(model ? ['--model', model] : []), '-p', question], cwd);
  return jsonLines(out)
    .map((e) => (e.event === 'step_update' ? (e.step_update ?? e) : null))
    .filter((step) => step?.step_type === 'agent_response' && typeof step.text_delta === 'string')
    .map((step) => step.text_delta as string)
    .join('');
}

/** The answer as a script: the lines only, without fences, labels or blank lines. */
function tidy(answer: string): string {
  return answer
    .replace(/```[a-z]*\n?/gi, '')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]\s+|(?:scene|adegan)\s*\d+\s*[:.)-]\s*|\d+\s*[.):-]\s+)/i, '').replace(/\*\*/g, '').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, MAX_TTS_CHARS);
}

/**
 * Write a voice-over script for this video with the design's agent (or, if that one cannot be
 * used, the first one that can). `hint` = extra wishes of the user (tone, length, language).
 */
export async function writeVoiceScript(
  canvas: CanvasState,
  preferred: { agent: AgentId; model: string | null },
  hint = '',
  dialect = '',
): Promise<{ script: string; agent: string }> {
  const { outline, total, hasContent } = await videoOutline(canvas);
  if (!hasContent) throw new VideoError('This video has no text to write a script from yet. Add the slides first, or write the script yourself.', 422);

  const order: AgentId[] = [preferred.agent, ...(Object.keys(AGENTS) as AgentId[]).filter((id) => id !== preferred.agent)];
  let agent: AgentId | null = null;
  for (const id of order) {
    if (!mayUseAgent(id)) continue;
    if (await isAgentAvailable(id)) {
      agent = id;
      break;
    }
  }
  if (!agent) throw new VideoError('There is no AI agent here (Claude Code, Codex, Antigravity, or an LLM API set up in Settings), so the script cannot be written for you.', 501);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'mini-canvas-script-'));
  try {
    const answer = await ask(agent, agent === preferred.agent ? preferred.model : null, prompt(outline, total, hint.trim().slice(0, 300), dialect.replace(/["\n]/g, ' ').trim()), dir);
    const script = tidy(answer);
    if (!script) throw new Error('empty answer');
    return { script, agent: AGENTS[agent].label };
  } catch (err) {
    if (err instanceof VideoError) throw err;
    console.error('[voice script]', err instanceof LlmError ? err.message : err);
    if (err instanceof LlmError) throw new VideoError(err.message, 502);
    throw new VideoError(`${AGENTS[agent].label} could not write the script. Check that it is signed in (send a message in Chat), then try again.`, 502);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------- The script kept per design ----------
//
// The script in the Sound tab is kept on the server, one text file per design
// (data/voice-scripts/<design id>.txt), so it is still there after a reload or a switch of design
// and does not have to be written or generated again.

const scriptFile = (designId: string) => dataPath(`voice-scripts/${designId}.txt`);

/** The script kept for a design; "" if there is none. */
export async function readSavedScript(designId: string): Promise<string> {
  if (!DESIGN_ID_RE.test(designId)) return '';
  return readFile(scriptFile(designId), 'utf8').catch(() => '');
}

/** Keep (or with "" forget) the script of a design. */
export async function saveScript(designId: string, text: string): Promise<void> {
  if (!DESIGN_ID_RE.test(designId)) return;
  const file = scriptFile(designId);
  if (!text.trim()) return void (await rm(file, { force: true }));
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, text, 'utf8');
  await rename(tmp, file);
}

/** What was said in the voice-over on the video, as text (from its transcript); "" if none. */
export async function voiceOverText(canvas: CanvasState): Promise<string> {
  // Each clip in the order it is heard, with the words of its own part of the file.
  const parts: string[] = [];
  for (const voice of [...canvas.voice].sort((a, b) => a.start - b.start)) {
    const transcript = await readTranscript(voice.src);
    const until = voice.length > 0 ? voice.offset + voice.length : Infinity;
    const heard = transcript?.words.filter((w) => (w.start + w.end) / 2 >= voice.offset && (w.start + w.end) / 2 < until) ?? [];
    parts.push(...heard.map((w) => w.text));
  }
  return parts.join(' ').replace(/\s+([,.!?;:])/g, '$1').trim();
}
