import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateImages, type AgentEvent, type TranscriptTurn } from '@mathmover/agent-runtime';
import { GgbTools, DEFAULT_TOOLS_CONFIG, writeConstructionFile } from '../../../packages/daemon/src/tools.ts';
import { buildSystemBrief } from '@/lib/server/system-brief';
import { runPiAgent, PiAgentError } from '@/lib/server/pi-agent';
import { PI_VERSION } from '@/lib/server/pi-version';
import { redactAgentError } from '@/lib/agent-diagnostics';
import { resolveRunConfig } from './config';
import { normalizeOnlineReasoningEffort } from '../model-config';
import { ONLINE_QUOTA_MESSAGE } from '../quota-notice';
import type { CanvasChannel } from './channel';
import { MAX_HISTORY_CHARS, MAX_HISTORY_TURNS } from '../history';

export interface RunInput {
  text?: string;
  images?: unknown;
  commands?: string[];
  history?: TranscriptTurn[];
  provider?: unknown;
  reasoningEffort?: unknown;
}

function assetDirectory() {
  const found = ['runtime', 'online/runtime', 'math-mover-next/online/runtime'].map(relative => path.resolve(process.cwd(), relative))
    .find(candidate => existsSync(path.join(candidate, 'ggb_commands.json')) && existsSync(path.join(candidate, 'skills')));
  if (!found) throw new Error('云端绘图知识资源缺失，请重新部署。');
  return found;
}

/** No provider request or credentials are needed for a deployment smoke check. */
export async function probeOnlineRuntime() {
  return { version: PI_VERSION, knowledgeReady: buildSystemBrief(assetDirectory(), true).length > 0 };
}

export function validateRun(input: RunInput) {
  if (!input || typeof input !== 'object' || (input.text !== undefined && typeof input.text !== 'string')) throw new Error('请求格式无效。');
  const text = input.text?.trim() ?? '';
  if (text.length > 16000) throw new Error('问题描述过长。');
  const images = validateImages(input.images);
  if (images.error) throw new Error(images.error);
  if (!text && !images.images.length) throw new Error('请输入问题或添加题图。');
  if (input.commands !== undefined && (!Array.isArray(input.commands) || input.commands.length > 5000 || input.commands.some(c => typeof c !== 'string' || c.length > 16000))) throw new Error('构造清单无效。');
  if (input.history !== undefined && (!Array.isArray(input.history) || input.history.length > MAX_HISTORY_TURNS
    || input.history.some(t => !t || !['user', 'assistant'].includes(t.role) || typeof t.content !== 'string')
    || JSON.stringify(input.history).length > MAX_HISTORY_CHARS)) throw new Error('对话历史过长或格式无效。');
  return { text, images: images.images, commands: input.commands ?? [], history: input.history ?? [] };
}

/** One in-process Agent per connection. No native sessions, model credentials or canvas state shared between runs. */
export async function runOnline(channel: CanvasChannel, input: RunInput, signal: AbortSignal, authorizeDefault: () => Promise<void>) {
  const checked = validateRun(input);
  const provider = resolveRunConfig(input.provider);
  signal.throwIfAborted();
  const hosted = input.provider === undefined;
  if (hosted) await authorizeDefault();
  signal.throwIfAborted();
  const root = assetDirectory();
  const workdir = await fs.mkdtemp(path.join(os.tmpdir(), 'mathmover-online-'));
  const started = Date.now();
  const timeout = AbortSignal.timeout(280_000);
  const runSignal = AbortSignal.any([signal, timeout]);
  const stopCalls = () => channel.cancelPending();
  runSignal.addEventListener('abort', stopCalls, { once: true });
  const counts = { steps: 0, tools: 0, toolErrors: 0 };
  let done = false;
  const onEvent = (event: AgentEvent) => {
    if (runSignal.aborted || event.kind === 'raw' || event.kind === 'session' || event.kind === 'thinking') return;
    if (event.kind === 'usage') {
      console.info('online.step', { step: ++counts.steps, input_tokens: event.inputTokens ?? null, output_tokens: event.outputTokens ?? null });
    }
    if (event.kind === 'tool-call') counts.tools++;
    if (event.kind === 'tool-result' && event.isError) counts.toolErrors++;
    if (event.kind === 'done') done = true;
    // Only forward progress metadata. Tool inputs, board reports and pictures stay off the chat stream.
    channel.send({ type: 'event', event: event.kind === 'tool-call' ? { kind: event.kind, name: event.name, toolCallId: event.toolCallId }
      : event.kind === 'tool-result' ? { kind: event.kind, toolCallId: event.toolCallId, isError: event.isError }
      : event.kind === 'error' ? { ...event, message: redactAgentError(event.message) } : event });
  };
  try {
    runSignal.throwIfAborted();
    const config = { ...DEFAULT_TOOLS_CONFIG, workdir };
    if (!writeConstructionFile(config, checked.commands)) throw new Error('无法创建本轮绘图工作稿。');
    await runPiAgent({
      root, provider, tools: new GgbTools(channel, config),
      text: checked.text, images: checked.images, history: checked.history,
      reasoningEffort: hosted ? normalizeOnlineReasoningEffort(input.reasoningEffort) : undefined,
      maxTokens: 8192, signal: runSignal, onEvent,
    });
    runSignal.throwIfAborted();
  } catch (error) {
    if (timeout.aborted) throw new PiAgentError('本次生成达到体验时限，请缩小题目范围后继续。');
    if (hosted && error instanceof PiAgentError && error.code === 'quota_exhausted') {
      throw new PiAgentError(ONLINE_QUOTA_MESSAGE, error.code);
    }
    throw error;
  } finally {
    runSignal.removeEventListener('abort', stopCalls);
    const reason = signal.aborted ? 'cancelled_or_disconnected' : timeout.aborted ? 'deadline' : done ? 'completed' : 'incomplete';
    console.info('online.run', { reason, elapsedMs: Date.now() - started, ...counts,
      applies: channel.applied, objects: channel.snapshot?.names?.length ?? null, failedLines: channel.failedLines });
    // Only the private path returned by mkdtemp is removed, never user input.
    await fs.rm(workdir, { recursive: true, force: true });
  }
}
