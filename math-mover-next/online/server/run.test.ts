import http from 'node:http';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { CanvasChannel, type Socket } from './channel';

const fixture = vi.hoisted(() => ({ baseUrl: '' }));
const blobFixture = vi.hoisted(() => ({ puts: [] as unknown[], deleted: [] as string[] }));
vi.mock('./config', () => ({
  onlineConfig: () => ({ ready: true, apiKey: 'local-fixture-only', baseUrl: fixture.baseUrl, model: 'agnes-3.0-flash', apiFormat: 'openai-chat' }),
  resolveRunConfig: () => ({ apiKey: 'local-fixture-only', baseUrl: fixture.baseUrl, model: 'agnes-3.0-flash', apiFormat: 'openai-chat' }),
}));
vi.mock('@vercel/blob', () => ({
  put: vi.fn(async (pathname: string, body: Buffer, options: unknown) => {
    blobFixture.puts.push({ pathname, body, options });
    return { url: 'https://mathmover.top/workflow-preview/function.png' };
  }),
  del: vi.fn(async (urls: string | string[]) => {
    blobFixture.deleted.push(...(Array.isArray(urls) ? urls : [urls]));
  }),
}));
import { hostedOutputLimit, runOnline } from './run';
import { buildOpenCodeConfigContent, OPENCODE_BYOK_PROVIDER_ID } from '@mathmover/agent-runtime';

it('reserves the larger output budget for the hosted OpenCode Flash Free endpoint', () => {
  const provider = { apiFormat: 'openai-chat', model: 'deepseek-v4.1-flash-free', apiKey: '', baseUrl: 'https://opencode.ai/zen/v1' } as const;
  const budget = (cfg: Parameters<typeof hostedOutputLimit>[0], isDefault: boolean) => {
    const config = JSON.parse(buildOpenCodeConfigContent({ provider: cfg, outputTokenLimit: hostedOutputLimit(cfg, isDefault) })!);
    return config.providers[OPENCODE_BYOK_PROVIDER_ID].models[cfg.model].limit;
  };
  expect(budget(provider, true)).toEqual({ context: 200000, output: 32000 });
  expect(budget({ ...provider, baseUrl: 'https://opencode.ai/inference/openai/v1' }, true).output).toBe(32000);
  expect(budget(provider, false).output).toBe(8192);
  expect(budget({ ...provider, baseUrl: 'https://other.example/v1' }, true).output).toBe(8192);
  expect(budget({ ...provider, model: 'deepseek-v4.1-flash' }, true).output).toBe(8192);
  expect(budget({ ...provider, apiFormat: 'anthropic' }, true).output).toBe(8192);
});

it.each(['normal', 'tool-recovery', 'unapplied'] as const)('runs bundled OpenCode and the MCP child: %s', async scenario => {
  let draft = ''; let requests = 0; let step = 0;
  const provider = http.createServer(async (req, res) => {
    let bytes = ''; for await (const chunk of req) bytes += chunk;
    const body = JSON.parse(bytes); requests++;
    const prompt = body.messages?.find((message: any) =>
      message.role === 'user' && typeof message.content === 'string' && message.content.includes('工作稿路径：'));
    const match = prompt?.content.match(/工作稿路径：([^\n]+?construction\.ggb\.txt)（写构造/);
    if (match) draft = match[1].trim();
    const applyTool = body.tools?.find((t: any) => t.function.name.endsWith('ggb_apply'))?.function.name;
    let tool: { name: string; arguments: string } | undefined;
    const failures = scenario === 'tool-recovery' ? 2 : 0;
    if (applyTool && step < failures) { step++; tool = { name: 'read', arguments: JSON.stringify({ path: `${draft}.missing${step}` }) }; }
    else if (applyTool && step === failures) { step++; tool = { name: 'write', arguments: JSON.stringify({ path: draft, content: 'E: x^2/9+y^2/4=1\nP=Point(E)\n' }) }; }
    else if (applyTool && step === failures + 1 && scenario !== 'unapplied') { step++; tool = { name: applyTool, arguments: '{}' }; }
    const message = tool ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${step}`, type: 'function', function: tool }] }
      : { role: 'assistant', content: scenario === 'unapplied' ? '' : '<mm-title>椭圆动点</mm-title>图形已构建。' };
    const completion = { id: `completion_${requests}`, object: 'chat.completion', created: 1, model: 'fixture', choices: [{ index: 0, message, finish_reason: tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
    if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(completion)); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ ...completion, object: 'chat.completion.chunk', choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ ...completion, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  fixture.baseUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`;
  const events: any[] = []; let applied: string[] = [];
  const state = () => ({ commands: applied, names: applied.length ? ['E', 'P'] : [],
    objects: applied.length ? { E: { type: 'conic', value: 'x²/9 + y²/4 = 1', independent: true }, P: { type: 'point', value: '(3,0)', independent: false } } : {},
    sliders: [], png: null, pngSource: 'none', generation: 1 });
  const socket = { readyState: 1, send: (data: string) => {
    const message = JSON.parse(data); events.push(message);
    if (message.type !== 'canvas') return;
    if (message.op === 'apply') applied = message.args.ledger ?? message.args.commands;
    const payload = message.op === 'apply' ? { state: state(), applied, failedFirstPass: [], durationMs: 1 } : state();
    queueMicrotask(() => channel.receive({ type: 'canvas-result', id: message.id, payload }));
  } } as Socket;
  const channel = new CanvasChannel(socket);
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const run = runOnline(channel, { text: '创建一个椭圆和动点。' }, controller.signal);
    if (scenario === 'unapplied') {
      await expect(run).rejects.toThrow('尚未应用到画板');
      expect(applied).toEqual([]);
      expect(events.some(e => e.event?.kind === 'done')).toBe(false);
      expect(events.some(e => e.event?.name === 'write')).toBe(true);
      await expect(fs.access(draft)).rejects.toThrow();
      return;
    }
    await run;
    if (scenario === 'tool-recovery') expect(events.filter(e => e.event?.isError)).toHaveLength(2);
    expect(events.filter(e => e.event?.kind === 'done')).toHaveLength(1);
    expect(requests).toBeGreaterThanOrEqual(3);
    expect(applied).toContain('P=Point(E)');
    expect(events.some(e => e.type === 'event' && e.event.kind === 'title')).toBe(true);
    expect(events.filter(e => e.type === 'event' && e.event.kind === 'error')).toEqual([]);
    expect(draft).not.toBe('');
    await expect(fs.access(draft)).rejects.toThrow();
  } finally { clearTimeout(timer); controller.abort(); channel.dispose(); provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); }
});

it.each(['stop', 'length'])('distinguishes empty %s from the other finish reason with real OpenCode', async reason => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const requests: number[] = [];
  const provider = http.createServer(async (req, res) => {
    let data = ''; for await (const chunk of req) data += chunk;
    requests.push(JSON.parse(data).max_tokens);
    const output = reason === 'length' ? 8192 : 0;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [delta, finish_reason] of [[{ role: 'assistant', content: '' }, null], [{}, reason]]) {
      res.write(`data: ${JSON.stringify({ id: 'empty', object: 'chat.completion.chunk', created: 1, model: 'fixture',
        choices: [{ index: 0, delta, finish_reason }], usage: { prompt_tokens: 18, completion_tokens: output, total_tokens: 18 + output } })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  fixture.baseUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`;
  const channel = new CanvasChannel({ readyState: 1, send() {}, close() {}, on() {} });
  try {
    await expect(runOnline(channel, { text: 'private input' }, AbortSignal.timeout(45000)))
      .rejects.toThrow(reason === 'length' ? '输出长度限制' : '没有更新画板');
    // v2 performs two internal continuations before a terminal empty-response/output-limit.
    expect(requests).toEqual([8192, 8192, 8192]);
    const step = { finish_reason: reason, input_tokens: 18, output_tokens: reason === 'length' ? 8192 : 0 };
    expect(info).toHaveBeenCalledWith('online.step', expect.objectContaining({ step: 1, ...step }));
    expect(info).toHaveBeenCalledWith('online.run', expect.objectContaining({ reason: reason === 'length' ? 'output_limit' : 'empty_result',
      lastStep: expect.objectContaining(step), steps: 3 }));
    expect(JSON.stringify(info.mock.calls)).not.toContain('private input');
  } finally {
    info.mockRestore(); channel.dispose(); provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});

it('temporarily publishes attached images and forwards their public URLs to the provider', async () => {
  const requestBodies: any[] = [];
  let requests = 0;
  const provider = http.createServer(async (req, res) => {
    let bytes = ''; for await (const chunk of req) bytes += chunk;
    const body = JSON.parse(bytes);
    requests += 1;
    requestBodies.push(body);
    const completion = {
      id: 'image_completion', object: 'chat.completion', created: 1, model: 'fixture',
      choices: [{ index: 0, message: { role: 'assistant', content: '<mm-title>题图</mm-title>图片已读取。' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    };
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(completion)); return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ ...completion, object: 'chat.completion.chunk', choices: [{ index: 0, delta: completion.choices[0].message, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ ...completion, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  fixture.baseUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`;
  const events: unknown[] = [];
  const channel = new CanvasChannel({ readyState: 1, send: (data: string) => { events.push(JSON.parse(data)); }, close: () => {}, on: () => {} });
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 45000);
  const previousBlobToken = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = 'fixture';
  try {
    await runOnline(channel, {
      text: '请识别这张题图。',
      images: ['function.png', 'same-image.png'].map(name => ({
        mediaType: 'image/png',
        base64: readFileSync(new URL('../../public/workflow-preview/function.png', import.meta.url)).toString('base64'),
        name,
      })),
    }, controller.signal);
    expect(requests).toBe(1);
    const userMessage = requestBodies[0].messages.find((message: any) => message.role === 'user');
    const expectedUrl = 'https://mathmover.top/workflow-preview/function.png';
    expect(userMessage.content).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'image_url',
        image_url: expect.objectContaining({ url: expectedUrl }),
      }),
    ]));
    expect(blobFixture.puts).toHaveLength(1);
    expect(blobFixture.deleted).toEqual([expectedUrl]);
    expect(JSON.stringify(requestBodies[0].messages)).not.toContain('data:image/');
    expect(JSON.stringify(requestBodies[0].messages)).not.toContain('已从题图提取并验证的数学信息');
    expect(events.filter((message: any) => message.type === 'event' && message.event?.kind === 'error')).toEqual([]);
  } finally {
    if (previousBlobToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = previousBlobToken;
    clearTimeout(timer); controller.abort(); channel.dispose(); provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});
