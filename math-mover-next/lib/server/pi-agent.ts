import { Agent, type AgentTool } from '@earendil-works/pi-agent-core';
import { buildTranscript, createTitleExtractor, type AgentEvent, type ImageInput, type TranscriptTurn } from '@mathmover/agent-runtime';
import { openEmbeddedTools } from '../../../packages/daemon/src/embedded-tools.ts';
import type { ToolsLike } from '../../../packages/daemon/src/tools-http.ts';
import { composeAgentPrompt } from './agent-prompt';
import { buildSystemBrief } from './system-brief';
import { piProvider, type PiProvider } from './pi-provider';
export { PI_VERSION } from './pi-version';

export class PiAgentError extends Error {
  readonly code?: 'quota_exhausted';
  constructor(message: string, code?: 'quota_exhausted') {
    super(message);
    this.code = code;
  }
}

interface PiInput {
  root: string;
  tools: ToolsLike;
  provider: PiProvider;
  text: string;
  history: TranscriptTurn[];
  images: ImageInput[];
  reasoningEffort?: string;
  maxTokens?: number;
  signal: AbortSignal;
  onEvent: (event: AgentEvent) => void;
}

// Provider errors can contain request headers, submitted images or complete response bodies.
function safeError(message: string) {
  // A provider can return HTTP 429 for a usage cap as well as transient throttling.
  if (/\bFreeUsageLimitError\b|\bfree usage limit reached\b/i.test(message)) {
    return new PiAgentError('模型服务商返回免费用量已达上限，请检查该服务的免费额度或访问条件。', 'quota_exhausted');
  }
  if (/\b402\b|insufficient[_ ](?:quota|balance)|quota[_ ]exhausted/i.test(message)) return new PiAgentError('模型服务的可用额度已用尽。', 'quota_exhausted');
  if (/\b(401|403)\b|unauthorized|forbidden/i.test(message)) return new PiAgentError('模型服务拒绝访问，请检查 API Key 和模型权限。');
  if (/\b429\b|rate.?limit/i.test(message)) return new PiAgentError('模型服务暂时限流，请稍后重试。');
  if (/\b404\b|model.?not.?found/i.test(message)) return new PiAgentError('未找到接口或模型，请核对地址和模型 ID。');
  if (/context.length|too many tokens/i.test(message)) return new PiAgentError('模型上下文不足，请减少历史或更换模型。');
  if (/timeout|timed out|fetch failed|connection error|ECONN/i.test(message)) return new PiAgentError('模型服务连接失败或超时，请检查接口地址和网络。');
  return new PiAgentError('内置 Agent 运行失败，请检查模型接口、工具调用和图片支持。');
}

function piTools({ definitions, client }: Awaited<ReturnType<typeof openEmbeddedTools>>): AgentTool[] {
  return definitions.map(tool => ({
    name: ['read', 'write', 'edit'].includes(tool.name) ? tool.name : `mathmover_${tool.name}`,
    label: tool.title ?? tool.name,
    description: tool.description ?? tool.name,
    parameters: tool.inputSchema,
    async execute(_id, args, signal) {
      signal?.throwIfAborted();
      const result = await client.callTool({ name: tool.name, arguments: args as Record<string, unknown> }, undefined, { signal, timeout: 85_000 });
      const blocks = result.content as Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>;
      return { content: blocks.filter(b => b.type === 'text' || b.type === 'image'), details: undefined, isError: result.isError === true };
    },
  }));
}

/** One native Pi loop per request. Courseware history is owned by the host. */
export async function runPiAgent(input: PiInput): Promise<void> {
  const { signal, onEvent, history } = input;
  signal.throwIfAborted();
  const mcp = await openEmbeddedTools(input.root, input.tools).catch(() => {
    throw new PiAgentError('无法初始化绘图工具。');
  });
  try {
    signal.throwIfAborted();
    const { model, streamFn } = piProvider(input.provider, input.reasoningEffort, input.maxTokens);
    const tools = piTools(mcp);
    const titles = createTitleExtractor();
    let turn = 0, answer = false, limited = false;
    const agent = new Agent({
      initialState: { model, tools, systemPrompt: buildSystemBrief(input.root, true) },
      streamFn, toolExecution: 'sequential',
      finishTurn({ toolResults }) {
        if (turn >= 24 && toolResults.length) { limited = true; return { action: 'end' }; }
      },
    });
    const emit = (e: AgentEvent) => {
      if (e.kind === 'text-delta' && e.text.trim()) answer = true;
      onEvent(e);
    };
    agent.subscribe(event => {
      if (signal.aborted) return;
      const messageId = `pi-${turn}`;
      switch (event.type) {
        case 'turn_start': turn++; break;
        case 'message_update':
          if (event.assistantMessageEvent.type === 'text_delta') {
            titles.push({ kind: 'text-delta', text: event.assistantMessageEvent.delta, messageId }).forEach(emit);
          }
          break;
        case 'tool_execution_start': {
          answer = false;
          const name = tools.some(t => t.name === event.toolName) ? event.toolName.replace(/^mathmover_/, '') : 'unknown';
          const category = event.args?.category;
          emit({ kind: 'tool-call', name, toolCallId: event.toolCallId,
            ...(name === 'get_expert_prompt' && ['A','B','C','D'].includes(category) ? { input: { category } } : {}) });
          break;
        }
        case 'tool_execution_end':
          emit({ kind: 'tool-result', toolCallId: event.toolCallId, isError: event.isError });
          break;
        case 'turn_end': {
          if (event.message.role !== 'assistant') break;
          const u = event.message.usage;
          emit({ kind: 'usage', inputTokens: u.input + u.cacheRead + u.cacheWrite, outputTokens: u.output });
          emit({ kind: 'text-phase', messageId, phase: event.toolResults.length ? 'commentary' : 'final' });
          break;
        }
      }
    });
    const abort = () => agent.abort();
    signal.addEventListener('abort', abort, { once: true });
    try {
      const prompt = composeAgentPrompt({ brief: '', firstTurn: !history.length, transcript: buildTranscript(history), text: input.text });
      await agent.prompt(prompt, input.images.map(image => ({ type: 'image', mimeType: image.mediaType, data: image.base64 })));
    } finally { signal.removeEventListener('abort', abort); }
    signal.throwIfAborted();
    titles.flush().forEach(emit);
    const last = agent.state.messages.at(-1);
    if (agent.state.errorMessage) throw safeError(agent.state.errorMessage);
    if (limited) throw new PiAgentError('已达本轮工具调用上限，请检查画板后继续。');
    if (last?.role === 'assistant' && last.stopReason === 'length') throw new PiAgentError('模型输出达到长度上限，本轮未完成。');
    if (last?.role !== 'assistant' || last.stopReason !== 'stop') throw new PiAgentError('模型未正常结束，本轮未完成。');
    if (mcp.state.pending) throw new PiAgentError('工作稿已修改但尚未应用，画板未收到最后的修改。');
    if (mcp.state.failed) throw new PiAgentError('画板应用未确认或仍有指令失败，请检查构造。');
    if (!answer && !mcp.state.applied) throw new PiAgentError('模型没有返回有效回复或画板结果。');
    emit({ kind: 'done', status: 'completed' });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof PiAgentError) throw error;
    throw safeError(error instanceof Error ? error.message : '');
  } finally { await mcp.close(); }
}
