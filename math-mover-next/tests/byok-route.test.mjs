import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { loadByokConfig, saveByokConfig } from '../lib/byok-store.ts';
import { readCachedRuntime, readFreshDetectionCache, writeDetectionCache, invalidateDetectionCache } from '../lib/server/detection-cache.ts';

// Run the actual route handlers with only import resolution adapted for Node.
let source = readFileSync(new URL('../app/api/byok/route.ts', import.meta.url), 'utf8');
for (const [specifier, target] of [
  ['../../../../packages/daemon/src/data-directory.ts', '../../packages/daemon/src/data-directory.ts'],
  ['@/lib/byok-store', '../lib/byok-store.ts'],
  ['@/lib/byok-probe', '../lib/byok-probe.ts'],
  ['@/lib/byok-key-scope', '../lib/byok-key-scope.ts'],
  ['@/lib/server/detection-cache', '../lib/server/detection-cache.ts'],
  ['@/lib/server/byok-runtime', '../lib/server/byok-runtime.ts'],
  ['@/lib/server/same-origin', '../lib/server/same-origin.ts'],
  ['../../../../packages/agent-runtime/src/api-format.ts', '../../packages/agent-runtime/src/api-format.ts'],
]) source = source.replaceAll(`'${specifier}'`, JSON.stringify(new URL(target, import.meta.url).href));
// Availability is a local executable lookup, not a CLI/authentication probe.
source = source.replace("import { opencode, resolveRuntimeTarget } from '@mathmover/agent-runtime';", "const opencode = {}; const resolveRuntimeTarget = () => 'fixture-binary';");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022 } }).outputText;
const { GET, POST } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
const request = body => new Request('http://localhost/api/byok', { method: 'POST', body: JSON.stringify(body) });

test('API persists each format, masks credentials and rejects invalid requests without changing saved data', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mm-byok-route-'));
  const previous = process.env.MATHMOVER_DATA_DIR;
  process.env.MATHMOVER_DATA_DIR = root;
  try {
    const initial = await GET(new Request('http://localhost/api/byok'));
    assert.equal((await initial.json()).apiFormat, 'openai-chat');
    for (const apiFormat of ['openai-chat', 'openai-responses', 'anthropic', 'gemini']) {
      const saved = await POST(request({ apiFormat, baseUrl: ' https://fixture.invalid/v1 ', model: 'fixture', apiKey: 'fixture-secret-1234' }));
      assert.equal(saved.status, 200);
      const { runtime, ...view } = await saved.json();
      assert.equal(runtime.authStatus, 'ok', 'first save immediately marks the configured built-in Agent ready');
      assert(runtime.models.list.some(item => item.id === 'fixture'));
      assert(!JSON.stringify(runtime).includes('fixture-secret'));
      assert.equal(view.apiFormat, apiFormat);
      assert.equal(view.baseUrl, 'https://fixture.invalid/v1');
      assert.equal(view.apiKeyTail, '1234');
      assert(!JSON.stringify(view).includes('fixture-secret'));
      const read = await GET(new Request('http://localhost/api/byok'));
      assert.deepEqual(await read.json(), view);
    }
    const file = path.join(root, 'byok.json');
    const before = readFileSync(file, 'utf8');
    for (const body of [null, [], 'invalid', { apiFormat: 'unsupported' }, { apiFormat: null }, { apiFormat: '' }, { apiKey: 123 }]) {
      assert.equal((await POST(request(body))).status, 400);
      assert.equal(readFileSync(file, 'utf8'), before);
    }
    const foreign = new Request('http://localhost/api/byok', { method: 'POST', headers: { origin: 'https://other.invalid' }, body: '{}' });
    assert.equal((await POST(foreign)).status, 403);
    const partial = await POST(request({ model: 'updated' }));
    assert.equal((await partial.json()).apiFormat, 'gemini', 'old clients preserve the stored format');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).apiKey, 'fixture-secret-1234');
  } finally {
    if (previous === undefined) delete process.env.MATHMOVER_DATA_DIR;
    else process.env.MATHMOVER_DATA_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('save updates only built-in metadata and reuses models only for the same connection', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mm-byok-save-sync-'));
  const previous = process.env.MATHMOVER_DATA_DIR;
  process.env.MATHMOVER_DATA_DIR = root;
  try {
    const input = { apiFormat: 'openai-chat', baseUrl: 'https://fixture.invalid/v1', model: 'a', apiKey: 'fixture-secret', reasoningLevels: 'low,high' };
    await POST(request(input));
    const thirdParty = { id: 'codex', name: 'Codex', version: null, usable: true };
    writeDetectionCache([thirdParty, {
      id: 'byok', name: '内置Agent', version: null, usable: true,
      models: { source: 'live', list: [{ id: 'a', label: 'a' }, { id: 'b', label: 'b' }] },
    }]);
    const saved = await (await POST(request({ reasoningLevels: 'medium,high' }))).json();
    assert.equal(saved.runtime.models.source, 'live');
    assert.deepEqual(saved.runtime.models.list.map(item => item.id), ['a', 'b']);
    assert.deepEqual(saved.runtime.models.list[0].reasoningOptions.map(item => item.id), ['medium', 'high']);
    assert.deepEqual(readCachedRuntime('byok'), saved.runtime);
    assert.deepEqual(readCachedRuntime('codex'), thirdParty);
    const newDefault = await (await POST(request({ model: 'b' }))).json();
    assert.deepEqual(newDefault.runtime.models.list.map(item => item.id), ['b', 'a'], 'configured model is the fallback even when discovery puts it later');
    // Repeated saves retain the discovered catalog, and do not extend its TTL.
    const changed = await (await POST(request({ model: 'private-model' }))).json();
    assert(changed.runtime.models.list.some(item => item.id === 'b'));
    assert(changed.runtime.models.list.some(item => item.id === 'private-model'));
    assert.equal(readFreshDetectionCache(Date.now() + 61_000), null);
    const before = readFileSync(path.join(root, 'byok.json'), 'utf8');
    const cached = readCachedRuntime('byok');
    const blocked = await POST(request({ baseUrl: 'https://new.fixture.invalid/v1' }));
    assert.equal(blocked.status, 400);
    assert.match((await blocked.json()).error, /端点已更换/);
    assert.equal(readFileSync(path.join(root, 'byok.json'), 'utf8'), before);
    assert.deepEqual(readCachedRuntime('byok'), cached, '被拒绝的保存不修改运行时缓存');
    const newConnection = await (await POST(request({ baseUrl: 'https://new.fixture.invalid/v1', apiKey: 'fixture-new-key' }))).json();
    assert.equal(newConnection.runtime.models.source, 'fallback');
    assert(!newConnection.runtime.models.list.some(item => item.id === 'b'), 'do not reuse another endpoint catalog');
    assert(!JSON.stringify(newConnection).includes(input.apiKey));
    const withoutKey = await (await POST(request({ baseUrl: 'http://127.0.0.1:11434/v1', apiKey: null }))).json();
    assert.equal(withoutKey.apiKeyConfigured, false);
    assert.equal(JSON.parse(readFileSync(path.join(root, 'byok.json'), 'utf8')).apiKey, '');
  } finally {
    invalidateDetectionCache();
    if (previous === undefined) delete process.env.MATHMOVER_DATA_DIR;
    else process.env.MATHMOVER_DATA_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('onboarding saves only a verified draft and preserves settings changed during the probe', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mm-byok-verify-'));
  const oldRoot = process.env.MATHMOVER_DATA_DIR;
  process.env.MATHMOVER_DATA_DIR = root;
  const calls = [];
  let waitForResponse;
  let onRequest;
  const modelServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) });
    onRequest?.();
    await waitForResponse;
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer fixture-valid-key') {
      res.writeHead(401).end(JSON.stringify({ error: { message: req.headers.authorization } }));
      return;
    }
    res.end(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }));
  });
  await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve));

  try {
    const baseUrl = `http://127.0.0.1:${modelServer.address().port}/v1`;
    const previous = { baseUrl: 'https://previous.invalid/v1', model: 'previous-model', apiKey: 'previous-key' };
    saveByokConfig(root, previous);
    const draft = { verify: true, baseUrl, model: 'draft-model', apiFormat: 'openai-chat' };
    const request = (apiKey, signal) => new Request('http://localhost/api/byok', {
      method: 'POST', headers: { origin: 'http://localhost' },
      body: JSON.stringify({ ...draft, apiKey }), signal,
    });

    const rejected = await POST(request('fixture-invalid-key'));
    assert.equal(rejected.status, 422);
    const error = await rejected.json();
    assert.equal(error.field, 'key');
    assert(!error.error.includes('fixture-invalid-key'));
    assert.equal(loadByokConfig(root).model, previous.model);
    assert.equal(loadByokConfig(root).apiKey, previous.apiKey);
    assert.deepEqual(calls.map(call => call.body.model), ['draft-model']);

    const success = await POST(request('fixture-valid-key'));
    assert.equal(success.status, 200);
    const result = await success.json();
    assert.equal(result.runtime.authStatus, 'ok');
    assert.equal(result.model, draft.model);
    assert(!JSON.stringify(result).includes('fixture-valid-key'));
    assert.equal(loadByokConfig(root).apiKey, 'fixture-valid-key');

    let release;
    waitForResponse = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { onRequest = resolve; });
    const pending = POST(request('fixture-valid-key'));
    await started;
    saveByokConfig(root, { model: 'saved-from-settings' });
    release();
    assert.equal((await pending).status, 409);
    assert.equal(loadByokConfig(root).model, 'saved-from-settings');

    waitForResponse = new Promise(resolve => { release = resolve; });
    const abortStarted = new Promise(resolve => { onRequest = resolve; });
    const controller = new AbortController();
    const cancelled = POST(request('fixture-valid-key', controller.signal));
    await abortStarted;
    controller.abort();
    assert.equal((await cancelled).status, 499);
    assert.equal(loadByokConfig(root).model, 'saved-from-settings');
    release();
  } finally {
    modelServer.closeAllConnections();
    await new Promise(resolve => modelServer.close(resolve));
    if (oldRoot === undefined) delete process.env.MATHMOVER_DATA_DIR;
    else process.env.MATHMOVER_DATA_DIR = oldRoot;
    if (root.startsWith(path.join(os.tmpdir(), 'mm-byok-verify-'))) rmSync(root, { recursive: true, force: true });
  }
});
