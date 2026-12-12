import type { RawState } from '@mathmover/ggb-core';

/** getState returns the board directly, apply wraps it in state, and reset clears it. */
export function nextSnapshot(previous: RawState | null, op: string, payload: unknown): RawState | null {
  if (op === 'reset') return null;
  if (op !== 'apply' && op !== 'getState') return previous;
  const state = op === 'apply' ? (payload as { state?: unknown } | null)?.state : payload;
  if (!state || typeof state !== 'object' || !('commands' in state) || !Array.isArray(state.commands)) return null;
  return state as RawState;
}
