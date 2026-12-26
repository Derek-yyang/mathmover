import fs from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  createOpenCodeStatusChannel, createOpenCodeStatusPlugin, OPENCODE_STATUS_PLUGIN,
} from '../src/opencode-status.ts';
import { buildOpenCodeConfigContent } from '../src/opencode-config.ts';
import { opencode } from '../src/defs.ts';

function connect(endpoint: string) {
  const { path, token } = JSON.parse(endpoint) as { path: string; token: string };
  return new Promise<{ socket: net.Socket; token: string }>((resolve, reject) => {
    const socket = net.createConnection(path);
    socket.once('connect', () => resolve({ socket, token }));
    socket.once('error', reject);
  });
}

function waitFor<T>(read: () => T | undefined): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const value = read();
      if (value !== undefined) { clearInterval(timer); resolve(value); }
      else if (Date.now() - start > 2000) { clearInterval(timer); reject(new Error('timed out')); }
    }, 5);
  });
}

describe('OpenCode v2 retry bridge', () => {
  it('uses an authenticated private channel and forwards only complete NDJSON frames', async () => {
    const received: unknown[] = [];
    const channel = createOpenCodeStatusChannel(line => received.push(JSON.parse(line)));
    try {
      const { socket, token } = await connect(channel.env);
      socket.write('wrong\n');
      await new Promise(resolve => socket.once('close', resolve));
      const good = await connect(channel.env);
      good.socket.write(token + '\n{"type":"mathmover_text_delta","delta":"a"}\n{"type":"mathmover_status","status":{"type":"busy"}}\n');
      await waitFor(() => received.length === 2 ? true : undefined);
      expect(received).toEqual([
        { type: 'mathmover_text_delta', delta: 'a' },
        { type: 'mathmover_status', status: { type: 'busy' } },
      ]);
      good.socket.destroy();
    } finally { channel.close(); }
  });

  it('writes a v2 package-directory plugin without credentials', () => {
    const plugin = createOpenCodeStatusPlugin();
    const directory = fileURLToPath(plugin.url);
    try {
      expect(JSON.parse(fs.readFileSync(`${directory}/package.json`, 'utf8')).exports['./server']).toBe('./status.mjs');
      const source = fs.readFileSync(`${directory}/status.mjs`, 'utf8');
      expect(source).toBe(OPENCODE_STATUS_PLUGIN);
      const config = buildOpenCodeConfigContent({ statusPluginUrl: plugin.url,
        provider: { baseUrl: 'https://example.test/v1', model: 'mock', apiKey: 'secret-value' } })!;
      expect(JSON.parse(config).plugins).toEqual([plugin.url]);
      expect(config).not.toContain('secret-value');
      expect(OPENCODE_STATUS_PLUGIN).not.toContain('secret-value');
    } finally { plugin.cleanup(); }
    expect(fs.existsSync(directory)).toBe(false);
  });

  it('normalizes bridge status frames without accepting malformed deadlines or untrusted messages', () => {
    const parse = (status: unknown) => opencode.parseLine(JSON.stringify({ type: 'mathmover_status', sessionID: 'ses_1', status }));
    expect(parse({ type: 'quota', message: 'private secret' })).toEqual([
      { kind: 'session', sessionId: 'ses_1' },
      { kind: 'error', code: 'quota_exhausted', message: '模型服务的可用额度已用尽。' },
    ]);
    expect(parse({ type: 'retry', next: 123456, attempt: 2, reason: 'rate_limit' })).toEqual([
      { kind: 'session', sessionId: 'ses_1' }, { kind: 'retry', retryAt: 123456, attempt: 2, reason: 'rate_limit' },
    ]);
    expect(parse({ type: 'busy' })).toEqual([{ kind: 'session', sessionId: 'ses_1' }, { kind: 'retry', retryAt: null }]);
    for (const next of [null, -1, '123', NaN]) expect(parse({ type: 'retry', next, attempt: 1 })).toBeNull();
    expect(parse({ type: 'retry', next: 123, attempt: 0 })).toBeNull();
    expect(parse({ type: 'unknown' })).toBeNull();
  });
});
