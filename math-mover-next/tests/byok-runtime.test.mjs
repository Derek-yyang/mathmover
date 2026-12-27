import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildByokRuntime, sameByokConnection } from '../lib/server/byok-runtime.ts';

const config = { apiFormat: 'openai-chat', baseUrl: 'https://fixture.invalid', apiKey: 'fixture-secret-1234', model: 'private-model', reasoningLevels: 'low,high' };
test('the embedded runtime is always present but requires a saved provider to run', () => {
  assert.equal(buildByokRuntime(null).authStatus, 'missing');
  assert.equal(buildByokRuntime(null).usable, true);
  const ready = buildByokRuntime(config);
  assert.match(ready.version, /Pi Agent Core/);
  assert.equal(ready.authStatus, 'ok');
  assert.equal(ready.usable, true);
  assert(ready.models.list.some(item => item.id === config.model));
  assert(ready.authMessage.includes('1234'));
  assert(!JSON.stringify(ready).includes(config.apiKey));
  assert.equal(buildByokRuntime({ ...config, baseUrl: '' }).authStatus, 'missing');
});
test('metadata applies new effort options and removes obsolete options for unsupported formats', () => {
  const discovered = { source: 'live', list: [{ id: 'listed-model', label: 'Listed', reasoningOptions: [{ id: 'old', label: 'old' }] }] };
  const ready = buildByokRuntime(config, discovered);
  assert.equal(ready.models.source, 'live');
  for (const model of ready.models.list) assert.deepEqual(model.reasoningOptions.map(item => item.id), ['low', 'high']);
  const otherFormat = buildByokRuntime({ ...config, apiFormat: 'gemini' }, discovered);
  for (const model of otherFormat.models.list) assert.equal(model.reasoningOptions, undefined);
  assert(sameByokConnection(config, { ...config, model: 'other', reasoningLevels: 'medium' }));
  for (const patch of [{ apiKey: 'other' }, { baseUrl: 'https://other.invalid' }, { apiFormat: 'gemini' }]) {
    assert(!sameByokConnection(config, { ...config, ...patch }));
  }
});
