import { describe, expect, it } from 'vitest';
import { opencode } from '../src/defs.ts';
import { createOpenCodeStreamParser, type OpenCodeStepUsage } from '../src/opencode-stream.ts';

const delta = (text: string, partID = 'part', messageID = 'message') => JSON.stringify({
  type: 'mathmover_text_delta', sessionID: 'session', messageID, partID, delta: text,
});
const complete = (text: string, id = 'part', messageID = 'message') => JSON.stringify({
  type: 'text', sessionID: 'session', part: { id, messageID, type: 'text', text },
});
const parser = () => opencode.createLineParser!();

describe('OpenCode public text stream', () => {
  it('reports only safe step metadata without changing public usage events', () => {
    const steps: OpenCodeStepUsage[] = [];
    const parse = createOpenCodeStreamParser(opencode.parseLine, step => steps.push(step));
    const finish = (reason: string, tokens?: unknown) => JSON.stringify({ type: 'step_finish',
      part: { reason, tokens, text: 'private', sessionID: 'private' } });
    const line = finish('tool-calls', { input: 50, output: 10, reasoning: 0, cache: { read: 20 } });
    expect(parse(line)).toEqual(parser()(line));
    parse(finish('length', { input: 100, output: 32000, reasoning: 30000 }));
    parse(finish('stop'));
    parse(finish('private', { input: -1, output: 'private', reasoning: 2.5 }));
    expect(steps).toEqual([
      { finish_reason: 'tool-calls', input_tokens: 50, output_tokens: 10, reasoning_tokens: 0, cache_read_tokens: 20 },
      { finish_reason: 'length', input_tokens: 100, output_tokens: 32000, reasoning_tokens: 30000, cache_read_tokens: null },
      { finish_reason: 'stop', input_tokens: null, output_tokens: null, reasoning_tokens: null, cache_read_tokens: null },
      { finish_reason: 'unknown', input_tokens: null, output_tokens: null, reasoning_tokens: null, cache_read_tokens: null },
    ]);
  });

  it('forwards fragments immediately and omits the repeated CLI completion', () => {
    const parse = parser();
    expect(parse(delta('第一'))).toEqual({ kind: 'text-delta', text: '第一', messageId: 'message' });
    expect(parse(delta('第二'))).toEqual({ kind: 'text-delta', text: '第二', messageId: 'message' });
    expect(parse(complete('第一第二'))).toBeNull();
    expect(parse(complete('第一第二'))).toBeNull();
    expect(parse(delta('late'))).toBeNull();
  });

  it('recovers a completion tail and supports the original non-streaming fallback', () => {
    const parse = parser();
    parse(delta('前半'));
    expect(parse(complete('前半后半'))).toEqual({ kind: 'text-delta', text: '后半', messageId: 'message' });
    expect(parse(complete('旧版完整文本', 'fallback'))).toEqual({ kind: 'text-delta', text: '旧版完整文本', messageId: 'message' });
  });

  it('scopes reconciliation by part, message, session and process', () => {
    const a = parser(), b = parser();
    a(delta('相同', 'part1'));
    expect(a(delta('相同', 'part2'))).toMatchObject({ text: '相同' });
    expect(a(delta('相同', 'part1', 'other-message'))).toMatchObject({ text: '相同' });
    expect(a(complete('相同', 'part1'))).toBeNull();
    expect(b(complete('相同', 'part1'))).toMatchObject({ text: '相同' });
    expect(a(complete('不同会话', 'part1').replace('"sessionID":"session"', '"sessionID":"other"'))).toMatchObject({ text: '不同会话' });
  });

  it('keeps partial text on cancellation/error without inventing a completed answer', () => {
    const parse = parser();
    expect(parse(delta('已生成部分'))).toMatchObject({ text: '已生成部分' });
    expect(parse(JSON.stringify({ type: 'error', error: { message: 'aborted' } }))).toEqual({ kind: 'error', message: 'aborted' });
    expect(parse(JSON.stringify({ type: 'step_start', sessionID: 'session' }))).toEqual({ kind: 'session', sessionId: 'session' });
    expect(parse('not json')).toEqual({ kind: 'raw', line: 'not json' });
    for (const frame of [delta(''), '{"type":"mathmover_text_delta","delta":"bad"}', '{"type":"mathmover_text_delta","sessionID":"s","messageID":1,"partID":"p","delta":"bad"}']) {
      expect(parse(frame)).toBeNull();
    }
  });
});
