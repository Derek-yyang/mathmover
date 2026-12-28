import type { AgentDiagnostic } from '@/lib/agent-diagnostics';

export const ONLINE_QUOTA_TITLE = '在线额度已用完';
export const ONLINE_QUOTA_MESSAGE = `${ONLINE_QUOTA_TITLE}，请稍后再试。`;

/** Keep the specific reset window for MathMover counters, if one is known. */
export function onlineQuotaNotice(message: string): AgentDiagnostic {
  const guidance = message === ONLINE_QUOTA_MESSAGE ? '请稍后再试。' : message;
  return { kind: 'quota', title: ONLINE_QUOTA_TITLE, guidance, detail: guidance };
}
