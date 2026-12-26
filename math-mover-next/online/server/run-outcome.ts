import type { AgentEvent, OpenCodeStepUsage } from '@mathmover/agent-runtime';
import type { CanvasChannel } from './channel';

const tools = new Set(['ggb_get_state', 'ggb_apply', 'ggb_reset', 'get_sop_cards', 'get_expert_prompt', 'read', 'write', 'edit']);

export class IncompleteRunError extends Error {}

/** Only accept evidence from the current turn. An existing canvas or text before
 * a tool call is not a final response. Never log model text or tool payloads. */
export class RunOutcome {
  private readonly started = Date.now();
  private readonly calls: Record<string, number> = {};
  private lastTool?: string;
  private retries = 0;
  private toolErrors = 0;
  private hasAnswer = false;
  private agentError?: string;
  private incomplete?: 'empty-response' | 'output-limit';
  private reason = 'runtime_error';
  private exitCode: number | null = null;
  private pendingDraft = false;
  private done?: Extract<AgentEvent, { kind: 'done' }>;
  private stepCount = 0;
  private lastStep?: OpenCodeStepUsage;

  recordStep(usage: OpenCodeStepUsage) {
    this.lastStep = usage;
    console.info('online.step', { step: ++this.stepCount, ...usage });
  }

  observe(event: AgentEvent) {
    switch (event.kind) {
      case 'tool-call': {
        const name = tools.has(event.name) ? event.name : 'other';
        this.lastTool = name;
        this.calls[name] = (this.calls[name] ?? 0) + 1;
        this.hasAnswer = false;
        break;
      }
      case 'tool-result': if (event.isError) this.toolErrors++; break;
      case 'text': case 'text-delta':
        if (event.phase !== 'commentary' && event.text.trim()) this.hasAnswer = true;
        break;
      case 'retry': if (event.retryAt !== null) this.retries++; break;
      case 'error':
        if (event.terminalReason) { this.incomplete = event.terminalReason; break; }
        this.agentError ??= event.code ?? (event.message.includes('超时') ? 'agent_timeout' : 'agent_error');
        break;
      case 'done':
        if (event.resultText?.trim()) this.hasAnswer = true;
        this.done = event;
        break;
    }
  }

  finish(channel: CanvasChannel, exitCode: number | null, pendingDraft: boolean, timedOut: boolean) {
    this.exitCode = exitCode;
    this.pendingDraft = pendingDraft;
    const fail = (reason: string, message: string): never => {
      this.reason = reason;
      throw new IncompleteRunError(message);
    };
    if (timedOut) fail('deadline', '本次生成达到体验时限，请缩小题目范围后继续。');
    // The specific error was already sent. Do not replace it with a generic exit error.
    if (this.agentError) { this.reason = this.agentError; return; }
    if (this.incomplete === 'output-limit') {
      fail('output_limit', '模型续接后仍达到输出长度限制，请分步提出要求。');
    }
    if (this.incomplete === 'empty-response') {
      if (pendingDraft) fail('unapplied_draft', '工作稿有修改尚未应用到画板，本轮未完成。请重新发送绘图要求。');
      fail('empty_result', channel.lastMutation ? '画板已更新，但模型未给出最终答复。请检查画板。'
        : '模型续接后仍没有更新画板或给出答复，请重试或切换模型。');
    }
    if (exitCode !== 0 || this.done?.status === 'cancelled') {
      fail('early_exit', '云端 Agent 提前退出，本轮未完成。请检查画板后重试。');
    }
    if (pendingDraft) fail('unapplied_draft', '工作稿有修改尚未应用到画板，本轮未完成。请重新发送绘图要求。');
    if (!this.done) fail('missing_done', '没有收到生成完成标记，无法确认本轮结果。');
    if (channel.lastMutation === 'apply' && channel.failedLines && !channel.snapshot?.names?.length) {
      fail('empty_canvas', '构造指令执行失败，画板没有生成对象。请调整绘图要求后重试。');
    }
    if (!this.hasAnswer && !channel.lastMutation) {
      fail('empty_result', 'Agent 已结束，但没有更新画板或给出答复。请重试或切换模型。');
    }
    this.reason = 'completed';
    return this.done;
  }

  summary(channel: CanvasChannel, aborted: boolean) {
    return { reason: aborted ? 'cancelled_or_disconnected' : this.reason, elapsedMs: Date.now() - this.started,
      exitCode: this.exitCode, tools: this.calls, lastTool: this.lastTool, toolErrors: this.toolErrors, retries: this.retries,
      applies: channel.applied, objects: channel.snapshot?.names?.length ?? null, failedLines: channel.failedLines,
      pendingDraft: this.pendingDraft, hasAnswer: this.hasAnswer,
      steps: this.stepCount, lastStep: this.lastStep ?? null };
  }
}
