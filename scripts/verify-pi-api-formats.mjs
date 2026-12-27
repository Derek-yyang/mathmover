import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { API_FORMATS } from '../packages/agent-runtime/src/api-format.ts';

// Load the same server entry as both workbenches, with a loopback-only provider.
const root = path.resolve(import.meta.dirname, '..');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-pi-formats-'));
const tools = { readConstruction: async () => [] };
const key = 'fixture-protocol-key', model = 'fixture-model', reply = 'PROTOCOL-OK';
const seen = [];
const response = { id: 'resp_fixture', object: 'response', created_at: 1, model, status: 'in_progress', output: [] };
const item = { id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: reply, annotations: [] }] };
const stream = (data, event) => `${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`;
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', part => { raw += part; });
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {};
    seen.push({ url: req.url, method: req.method, headers: req.headers, body });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (req.url.includes('/chat/completions')) {
      res.end(stream({ id: 'c1', object: 'chat.completion.chunk', created: 0, model, choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }] }) +
        stream({ id: 'c1', object: 'chat.completion.chunk', created: 0, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n');
    } else if (req.url.includes('/responses')) {
      const events = [
        { type: 'response.created', response },
        { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
        { type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
        { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: reply },
        { type: 'response.output_text.done', item_id: item.id, output_index: 0, content_index: 0, text: reply },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { ...response, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } } },
      ];
      res.end(events.map((event, sequence_number) => stream({ ...event, sequence_number }, event.type)).join(''));
    } else if (req.url.includes('/messages')) {
      const events = [
        { type: 'message_start', message: { id: 'msg_fixture', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } },
        { type: 'message_stop' },
      ];
      res.end(events.map(event => stream(event, event.type)).join(''));
    } else if (req.url.includes(':streamGenerateContent')) {
      res.end(stream({ candidates: [{ content: { role: 'model', parts: [{ text: reply }] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 } }));
    } else res.end('');
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  await build({ entryPoints: [path.join(root, 'math-mover-next/lib/server/pi-agent.ts')],
    platform: 'node', target: 'node24', format: 'esm', bundle: true, splitting: true,
    outdir: sandbox, outExtension: { '.js': '.mjs' },
    banner: { js: `import {createRequire as _cr} from 'node:module'; const require=_cr(import.meta.url);` } });
  const { runPiAgent } = await import(pathToFileURL(path.join(sandbox, 'pi-agent.mjs')));
  for (const format of API_FORMATS) {
      const baseUrl = `http://127.0.0.1:${server.address().port}/${format.id === 'gemini' ? 'v1beta' : 'v1'}`;
      const start = seen.length;
      let text = '';
      const events = [];
      await runPiAgent({ root, tools, text: 'Reply with PROTOCOL-OK.',
        history: [{role:'user',content:'retained context'}], images: [], signal: AbortSignal.timeout(30000),
        provider: { baseUrl, apiKey: key, model, apiFormat: format.id }, reasoningEffort: 'low',
        onEvent(event) {
          if (event.kind === 'text' || event.kind === 'text-delta') text += event.text;
          events.push(event);
        },
      });
      const hits = seen.slice(start);
      assert.equal(hits.length, 1);
      const expectedPath = { 'openai-chat': '/v1/chat/completions', 'openai-responses': '/v1/responses', anthropic: '/v1/messages', gemini: `/v1beta/models/${model}:streamGenerateContent` }[format.id];
      const hit = hits.find(hit => hit.url.split('?')[0] === expectedPath && hit.body.tools?.length);
      assert(hit, `${format.id}: expected ${expectedPath} with tools, got ${JSON.stringify(hits.map(hit => ({ url: hit.url, keys: Object.keys(hit.body) })))}`);
      assert(JSON.stringify(hit.body).includes('retained context'));
      assert.equal(hit.method, 'POST');
      if (format.id === 'anthropic') {
        assert.equal(hit.headers['x-api-key'], key);
        assert(hit.headers['anthropic-version']);
        assert(Array.isArray(hit.body.messages));
        assert(hit.body.tools.some(tool => tool.input_schema));
      } else if (format.id === 'gemini') {
        assert.equal(hit.headers['x-goog-api-key'], key);
        assert(Array.isArray(hit.body.contents));
        assert(hit.body.tools.some(tool => tool.functionDeclarations));
      } else {
        assert.equal(hit.headers.authorization, `Bearer ${key}`);
        assert.equal(hit.body.model, model);
        assert.equal(format.id === 'openai-chat' ? hit.body.reasoning_effort : hit.body.reasoning.effort, 'low');
        assert(Array.isArray(format.id === 'openai-responses' ? hit.body.input : hit.body.messages));
        assert(hit.body.tools.some(tool => tool.type === 'function'));
      }
      assert.equal(events.at(-1).kind, 'done');
      assert(text.includes(reply), `${format.id}: streamed text parsed, got ${text}`);
      assert(!JSON.stringify(events).includes(key));
      await runPiAgent({ root, tools, text: 'Reply with PROTOCOL-OK.', history: [], images: [],
        signal: AbortSignal.timeout(30000), onEvent() {},
        provider: { baseUrl, apiKey: '', model, apiFormat: format.id } });
      const local = seen.at(-1);
      for (const header of ['authorization', 'x-api-key', 'x-goog-api-key']) assert.equal(local.headers[header], undefined);
      assert(!JSON.stringify(local).includes('local-no-auth'));
      console.log(`PASS ${format.id}: Pi request path, auth, keyless mode, history, tools and streamed reply.`);
  }
  for (const effort of [undefined, 'low', 'none', 'custom-level']) {
    await runPiAgent({ root, tools, text: 'Reply with PROTOCOL-OK.', history: [], images: [],
      signal: AbortSignal.timeout(30000), onEvent() {}, reasoningEffort: effort,
      provider: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: key, model: 'deepseek-v4.1-flash-1214', apiFormat: 'openai-chat' } });
    const { body } = seen.at(-1);
    assert.equal(body.reasoning_effort, effort);
    assert.equal(body.thinking?.type, !effort ? undefined : effort === 'none' ? 'disabled' : 'enabled');
    assert.equal(body.max_tokens, 8192);
    assert.equal(body.tools.length, 8);
    assert(!JSON.stringify(body.messages).includes('绝对路径'));
  }
  console.log('PASS DeepSeek: provider default, low, none and a custom gateway effort.');
} finally {
  fs.rmSync(sandbox, { recursive: true, force: true });
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
