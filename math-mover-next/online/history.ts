import type { TranscriptTurn } from '@mathmover/agent-runtime';

export const MAX_HISTORY_TURNS = 100;
export const MAX_HISTORY_CHARS = 240_000;

/** Keep the full conversation visible, but send only the newest turns that fit the server limits. */
export function recentHistory(messages: readonly { role: string; content: string }[]): TranscriptTurn[] {
  const history: TranscriptTurn[] = [];
  let length = 2; // JSON array brackets
  for (let i = messages.length - 1; i >= 0 && history.length < MAX_HISTORY_TURNS; i--) {
    const { role, content } = messages[i];
    if ((role !== 'user' && role !== 'assistant') || !content) continue;
    const turn = { role, content } satisfies TranscriptTurn;
    length += JSON.stringify(turn).length + (history.length ? 1 : 0);
    if (length > MAX_HISTORY_CHARS) break;
    history.push(turn);
  }
  return history.reverse();
}
