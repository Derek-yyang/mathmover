import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** OpenCode v2 runs plugins in its private server. Its CLI prints completed text,
 * retries and errors, but the server's stdout is not the CLI's JSON stream.
 * Send only public deltas and retry resets over a private, per-run local socket. */
export const OPENCODE_STATUS_PLUGIN = `
import net from 'node:net';
export default {
  id: 'mathmover-status',
  async setup({ session, event, tool }) {
    // v2 advertises some worktree actions even with opencode_* denied. A
    // courseware only needs its own files and the MathMover MCP tools.
    await tool.transform(editor => {
      for (const { id } of editor.list()) {
        if (!['read', 'write', 'edit', 'glob', 'grep'].includes(id) && !id.startsWith('mathmover_')) editor.remove(id);
      }
    });
    const endpoint = process.env.MATHMOVER_STATUS_IPC;
    if (!endpoint) return;
    const { path, token } = JSON.parse(endpoint);
    const socket = net.createConnection(path);
    const controller = new AbortController();
    socket.on('error', () => controller.abort());
    socket.write(token + '\\n');
    const send = frame => socket.write(JSON.stringify(frame) + '\\n');
    let sessionID;
    let waiting = false;
    const parts = new Map();
    await session.hook('prompt', input => { sessionID ??= input.sessionID; });
    await session.hook('retry', input => {
      if (!sessionID || input.sessionID !== sessionID) return;
      const error = input.error;
      if (error.type === 'provider.quota' ||
          /insufficient_quota|FreeUsageLimitError|GoUsageLimitError|quota[_ ]exceeded|insufficient (?:credits?|balance)/i.test(
            (error.message || '') + ' ' + (error.response?.body || ''))) {
        // The CLI reports the terminal error once, without another model request.
        input.decision = { retry: false };
      }
      waiting = input.decision.retry;
    });
    const types = ['session.text.started', 'session.text.delta', 'session.text.ended', 'session.step.first-token'];
    const consume = async () => {
      for await (const { id, type, data } of event.subscribe({ types, signal: controller.signal })) {
        if (!sessionID || data.sessionID !== sessionID) continue;
        if (type === 'session.step.first-token' && waiting) {
          waiting = false;
          send({ type: 'mathmover_status', sessionID, status: { type: 'busy' } });
        }
        const { assistantMessageID: messageID, ordinal, delta } = data;
        if (!messageID || !Number.isInteger(ordinal)) continue;
        const key = messageID + ':' + ordinal;
        if (type === 'session.text.started' && id.startsWith('evt_')) {
          // v2.6.7 derives the JSON text part ID from the start event ID.
          parts.set(key, 'prt_' + id.slice(4));
        } else if (type === 'session.text.ended') {
          parts.delete(key);
        } else if (type === 'session.text.delta' && parts.has(key) && typeof delta === 'string' && delta) {
          send({ type: 'mathmover_text_delta', sessionID, messageID, partID: parts.get(key), delta });
        }
      }
    };
    // A disconnected observer leaves the native CLI completion path intact.
    void consume().catch(() => socket.destroy());
    return () => { controller.abort(); socket.end(); };
  },
};
`;

/** Authenticate the worker before sharing the CLI's line parser. Use a named pipe
 * on Windows and a short Unix socket path (also on serverless Linux). */
export function createOpenCodeStatusChannel(onLine: (line: string) => void) {
  const name = 'mm-' + randomUUID();
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : `/tmp/${name}.sock`;
  const token = randomUUID();
  const clients = new Set<net.Socket>();
  const server = net.createServer(socket => {
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setEncoding('utf8');
    let authenticated = false, buffer = '';
    socket.on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!authenticated) {
          if (line !== token) { socket.destroy(); return; }
          authenticated = true;
        } else if (line) onLine(line);
      }
      if (buffer.length > (authenticated ? 1_048_576 : token.length)) socket.destroy();
    });
  });
  server.on('error', () => server.close()); // Native completion still works if IPC is unavailable.
  server.listen(endpoint).unref();
  return {
    env: JSON.stringify({ path: endpoint, token }),
    close() {
      server.close();
      for (const socket of clients) socket.destroy();
      if (process.platform !== 'win32') {
        try { fs.rmSync(endpoint, { force: true }); } catch { /* socket file may already be gone */ }
      }
    },
  };
}

export function createOpenCodeStatusPlugin(tempDirectory = os.tmpdir()): { url: string; cleanup: () => void } {
  const directory = fs.mkdtempSync(path.join(tempDirectory, 'mm-opencode-status-'));
  try {
    // The v2 loader accepts file URLs for package directories, not loose files.
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
      name: 'mathmover-status', version: '1.0.0', type: 'module', exports: { './server': './status.mjs' },
    }), { mode: 0o600 });
    fs.writeFileSync(path.join(directory, 'status.mjs'), OPENCODE_STATUS_PLUGIN, { mode: 0o600 });
  } catch (error) { fs.rmSync(directory, { recursive: true, force: true }); throw error; }
  return {
    url: pathToFileURL(directory).href,
    cleanup: () => { try { fs.rmSync(directory, { recursive: true, force: true }); } catch { /* CLI may still be releasing the file on Windows. */ } },
  };
}
