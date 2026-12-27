import { afterEach, describe, expect, it } from 'vitest';
import { CanvasChannel, type Socket } from './channel';
import { recentHistory, MAX_HISTORY_CHARS } from '../history';

const channels: CanvasChannel[] = [];
it('keeps recent conversation within both wire limits, including JSON escapes', () => {
  const messages = Array.from({ length: 105 }, (_, i) => ({ role: 'user', content: String(i) }));
  expect(recentHistory(messages)).toEqual(messages.slice(-100));
  expect(recentHistory([
    { role: 'assistant', content: '\n'.repeat(MAX_HISTORY_CHARS / 2) },
    { role: 'system', content: 'internal' },
    messages[104],
  ])).toEqual([messages[104]]);
});
afterEach(() => { channels.splice(0).forEach(channel => channel.dispose()); });
function channel() {
  const sent: any[] = [];
  const socket = {
    readyState: 1,
    send: (data: string) => { sent.push(JSON.parse(data)); },
    close: () => {},
    on: () => {},
  } as Socket;
  const value = new CanvasChannel(socket); channels.push(value); return { value, sent };
}
describe('online canvas transport', () => {
  it('tracks the latest board for incremental edits and clears it after reset', async () => {
    const { value, sent } = channel();
    for (const [op, payload] of [
      ['getState', { commands: ['A'] }],
      ['apply', { state: { commands: ['A', 'B'] } }],
      ['ping', true],
      ['reset', true],
    ] as const) {
      const result = value.call(op);
      value.receive({ type: 'canvas-result', id: sent.at(-1).id, payload });
      await result;
      if (op === 'getState') expect(value.snapshot?.commands).toEqual(['A']);
      else if (op === 'reset') expect(value.snapshot).toBeNull();
      else expect(value.snapshot?.commands).toEqual(['A', 'B']);
    }
  });
  it('isolates parallel canvases and matches responses by id', async () => {
    const a = channel(); const b = channel();
    const first = a.value.call('getState'); const second = b.value.call('getState');
    b.value.receive({ type: 'canvas-result', id: a.sent[0].id, payload: 'wrong canvas' });
    a.value.receive({ type: 'canvas-result', id: a.sent[0].id, payload: 'A' });
    b.value.receive({ type: 'canvas-result', id: b.sent[0].id, payload: 'B' });
    await expect(first).resolves.toBe('A'); await expect(second).resolves.toBe('B');
  });
  it('rejects pending calls on disconnect and permits a fresh connection', async () => {
    const a = channel(); const pending = a.value.call('apply');
    const rejection = expect(pending).rejects.toThrow('断开');
    a.value.dispose(); await rejection;
    await expect(a.value.call('ping')).rejects.toThrow('断开');
    const b = channel(); const ping = b.value.call('ping');
    b.value.receive({ type: 'canvas-result', id: b.sent[0].id, payload: true });
    await expect(ping).resolves.toBe(true);
  });
  it('bounds unresponsive canvas calls', async () => {
    await expect(channel().value.call('getState', undefined, 5)).rejects.toThrow('GGB_CALL_TIMEOUT');
  });
  it('cancels outstanding calls but leaves the socket available for the final diagnostic', async () => {
    const { value, sent } = channel();
    const attempt = value.call('apply');
    value.cancelPending();
    await expect(attempt).rejects.toThrow('断开');
    value.receive({ type: 'canvas-result', id: sent[0].id, payload: { state: { commands: ['stale'] } } });
    expect(value.snapshot).toBeNull();
    value.send({ type: 'finished' });
    expect(sent.at(-1)).toEqual({ type: 'finished' });
  });
});
