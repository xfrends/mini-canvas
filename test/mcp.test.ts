/** The tools the agent has, called the way it calls them: over the MCP server's standard input and output. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { useTempData } from './helpers.ts';

const dir = useTempData();
const client = new Client({ name: 'test', version: '1' });
before(() => client.connect(new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', 'mcp-server/index.ts', '--data-dir', dir], stderr: 'ignore' })));
after(() => client.close());

interface Answer {
  isError?: boolean;
  content: { type: string; text?: string; data?: string }[];
}
const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as unknown as Answer;

test('the tools CLAUDE.md names are there', async () => {
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  for (const name of ['get_canvas', 'add_element', 'set_scene', 'check_slide', 'add_effect', 'add_cursor', 'make_music', 'list_templates', 'use_template']) assert.ok(names.includes(name), name);
});

test('the agent builds a slide and looks at it', async () => {
  await call('set_canvas_size', { preset: 'youtube' });
  const added = await call('add_element', { type: 'text', text: 'Halo dunia', x: 200, y: 400, width: 1200, height: 160, fill: '#111111', animIn: 'letters' });
  assert.ok(!added.isError, added.content[0]!.text);
  const checked = await call('check_slide', { at: [0.2, 2] });
  assert.ok(!checked.isError);
  assert.equal(checked.content.filter((part) => part.type === 'image').length, 2);
});

test('the agent fills in a template', async () => {
  const read = (answer: Answer) => JSON.parse(answer.content[0]!.text!);
  const { templates } = read(await call('list_templates'));
  assert.ok(templates.some((t: { template: string; own: boolean }) => t.template === 'report' && !t.own));
  const { added, slideCount } = read(await call('use_template', { template: 'report', slide: 2 }));
  assert.equal(slideCount, 2, 'after the slide that is in use');
  const chart = added[0].elements.find((el: { type: string }) => el.type === 'chart');
  assert.equal(chart.data.length, 4);
  assert.ok(!(await call('update_element', { id: chart.id, data: [{ label: 'Q1', value: 5 }] })).isError);
  assert.ok((await call('use_template', { template: 'nope' })).isError);
});

test('a mistake comes back as an error the agent can read', async () => {
  const outside = await call('add_element', { type: 'rect', x: 1900, y: 0, width: 400, height: 100, fill: '#000000' });
  assert.ok(outside.isError);
  assert.ok((await call('add_effect', { effect: 'corners', target: 'nope' })).isError);
});
