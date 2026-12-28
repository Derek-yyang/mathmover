import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { CanvasChannel } from './channel';
import { probeOnlineRuntime, runOnline, validateRun } from './run';
import { GgbTools } from '../../../packages/daemon/src/tools.ts';
import { PI_VERSION } from '@/lib/server/pi-version';
import { onlineQuotaNotice } from '../quota-notice';

// Only replace endpoint resolution. Exercise the production Pi loop, provider SDK,
// MathMover tools, file isolation, model stream and canvas channel in-process.
const fixture = vi.hoisted(() => ({ baseUrl: '', key: 'temporary-test-credential' }));
vi.mock('./config', () => ({
  resolveRunConfig: () => ({ apiKey: fixture.key, baseUrl: fixture.baseUrl, model: 'deepseek-v4.1-flash-1214', apiFormat: 'openai-chat' }),
}));
afterEach(() => vi.restoreAllMocks());

function canvas() {
  const messages: Array<{ type: string; event?: { kind: string; name?: string; isError?: boolean; title?: string } }> = [];
  let applied: string[] = [];
  const channel = new CanvasChannel({ readyState: 1, close() {}, on() {}, send(data) {
    const message = JSON.parse(data);
    messages.push(message);
    if (message.type !== 'canvas') return;
    if (message.op === 'apply') applied = message.args.ledger ?? message.args.commands;
    const state = { commands: applied, names: applied.length ? ['E', 'P'] : [],
      objects: applied.length ? { E: { type: 'conic', value: 'x²/9 + y²/4 = 1', independent: true }, P: { type: 'point', value: '(3,0)', independent: false } } : {},
      sliders: [], png: null, pngSource: 'none', generation: 1 };
    const payload = message.op === 'apply' ? { state, applied, failedFirstPass: [], durationMs: 1 } : state;
    queueMicrotask(() => channel.receive({ type: 'canvas-result', id: message.id, payload }));
  } });
  return { channel, messages };
}

type Call = { name: string; arguments: string };
type ModelRequest = { messages: Array<{role: string; content: unknown}>; max_tokens?: number; reasoning_effort?: string; tools: Array<{function: {name: string}}> };
const tool = (name: string, args: object): Call => ({ name, arguments: JSON.stringify(args) });
const write = tool('write', { path: 'construction.ggb.txt', content: 'E: x^2/9+y^2/4=1\nP=Point(E)' });
const apply = tool('mathmover_ggb_apply', { png: false });
const title = '<mm-title>椭圆动点</mm-title>图形已构建。';
async function withModel(sequence: Array<Call | string>, run: (requests: ModelRequest[]) => Promise<void>) {
  const requests: ModelRequest[] = [];
  const provider = http.createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${fixture.key}` || req.url !== '/v1/chat/completions') {
      res.writeHead(403).end(); return;
    }
    let body = ''; req.setEncoding('utf8'); for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    const step = sequence[requests.length - 1];
    if (step === undefined) { res.writeHead(400).end(); return; }
    if (step === 'FreeUsageLimitError' || step === 'RateLimitError' || step === 'Forbidden') {
      res.writeHead(step === 'Forbidden' ? 403 : 429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: step, message: `private provider detail ${fixture.key}` }));
      return;
    }
    const call = typeof step !== 'string';
    const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: step }] }
      : { role: 'assistant', content: step === 'length' ? '' : step };
    const reason = call ? 'tool_calls' : step === 'length' ? 'length' : 'stop';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [part, finish_reason] of [[delta, null], [{}, reason]]) {
      const message = { id: `completion_${requests.length}`, object: 'chat.completion.chunk', created: 1, model: 'fixture',
        choices: [{ index: 0, delta: part, finish_reason }], usage: { prompt_tokens: 18, completion_tokens: 10, total_tokens: 28 } };
      res.write(`data: ${JSON.stringify(message)}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  fixture.baseUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`;
  try { await run(requests); }
  finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
}

it('checks bundled knowledge without contacting a model', async () => {
  expect(await probeOnlineRuntime()).toEqual({ version: PI_VERSION, knowledgeReady: true });
});

it.each([
  ['FreeUsageLimitError', '在线额度已用完，请稍后再试。', 'quota_exhausted'],
  ['RateLimitError', '暂时限流', undefined],
  ['Forbidden', '拒绝访问', undefined],
] as const)('classifies the actual provider refusal %s without leaking the response or retrying', async (type, expected, code) => {
  const { channel, messages } = canvas();
  await withModel([type], async requests => {
    const run = runOnline(channel, { text: '测试' }, AbortSignal.timeout(30000), async () => {});
    await expect(run).rejects.toMatchObject({ message: expect.stringContaining(expected), code });
    await expect(run).rejects.not.toThrow(/private provider detail|temporary-test-credential/);
    expect(requests).toHaveLength(1);
    expect(messages.some(m => m.event?.kind === 'done')).toBe(false);
    expect(channel.applied).toBe(0);
  });
});

it('keeps provider quota errors separate for visitors using their own keys', async () => {
  const { channel } = canvas();
  const authorize = vi.fn(async () => {});
  await withModel(['FreeUsageLimitError'], async requests => {
    await expect(runOnline(channel, { text: '测试', provider: { model: 'test' } }, AbortSignal.timeout(30000), authorize))
      .rejects.toMatchObject({ code: 'quota_exhausted', message: expect.stringContaining('免费用量已达上限') });
    expect(authorize).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });
});

it('shows a short hosted quota notice without a guessed reset time or duplicate details', () => {
  expect(onlineQuotaNotice('在线额度已用完，请稍后再试。')).toEqual({
    kind: 'quota', title: '在线额度已用完', guidance: '请稍后再试。', detail: '请稍后再试。',
  });
  const reason = '本周免费体验次数已用完，北京时间周一 0 点重置。';
  expect(onlineQuotaNotice(reason)).toMatchObject({ title: '在线额度已用完', guidance: reason });
});

it('rejects invalid input, cancellation and exhausted quota before contacting a model', async () => {
  const { channel } = canvas();
  const authorize = vi.fn(async () => { throw new Error('quota blocked'); });
  await expect(runOnline(channel, { text: ' ' }, new AbortController().signal, authorize)).rejects.toThrow('请输入问题');
  await expect(runOnline(channel, { text: '题' }, AbortSignal.abort(), authorize)).rejects.toThrow();
  expect(authorize).not.toHaveBeenCalled();
  await expect(runOnline(channel, { text: '题' }, new AbortController().signal, authorize)).rejects.toThrow('quota blocked');
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(() => validateRun({ text: 'x', history: [{ role: 'user', content: 'x'.repeat(240000) }] })).toThrow('对话历史');
  expect(() => validateRun({ text: 'x', commands: ['x'.repeat(16001)] })).toThrow('构造清单');
});

it.each(['normal', 'tool-recovery', 'unapplied'] as const)('uses the shared Pi tools and a private temporary draft: %s', async scenario => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const draft = vi.spyOn(GgbTools.prototype, 'writeConstruction');
  const authorize = vi.fn(async () => {});
  const { channel, messages } = canvas();
  const sequence = [write, ...(scenario === 'unapplied' ? [] : [apply]), title];
  if (scenario === 'tool-recovery') sequence.unshift(tool('read', { path: 'other-file' }));
  await withModel(sequence, async requests => {
    const run = runOnline(channel, { text: '创建一个椭圆和动点。', reasoningEffort: 'high' }, AbortSignal.timeout(30000), authorize);
    if (scenario === 'unapplied') {
      await expect(run).rejects.toThrow(/应用|工作稿/);
      expect(channel.applied).toBe(0);
      expect(messages.some(m => m.event?.kind === 'done')).toBe(false);
    } else {
      await run;
      expect(channel.snapshot?.commands).toContain('P=Point(E)');
      expect(channel.applied).toBe(1);
      expect(messages.filter(m => m.event?.kind === 'done')).toHaveLength(1);
      expect(messages.some(m => m.event?.title === '椭圆动点')).toBe(true);
      expect(messages.filter(m => m.event?.isError)).toHaveLength(scenario === 'tool-recovery' ? 1 : 0);
    }
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(requests.length).toBe(sequence.length);
    expect(requests[0]).toMatchObject({ max_tokens: 8192, reasoning_effort: 'low' });
    expect(requests[0].tools.map(t => t.function.name).sort()).toEqual([
      'edit', 'mathmover_get_expert_prompt', 'mathmover_get_sop_cards', 'mathmover_ggb_apply', 'mathmover_ggb_get_state', 'mathmover_ggb_reset', 'read', 'write',
    ]);
    expect(draft).toHaveBeenCalled();
    const file = await draft.mock.results.at(-1)!.value;
    expect(file).toBeTruthy();
    expect(existsSync(file)).toBe(false);
    expect(JSON.stringify(messages)).not.toContain(fixture.key);
    expect(JSON.stringify(messages.filter(m => m.type === 'event'))).not.toContain('P=Point');
    expect(JSON.stringify(info.mock.calls)).not.toContain('创建一个椭圆');
    expect(info).toHaveBeenCalledWith('online.step', expect.objectContaining({ step: 1, input_tokens: 18, output_tokens: 10 }));
  });
});

it.each(['', 'length'])('does not mark empty or truncated output as complete (%s)', async reason => {
  const { channel, messages } = canvas();
  await withModel([reason], async requests => {
    await expect(runOnline(channel, { text: 'private input' }, AbortSignal.timeout(30000), async () => {})).rejects.toThrow();
    expect(requests).toHaveLength(1);
    expect(messages.some(m => m.event?.kind === 'done')).toBe(false);
  });
});

it('sends images inline to the selected BYOK provider, preserving the prior transcript and bypassing free quota', async () => {
  const { channel, messages } = canvas();
  const authorize = vi.fn(async () => { throw new Error('BYOK used the hosted allowance'); });
  const base64 = readFileSync(new URL('../../public/workflow-preview/function.png', import.meta.url)).toString('base64');
  await withModel([write, apply, '已按题图绘制。'], async requests => {
    await runOnline(channel, {
      images: [{ mediaType: 'image/png', base64 }], provider: { model: 'test' }, history: [{ role: 'user', content: '上次的课件' }],
    }, AbortSignal.timeout(30000), authorize);
    expect(authorize).not.toHaveBeenCalled();
    expect(requests).toHaveLength(3);
    const content = requests[0].messages.find(m => m.role === 'user')?.content;
    expect(JSON.stringify(requests[0].messages)).toContain('上次的课件');
    expect(content).toEqual(expect.arrayContaining([expect.objectContaining({
      type: 'image_url', image_url: expect.objectContaining({ url: `data:image/png;base64,${base64}` }),
    })]));
    expect(JSON.stringify(messages)).not.toContain(base64);
  });
});
