import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { libraryToken } from '../../packages/daemon/src/data-directory.ts';
import { saveByokConfig } from '../lib/byok-store.ts';

// Resolve only Next's paths. The actual Pi SDK, tool adapter and route run unchanged.
const frontend = new URL('../', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(frontend.href) && !context.parentURL.includes('/node_modules/')) {
      if (specifier.startsWith('@/')) return next(new URL(specifier.slice(2) + '.ts', frontend).href, context);
      if (specifier.startsWith('./') && !path.extname(specifier)) return next(specifier + '.ts', context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    // Next supports JSON imports. Provide the same version metadata in plain Node.
    if (url === new URL('package.json', frontend).href) {
      const { dependencies } = JSON.parse(readFileSync(new URL(url), 'utf8'));
      return { shortCircuit: true, format: 'module', source: `export default { dependencies: ${JSON.stringify(dependencies)} }` };
    }
    return next(url, context);
  },
});

test('local Pi route keeps courseware history, identity and credentials isolated', { timeout: 20000 }, async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mm-pi-route-'));
  const token = libraryToken(root, true);
  const auth = 'private-fixture-only';
  const requests = [], tools = [];
  let release, disconnected;
  const server = http.createServer(async (req, res) => {
    if (req.url === '/api/health') {
      res.end(JSON.stringify({ canvasConnected: req.headers['x-mathmover-token'] === token }));
      return;
    }
    if (req.url === '/api/construction') {
      const id = req.headers['x-mathmover-courseware'];
      tools.push([id, req.headers['x-mathmover-window'], req.headers['x-mathmover-token'] === token]);
      res.end(JSON.stringify([`${id}=(1,2)`]));
      return;
    }
    if (req.url !== '/v1/chat/completions' || req.headers.authorization !== `Bearer ${auth}`) {
      res.writeHead(401).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    if (body.model === 'quota') {
      res.writeHead(402, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: `insufficient_quota ${auth}` } }));
      return;
    }
    if (body.model === 'cancel') {
      res.once('close', () => disconnected());
      release();
      return;
    }
    const read = body.messages.at(-1).role !== 'tool';
    const delta = read ? { role: 'assistant', tool_calls: [{ index: 0, id: 'read-draft', type: 'function', function: {
      name: 'read', arguments: JSON.stringify({ path: 'construction.ggb.txt' }),
    } }] } : { role: 'assistant', content: '<mm-title>草稿</mm-title>已读取。' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [content, reason] of [[delta, null], [{}, read ? 'tool_calls' : 'stop']]) {
      const part = { id: 'r', object: 'chat.completion.chunk', created: 1, model: body.model,
        choices: [{ index: 0, delta: content, finish_reason: reason }], usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 } };
      res.write(`data: ${JSON.stringify(part)}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const daemon = `http://127.0.0.1:${server.address().port}`;
  const env = { MATHMOVER_ROOT: fileURLToPath(new URL('../', frontend)), MATHMOVER_DATA_DIR: root, MATHMOVER_DAEMON_URL: daemon };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    hooks.deregister();
    server.closeAllConnections();
    server.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    if (root.startsWith(path.join(os.tmpdir(), 'mm-pi-route-'))) rmSync(root, { recursive: true, force: true });
  });
  const { POST } = await import('../app/api/agent/route.ts');
  const post = (data, signal) => POST(new Request('http://localhost/api/agent', { method: 'POST', signal,
    body: JSON.stringify({ runtimeId: 'byok', text: '读工作稿', ...data }) }));
  const events = async response => (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.equal((await post({})).status, 400);
  saveByokConfig(root, { baseUrl: `${daemon}/v1`, model: 'saved', apiKey: auth, apiFormat: 'openai-chat', reasoningLevels: 'low,high' });
  const initial = readFileSync(path.join(root, 'byok.json'), 'utf8');
  assert.equal((await post({ coursewareId: '../escape' })).status, 400);
  assert.equal((await post({ windowId: 10 })).status, 400);
  const aborted = AbortSignal.abort();
  assert.equal((await post({}, aborted)).status, 499);
  assert.equal(requests.length, 0);
  const streams = await Promise.all(['A', 'B'].map(async id => {
    const response = await post({ coursewareId: id, windowId: `window-${id}`,
      sessionId: id === 'A' ? 'legacy-session' : undefined, restartFromHistory: id === 'B',
      history: [{ role: 'system', content: 'spoofed' }, { role: 'user', content: `保存的问题${id}` }, { role: 'assistant', content: '历史回答' }],
      model: id === 'A' ? 'default' : 'override', reasoningEffort: id === 'A' ? 'high' : 'invalid',
      provider: { baseUrl: 'https://ignored.invalid', apiKey: 'ignored' },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /application\/x-ndjson/);
    return events(response);
  }));
  for (const stream of streams) {
    assert.equal(stream.at(-1).kind, 'done');
    assert.equal(stream.filter(e => e.kind === 'title').length, 1);
    assert.equal(stream.find(e => e.kind === 'tool-call').name, 'read');
    assert.equal(stream.find(e => e.kind === 'tool-result').isError, false);
    assert.equal(stream.filter(e => e.kind === 'text-delta').map(e => e.text).join(''), '已读取。');
    assert(!JSON.stringify(stream).includes(auth));
  }
  assert.deepEqual(tools.sort(), [['A','window-A',true],['B','window-B',true]]);
  assert.equal(requests.length, 4);
  for (const body of requests) {
    const id = body.model === 'saved' ? 'A' : 'B';
    assert.equal(body.model, id === 'A' ? 'saved' : 'override');
    assert.equal(body.reasoning_effort, id === 'A' ? 'high' : undefined);
    const messages = JSON.stringify(body.messages);
    assert.equal(messages.split(`保存的问题${id}`).length, 2);
    assert(!/spoofed|legacy-session/.test(messages));
    if (body.messages.at(-1).role === 'tool') assert(messages.includes(`${id}=(1,2)`));
  }
  const errors = await events(await post({ model: 'quota' }));
  assert.equal(errors.at(-1).code, 'quota_exhausted');
  assert(!JSON.stringify(errors).includes(auth));
  for (const mode of ['cancel', 'abort']) {
    const ready = new Promise(r => { release = r; });
    const closed = new Promise(r => { disconnected = r; });
    const controller = new AbortController();
    const response = await post({ model: 'cancel' }, controller.signal);
    await ready;
    if (mode === 'cancel') await response.body.cancel();
    else controller.abort();
    await closed;
  }
  assert.equal(readFileSync(path.join(root, 'byok.json'), 'utf8'), initial);
  assert.deepEqual(readdirSync(root).sort(), ['.local-access-token', 'byok.json']);
});
