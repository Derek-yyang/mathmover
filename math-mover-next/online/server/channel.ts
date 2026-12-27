import { randomUUID } from 'node:crypto';
import type { RawApplyResult, RawState } from '@mathmover/ggb-core';
import { nextSnapshot } from '../../../packages/daemon/src/bridge-snapshot';

export interface Socket {
  readyState: number;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
  on: (event: string, listener: (...args: any[]) => void) => unknown;
}

/** One channel per connection, never a module-global session map. Reconnects may reach another instance. */
export class CanvasChannel {
  private pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private live = true;
  readonly socket: Socket;
  constructor(socket: Socket) { this.socket = socket; }
  get connected() { return this.live && this.socket.readyState === 1; }
  snapshot: RawState | null = null;
  // A tool event alone cannot establish that the browser actually updated the board.
  applied = 0;
  lastMutation: 'apply' | 'reset' | undefined;
  failedLines = 0;
  send(message: unknown) { if (this.connected) this.socket.send(JSON.stringify(message)); }
  call<T>(op: string, args?: unknown, timeout = 20000): Promise<T> {
    if (!this.connected) return Promise.reject(new Error('画板连接已断开。'));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // Keep the same timeout contract as the local daemon. GgbTools only
        // degrades a timed-out apply when it can recognize this prefix.
        reject(new Error(`GGB_CALL_TIMEOUT: 画板 ${op} 超过 ${timeout}ms 未返回（结果可能已生效但未确认）`));
      }, timeout);
      this.pending.set(id, {
        resolve: value => {
          this.snapshot = nextSnapshot(this.snapshot, op, value);
          if (op === 'apply' && this.snapshot) {
            this.applied++;
            this.lastMutation = 'apply';
            this.failedLines = (value as RawApplyResult).failedFirstPass?.length ?? 0;
          } else if (op === 'reset') {
            this.lastMutation = 'reset';
            this.failedLines = 0;
          }
          resolve(value as T);
        },
        reject, timer,
      });
      try {
        this.send({ type: 'canvas', id, op, args });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  receive(message: { type?: string; id?: string; payload?: unknown; error?: string }) {
    if (message.type !== 'canvas-result' || !message.id) return;
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id); clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error)); else entry.resolve(message.payload);
  }
  cancelPending() {
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('画板连接已断开。')); }
    this.pending.clear();
  }
  dispose() {
    this.live = false;
    this.cancelPending();
  }
}
