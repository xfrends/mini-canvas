/** The agent "API" (lib/llm-agent.ts), with a made-up service in place of Anthropic, OpenAI and the others. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { readAgentDefault, saveAgentDefault } from '../src/lib/agent-settings.ts';
import type { AgentEvent } from '../src/lib/agents.ts';
import { AGENTS, listAgents, mayUseAgent } from '../src/lib/agents.ts';
import { collectChat } from '../src/lib/api-actions.ts';
import { ChatRejected, prepareChat, runChat } from '../src/lib/chat-runner.ts';
import { currentDesignId, runAs } from '../src/lib/context.ts';
import { deleteDesign, getDesigns, readDesignCanvas, setDesignAgent } from '../src/lib/designs.ts';
import { saveLlm } from '../src/lib/llm-settings.ts';
import { rasterizeSvg } from '../src/lib/render-png.ts';
import { uploadSrc, saveUpload } from '../src/lib/uploads.ts';
import { writeVoiceScript } from '../src/lib/voice-script.ts';
import { pageText } from '../src/lib/web.ts';
import { GET, POST } from '../src/pages/api/llm.ts';
import { asMain, call } from './api-helpers.ts';
import { canvasOf, text, useTempData } from './helpers.ts';

const dir = useTempData();
const ORIGIN = 'http://127.0.0.1:4321';
process.env.PATH = dir; // no agent CLI on this computer

// ---------- The made-up services ----------

interface Asked {
  url: string;
  headers: Headers;
  body: any;
}
type Reply = (asked: Asked) => Response | Promise<Response>;
const asked: Asked[] = [];
let replies: Reply[] = [];
const realFetch = globalThis.fetch;
beforeEach(async () => {
  asked.length = 0;
  replies = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const one = { url, headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : null };
    asked.push(one);
    const reply = replies.shift();
    assert.ok(reply, `not expected: ${url}`);
    return reply(one);
  }) as typeof fetch;
  await saveLlm({ service: 'anthropic', apiKey: 'sk-rahasia-1234', model: '', apiUrl: '', guests: false, searchKey: '' });
});
afterEach(() => {
  globalThis.fetch = realFetch;
  assert.equal(replies.length, 0, 'the service was asked less often than expected');
});

const sse = (events: object[], named = true) =>
  new Response(events.map((event) => `${named ? `event: ${(event as { type: string }).type}\n` : ''}data: ${JSON.stringify(event)}\n\n`).join('') + (named ? '' : 'data: [DONE]\n\n'), { headers: { 'content-type': 'text/event-stream' } });
const refusal = (status: number, message: string, more = {}) => () => new Response(JSON.stringify({ error: { type: 'x', message, ...more } }), { status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } });

type Block = { text: string } | { tool: string; input: object } | { note: string };
let made = 0;

/** An answer of Claude. */
const claude = (blocks: Block[], { stop, input = 1000 }: { stop?: string; input?: number } = {}): Reply => () =>
  sse([
    { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, cache_read_input_tokens: input - 10, cache_creation_input_tokens: 0, output_tokens: 1 } } },
    ...blocks.flatMap((block, index) => {
      const [start, deltas] =
        'text' in block
          ? [{ type: 'text', text: '' }, [{ type: 'text_delta', text: block.text }]]
          : 'note' in block
            ? [{ type: 'thinking', thinking: '', signature: '' }, [{ type: 'thinking_delta', thinking: block.note }, { type: 'signature_delta', signature: 'tanda-tangan' }]]
            : [{ type: 'tool_use', id: `toolu_${++made}`, name: block.tool, input: {} }, [{ type: 'input_json_delta', partial_json: JSON.stringify(block.input) }]];
      return [{ type: 'content_block_start', index, content_block: start }, ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })), { type: 'content_block_stop', index }];
    }),
    { type: 'message_delta', delta: { stop_reason: stop ?? (blocks.some((b) => 'tool' in b) ? 'tool_use' : 'end_turn'), stop_sequence: null }, usage: { output_tokens: 20 } },
    { type: 'message_stop' },
  ]);

const openaiAnswer = (blocks: Block[]): Reply => () => {
  const output = blocks.map((block) =>
    'tool' in block
      ? { type: 'function_call', id: `fc_${++made}`, call_id: `call_${made}`, name: block.tool, arguments: JSON.stringify(block.input), status: 'completed' }
      : 'note' in block
        ? { type: 'reasoning', id: `rs_${++made}`, summary: [], encrypted_content: 'sandi' }
        : { type: 'message', id: `m_${++made}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: block.text, annotations: [] }] },
  );
  const response = { id: 'resp_1', object: 'response', status: 'completed', output, usage: { input_tokens: 900, input_tokens_details: { cached_tokens: 100 }, output_tokens: 5, total_tokens: 905 } };
  return sse([
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    ...blocks.flatMap((block) => ('text' in block ? [{ type: 'response.output_text.delta', delta: block.text }, { type: 'response.output_text.done', text: block.text }] : [])),
    { type: 'response.completed', response },
  ]);
};

const chatAnswer = (deltas: object[], finish: string | null): Reply => () =>
  sse([...deltas.map((delta) => ({ id: 'c', choices: [{ index: 0, delta, finish_reason: null }] })), ...(finish ? [{ id: 'c', choices: [{ index: 0, delta: {}, finish_reason: finish }] }] : []), { id: 'c', choices: [], usage: { prompt_tokens: 800, completion_tokens: 4 } }], false);

// ---------- Helpers ----------

const say = (message: string, more: { model?: string; attachments?: { src: string }[] } = {}) =>
  asMain(async () => collectChat(await prepareChat({ message, agent: 'api', attachments: [], ...more }), new AbortController().signal, ORIGIN));
const conversation = async () => {
  const id = await asMain(async () => currentDesignId());
  return JSON.parse(readFileSync(path.join(dir, 'conversations', `${id}.json`), 'utf8'));
};
const RECT = { type: 'rect', x: 10, y: 10, width: 100, height: 100, fill: '#123456' };

// ---------- Claude ----------

test('Claude works on the canvas: tools run, pictures go back, the answer arrives', async () => {
  replies = [
    claude([{ note: 'Saya lihat dulu.' }, { tool: 'get_canvas', input: {} }]),
    claude([{ tool: 'add_element', input: RECT }, { tool: 'add_element', input: { ...RECT, x: 99_999 } }]),
    claude([{ tool: 'check_slide', input: {} }]),
    claude([{ text: 'Kotaknya sudah ada.' }]),
  ];
  const result = await say('Buat kotak');
  // The tool that was refused is told to the model and shown, but does not end the turn.
  assert.equal(result.errors.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.reply, /Saya lihat dulu\.\n\nKotaknya sudah ada\./);
  assert.deepEqual(result.steps, [{ tool: 'get_canvas', ok: true }, { tool: 'add_element', ok: true }, { tool: 'add_element', ok: false }, { tool: 'check_slide', ok: true }]);
  const canvas = await readDesignCanvas(result.design.id);
  assert.equal(canvas!.slides[0]!.elements.filter((el) => el.fill === '#123456').length, 1);

  const [first, second, third, last] = asked as [Asked, Asked, Asked, Asked];
  assert.match(first.url, /^https:\/\/api\.anthropic\.com\/v1\/messages/);
  assert.equal(first.headers.get('authorization'), 'Bearer sk-rahasia-1234');
  assert.equal(first.body.model, 'claude-opus-5-6');
  assert.match(first.body.system[0].text, /^# Instructions for the canvas agent/);
  assert.match(first.body.messages[0].content[0].text, /^Buat kotak/);
  const names = first.body.tools.map((tool: { name: string }) => tool.name);
  for (const name of ['get_canvas', 'check_slide', 'view_image', 'read_web_page', 'web_search']) assert.ok(names.includes(name), name);
  assert.equal(names.filter((name: string) => name === 'web_search').length, 1);
  // Only ever added to, with the thinking as it came: anything else is refused, and not cached.
  for (const [before, after] of [[first, second], [second, third], [third, last]] as const) {
    assert.deepEqual(after.body.messages.slice(0, before.body.messages.length), before.body.messages);
    assert.deepEqual([after.body.tools, after.body.system], [first.body.tools, first.body.system]);
  }
  assert.deepEqual(second.body.messages[1].content[0], { type: 'thinking', thinking: 'Saya lihat dulu.', signature: 'tanda-tangan' });
  const answers = third.body.messages.at(-1).content;
  assert.deepEqual(answers.map((block: any) => [block.type, block.is_error ?? false]), [['tool_result', false], ['tool_result', true]]);
  assert.equal(last.body.messages.at(-1).content[0].content.at(-1).source.media_type, 'image/png');
});

test('the next message goes on with the conversation; another model starts from what was said', async () => {
  replies = [claude([{ text: 'Judulnya saya buat biru.' }])];
  await say('Judul biru');
  const before = asked[0]!.body.messages;
  replies = [claude([{ text: 'Baik.' }])];
  await say('Sekarang merah');
  const { messages } = asked[1]!.body;
  assert.deepEqual(messages.slice(0, before.length), before);
  assert.equal(messages.at(-2).content[0].text, 'Judulnya saya buat biru.');
  assert.match(messages.at(-1).content[0].text, /^Sekarang merah/);

  replies = [claude([{ text: 'Ya.' }])];
  await say('Lanjut', { model: 'claude-sonnet-5-6' });
  assert.equal(asked[2]!.body.model, 'claude-sonnet-5-6');
  assert.equal(asked[2]!.body.messages.length, 1);
  assert.match(asked[2]!.body.messages[0].content[0].text, /User: Judul biru\nYou: Judulnya saya buat biru\.[\s\S]*User: Sekarang merah\nYou: Baik\.[\s\S]*now:\]\nLanjut/);
});

test('a conversation that gets too long is replaced, in the middle of a message and after it', async () => {
  replies = [claude([{ text: 'Mulai.' }, { tool: 'get_canvas', input: {} }], { input: 200_000 }), claude([{ text: 'Selesai.' }], { input: 70_000 })];
  const result = await say('Video panjang');
  assert.equal(result.ok, true);
  const { messages } = asked[1]!.body;
  assert.equal(messages.length, 1);
  assert.match(messages[0].content[0].text, /Video panjang[\s\S]*already working on this message[\s\S]*get_canvas x1\. What you told the user: Mulai\./);
  const stored = await conversation();
  assert.deepEqual(stored.messages, []);
  assert.deepEqual(stored.log.at(-1), { user: 'Video panjang', reply: 'Selesai.' });
});

test('a history the service refuses is replaced once', async () => {
  replies = [claude([{ text: 'Satu.' }])];
  await say('Pertama');
  replies = [refusal(400, 'Invalid signature in thinking block'), claude([{ text: 'Dua.' }])];
  assert.equal((await say('Kedua')).reply, 'Dua.');
  assert.equal(asked.at(-1)!.body.messages.length, 1);
  replies = [refusal(400, 'nope'), refusal(400, 'nope sk-rahasia-1234')];
  const failed = await say('Ketiga');
  assert.equal(failed.ok, false);
  assert.match(failed.errors[0]!, /refused the request/);
  assert.ok(!failed.errors[0]!.includes('rahasia'));
});

test('what goes wrong at the service is said in plain words', async () => {
  for (const [status, more, expected] of [
    [401, {}, /refused the API key/],
    [402, {}, /credit .* is used up/],
    [404, {}, /does not know the model "claude-sonnet-5-6"/],
    [429, {}, /rate limit/],
  ] as const) {
    replies = [refusal(status, 'x', more)];
    assert.match((await say('Halo')).errors.join(), expected);
  }
  replies = [claude([{ text: 'Maaf' }], { stop: 'refusal' })];
  assert.match((await say('Halo')).errors.join(), /declined/);
  // A call that was cut off is not run.
  replies = [claude([{ tool: 'clear_canvas', input: {} }], { stop: 'max_tokens' })];
  const cut = await say('Halo');
  assert.deepEqual([cut.steps.length, /cut off/.test(cut.errors.join())], [0, true]);
  assert.deepEqual((await conversation()).messages, []);
});

test('a lost connection is tried again', async () => {
  replies = [() => new Response('event: message_start\ndata: {"type":"message_start","message":{"id":"m","type":"message","role":"assistant","model":"x","content":[],"usage":{"input_tokens":1,"output_tokens":1}}}\n\n', { headers: { 'content-type': 'text/event-stream' } }), claude([{ text: 'Sampai.' }])];
  const result = await say('Halo');
  assert.deepEqual([result.reply, result.errors], ['Sampai.', []]);
});

test('Stop ends the work, and the conversation can go on afterwards', async () => {
  const abort = new AbortController();
  replies = [
    claude([{ tool: 'get_canvas', input: {} }]),
    claude([{ tool: 'add_element', input: RECT }, { tool: 'get_canvas', input: {} }]),
  ];
  const events: AgentEvent[] = [];
  let code: unknown;
  await asMain(async () =>
    runChat(await prepareChat({ message: 'Kerja', agent: 'api', attachments: [] }), abort.signal, (event, data) => {
      if (event === 'agent') events.push(data as AgentEvent);
      if (event === 'done') code = (data as { code: unknown }).code;
      if (event === 'agent' && (data as { name?: string }).name === 'add_element') abort.abort();
    }),
  );
  assert.equal(code, null);
  assert.ok(!events.some((event) => event.kind === 'error'));
  const { messages } = await conversation();
  assert.equal(messages.at(-1).role, 'user', 'no call without an answer is left');
  replies = [claude([{ text: 'Lanjut.' }])];
  assert.equal((await say('Teruskan')).reply, 'Lanjut.');
});

test('attached images are sent along, large ones smaller; others are looked at with a tool', async () => {
  const big = await rasterizeSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" fill="red"/></svg>', 2400);
  const src = uploadSrc((await saveUpload(big))!);
  replies = [claude([{ tool: 'view_image', input: { src } }, { tool: 'view_image', input: { src: '/api/uploads/../llm.json' } }]), claude([{ text: 'Merah.' }])];
  const result = await say('Warna apa?', { attachments: [{ src }] });
  assert.deepEqual(result.steps.map((step) => step.ok), [true, false]);
  const sizeOf = (block: any) => Buffer.from(block.source.data, 'base64').readUInt32BE(16);
  assert.equal(sizeOf(asked[0]!.body.messages.at(-1).content[0]), 1280);
  assert.equal(sizeOf(asked[1]!.body.messages.at(-1).content[0].content[1]), 1280);
  assert.ok(!JSON.stringify(asked[1]!.body).includes('rahasia'));
});

// ---------- OpenAI ----------

test('OpenAI: the Responses format, with reasoning handed back and pictures in the answer of a tool', async () => {
  await saveLlm({ service: 'openai', apiKey: 'sk-openai-5678' });
  replies = [openaiAnswer([{ note: '' }, { tool: 'check_slide', input: {} }]), openaiAnswer([{ text: 'Rapi.' }])];
  const result = await say('Periksa');
  assert.deepEqual([result.ok, result.reply, result.steps], [true, 'Rapi.', [{ tool: 'check_slide', ok: true }]]);
  const [first, second] = asked as [Asked, Asked];
  assert.equal(first.url, 'https://api.openai.com/v1/responses');
  assert.equal(first.headers.get('authorization'), 'Bearer sk-openai-5678');
  assert.deepEqual([first.body.store, first.body.tools.at(-1)], [false, { type: 'web_search' }]);
  const [, reasoning, asks, answer] = second.body.input;
  assert.equal(reasoning.encrypted_content, 'sandi');
  assert.equal(answer.call_id, asks.call_id);
  assert.match(answer.output.at(-1).image_url, /^data:image\/png;base64,/);

  replies = [refusal(429, 'You exceeded your quota', { code: 'insufficient_quota' })];
  assert.match((await say('Lagi')).errors.join(), /credit at OpenAI is used up/);
});

// ---------- Another service ----------

test('another service: Chat Completions, its own extras handed back, web search with Tavily', async () => {
  await saveLlm({ service: 'compatible', apiUrl: 'https://llm.example/v1/', model: 'acme/vision', apiKey: '', searchKey: 'tvly-kunci' });
  replies = [
    chatAnswer(
      [
        { content: 'Sebentar.' },
        { reasoning_details: [{ type: 'reasoning.encrypted', data: 'x' }] },
        { tool_calls: [{ index: 0, id: 'a', type: 'function', function: { name: 'web_search', arguments: '{"que' }, extra_content: { google: { thought_signature: 's' } } }] },
        { tool_calls: [{ index: 0, function: { arguments: 'ry":"kopi"}' } }] },
        { tool_calls: [{ index: 1, id: 'b', type: 'function', function: { name: 'check_slide', arguments: '{}' } }] },
        { tool_calls: [{ index: 2, id: 'c', type: 'function', function: { name: 'get_canvas', arguments: '{rusak' } }] },
      ],
      'tool_calls',
    ),
    (one) => {
      assert.deepEqual([one.url, one.headers.get('authorization'), one.body.query], ['https://api.tavily.com/search', 'Bearer tvly-kunci', 'kopi']);
      return Response.json({ results: [{ title: 'Kopi', url: 'https://kopi.example', content: 'Arabika' }] });
    },
    chatAnswer([{ content: 'Selesai.' }], 'stop'),
  ];
  const result = await say('Cari kopi');
  assert.deepEqual([result.ok, result.reply], [true, 'Sebentar.\n\nSelesai.']);
  assert.deepEqual(result.steps.map(({ tool, ok }) => [tool, ok]), [['web_search', true], ['check_slide', true], ['get_canvas', false]]);
  assert.equal(asked[0]!.url, 'https://llm.example/v1/chat/completions');
  assert.equal(asked[0]!.body.messages[0].role, 'system');
  const sent = asked[2]!.body.messages;
  const assistant = sent[2];
  assert.deepEqual(assistant.tool_calls[0].extra_content, { google: { thought_signature: 's' } });
  assert.deepEqual(assistant.reasoning_details, [{ type: 'reasoning.encrypted', data: 'x' }]);
  assert.equal(assistant.tool_calls[2].function.arguments, '{}', 'broken arguments are not sent back');
  assert.deepEqual(sent.slice(3).map((message: any) => message.role), ['tool', 'tool', 'tool', 'user']);
  assert.match(sent[3].content, /Arabika/);
  assert.equal(sent.at(-1).content[1].type, 'image_url');
});

test('without a search key, another service has no web search and the agent is told', async () => {
  await saveLlm({ service: 'compatible', apiUrl: 'https://llm.example/v1', model: 'acme' });
  replies = [chatAnswer([{ content: 'Halo.' }], 'stop')];
  await say('Halo');
  assert.ok(!asked[0]!.body.tools.some((tool: any) => tool.function.name === 'web_search'));
  assert.match(asked[0]!.body.messages[0].content, /Searching the web is not set up/);
});

// ---------- Settings, and who may use it ----------

test('the key stays on the server and with its service', async () => {
  const { body } = await call(POST, { body: { apiKey: 'sk-rahasia-9999', searchKey: 'tvly-rahasia' } });
  assert.deepEqual([body.ready, body.keyHint], [true, '…9999']);
  assert.ok(!JSON.stringify([body, (await call(GET)).body]).includes('rahasia'));
  if (process.platform !== 'win32') assert.equal(statSync(path.join(dir, 'llm.json')).mode & 0o777, 0o600);
  assert.equal((await call(POST, { body: { guests: true } })).body.keyHint, '…9999');
  assert.equal((await call(POST, { body: { apiUrl: 'https://lain.example' } })).body.keyHint, '', 'another address forgets the key');
  await saveLlm({ apiKey: 'a' });
  const design = async () => (await asMain(getDesigns)).designs.find((one) => one.agent === 'api')!;
  await asMain(async () => setDesignAgent((await asMain(getDesigns)).activeId, 'api', 'claude-sonnet-5-6'));
  await saveAgentDefault({ agent: 'api', model: 'claude-sonnet-5-6' });
  await call(POST, { body: { guests: false } });
  assert.equal((await design()).model, 'claude-sonnet-5-6');
  assert.equal((await call(POST, { body: { service: 'openai' } })).body.ready, false, 'another service forgets it too');
  assert.deepEqual([(await design()).model, readAgentDefault()], [null, { agent: 'api', model: null }], 'and the models chosen from it');
  for (const bad of [{ service: 'x' }, { apiKey: 'ada spasi' }, { apiUrl: 'ftp://x' }, { model: '--help' }]) assert.equal((await call(POST, { body: bad })).status, 400, JSON.stringify(bad));
  for (const route of [GET, POST]) {
    await assert.rejects(async () => runAs('u123', undefined, () => route({ request: new Request(ORIGIN, { method: 'POST', body: '{}' }), url: new URL(ORIGIN) } as never)), /Only the owner/);
  }
});

test('the connection can be tested, and the models listed', async () => {
  replies = [claude([{ text: 'ready' }])];
  assert.deepEqual((await call(POST, { body: { action: 'test' } })).body, { ok: true, answer: 'ready' });
  replies = [refusal(401, 'x')];
  const failed = await call(POST, { body: { action: 'test' } });
  assert.deepEqual([failed.status, /refused the API key/.test(failed.body.error)], [502, true]);

  await saveLlm({ service: 'openai', apiKey: 'sk-o' });
  const models = ['gpt-6.3-astra', 'text-embedding-4', 'gpt-5.6-terra', 'gpt-5-image', 'o4-mini'].map((id, created) => ({ id, created, object: 'model' }));
  replies = [() => Response.json({ object: 'list', data: models })];
  assert.deepEqual((await call(GET, { query: '?models' })).body.models.map((m: { id: string }) => m.id), ['o4-mini', 'gpt-5.6-terra', 'gpt-6.3-astra']);

  // Another service has no model of its own to start with: its list is there to choose from.
  await saveLlm({ service: 'compatible', apiUrl: 'https://llm.example/v1', apiKey: 'k' });
  const { body } = await call(GET);
  assert.deepEqual([body.ready, body.reachable], [false, true]);
  replies = [() => Response.json({ object: 'list', data: [{ id: 'acme', created: 1 }] })];
  assert.deepEqual((await call(GET, { query: '?models' })).body.models, [{ id: 'acme', label: 'acme' }]);
});

test('the agent is there once it is set up, for invited users only if the owner allows it', async () => {
  const api = async () => (await asMain(listAgents)).find((agent) => agent.id === 'api')!;
  replies = [() => Response.json({ data: [{ id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6', type: 'model' }], has_more: false })];
  await call(POST, { body: { guests: false } }); // forgets the models of before
  assert.deepEqual(await api(), { id: 'api', label: 'API', command: '', available: true, models: [{ id: 'claude-opus-5-6', label: 'Claude Opus 5.6' }] });

  const asGuest = <T>(task: () => T) => runAs('u123', undefined, task);
  assert.deepEqual([asGuest(() => mayUseAgent('api')), asGuest(() => mayUseAgent('antigravity')), asGuest(() => mayUseAgent('codex'))], [false, false, true]);
  await saveLlm({ guests: true });
  assert.equal(asGuest(() => mayUseAgent('api')), true);

  await saveLlm({ apiKey: '' });
  assert.equal((await api()).available, false);
  await assert.rejects(say('Halo'), (error: unknown) => error instanceof ChatRejected && error.status === 400 && /not set up/.test(error.message));
  assert.ok(AGENTS.api);
});

test('the voice-over script is written by the API when there is no CLI', async () => {
  replies = [claude([{ text: '1. Halo semua.\n2. Sampai jumpa.' }])];
  const { script, agent } = await asMain(() => writeVoiceScript(canvasOf({ elements: [text('Halo')] }), { agent: 'claude', model: null }));
  assert.deepEqual([script, agent], ['Halo semua.\nSampai jumpa.', 'API']);
  assert.deepEqual(asked[0]!.body.tools, []);
});

test('deleting a design deletes its conversation', async () => {
  replies = [claude([{ text: 'Ya.' }])];
  const { design } = await say('Halo');
  const file = path.join(dir, 'conversations', `${design.id}.json`);
  assert.ok(existsSync(file));
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  await asMain(() => deleteDesign(design.id));
  assert.ok(!existsSync(file));
  assert.ok((await asMain(getDesigns)).designs.every((one) => one.id !== design.id));
});

// ---------- Web pages ----------

test('a web page is read as text with full addresses', () => {
  const page = pageText(
    `<html><head><title>Toko</title><meta property="og:image" content="/a.jpg"><style>x{}</style></head><body><h1>Kopi  Enak</h1><script>jahat()</script>
     <p>Dari <a href="/gayo">Gayo</a> <a href="javascript:x()">klik</a></p><ul><li>Satu</li><li>Dua</li></ul><img src="b.png" alt="Biji"></body></html>`,
    'https://kopi.example/toko/',
  );
  assert.equal(page, 'Title: Toko\n\nMain picture: https://kopi.example/a.jpg\n\n# Kopi Enak\n\nDari [Gayo](https://kopi.example/gayo) klik\n\n- Satu\n- Dua\n![Biji](https://kopi.example/toko/b.png)');
});
