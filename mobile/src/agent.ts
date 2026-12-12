import { ToolLoopAgent, streamText, stepCountIs, tool, type LanguageModel } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { z } from 'zod';
import type { ModelProtocol } from './lib/store';
import { constructionInstructions, inspectConstruction } from './construction';
import {
  EXPERT_PROMPT_DESCRIPTION,
  SOP_CARDS_DESCRIPTION,
  getExpertPrompt,
  getSopCards,
} from './knowledge';

export type SpikeEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool'; name: string; input: unknown }
  | { type: 'done'; text: string };

interface GgbToolset {
  getState: () => Promise<any>;
  apply: (commands: string[], incremental?: boolean) => Promise<any>;
  reset: () => void;
}

export interface AgentConfig {
  protocol: ModelProtocol;
  baseURL: string;
  apiKey: string;
  model: string;
}

export type RunMode = 'build' | 'modify';

/** 按协议创建语言模型；Base URL 始终由用户控制，便于接中转站。 */
function buildModel(
  config: AgentConfig,
  fetchImpl: typeof fetch,
  name: string,
): LanguageModel {
  const common = { name, baseURL: config.baseURL, apiKey: config.apiKey, fetch: fetchImpl };
  switch (config.protocol) {
    case 'openai-responses': {
      const provider = createOpenAI(common);
      return provider.responses(config.model);
    }
    case 'anthropic': {
      const provider = createAnthropic(common);
      return provider(config.model);
    }
    case 'google': {
      const provider = createGoogleGenerativeAI(common);
      return provider(config.model);
    }
    default: {
      const provider = createOpenAICompatible(common);
      return provider(config.model);
    }
  }
}

function createAgent(
  config: AgentConfig,
  mode: RunMode,
  fetchImpl: typeof fetch,
  ggb: GgbToolset,
  onEvent: (event: SpikeEvent) => void,
) {
  return new ToolLoopAgent({
    model: buildModel(config, fetchImpl, 'mathmover'),
    instructions: constructionInstructions(mode),
    // 完整专家包、读取画布、分阶段 apply 与集中修正需要比原先的纯画图循环更多工具往返。
    stopWhen: stepCountIs(12),
    onError: ({ error }) => { console.error('[agent-error]', error); },
    tools: {
      get_expert_prompt: tool({
        description: EXPERT_PROMPT_DESCRIPTION,
        inputSchema: z.object({
          category: z.enum(['A', 'B', 'C', 'D']).describe(
            '题目类别（必填，你来判）：A 函数与图像 / B 平面几何 / C 解析几何 / D 立体几何',
          ),
        }),
        execute: async ({ category }) => {
          onEvent({ type: 'tool', name: 'get_expert_prompt', input: { category } });
          return getExpertPrompt(category);
        },
      }),
      get_sop_cards: tool({
        description: SOP_CARDS_DESCRIPTION,
        inputSchema: z.object({
          names: z.array(z.string()).min(1).describe('卡片名列表，如 ["intersection", "locus"]'),
        }),
        execute: async ({ names }) => {
          onEvent({ type: 'tool', name: 'get_sop_cards', input: { names } });
          const result = getSopCards(names.map(String));
          if (!result.cards.length) {
            throw new Error(`没有取到任何卡片${result.unknown.length ? `（未知名：${result.unknown.join('、')}）` : ''}，请按目录里的名字取`);
          }
          return result;
        },
      }),
      ggb_get_state: tool({
        description: '读取当前 GeoGebra 画布对象、滑块和账本。',
        inputSchema: z.object({}),
        execute: async () => {
          const state = await ggb.getState();
          return {
            generation: state.generation,
            objects: state.objects,
            sliders: state.sliders,
            commands: state.commands,
            audit: state.audit,
          };
        },
      }),
      ggb_apply: tool({
        description: '把 GeoGebra 指令应用到画布，并返回命令校验、动点语义检查和执行体检。incremental=true 表示保留现有对象，只叠加新指令。',
        inputSchema: z.object({
          commands: z.union([z.array(z.string()), z.string()]),
          incremental: z.boolean().optional(),
        }),
        execute: async ({ commands, incremental }) => {
          const lines = (typeof commands === 'string' ? commands.split('\n') : commands)
            .map(line => line.trim())
            .filter(Boolean);
          const isIncremental = incremental === true;
          const validation = inspectConstruction(lines);
          onEvent({ type: 'tool', name: 'ggb_apply', input: { commands: lines, incremental: isIncremental } });
          const result = await ggb.apply(lines, isIncremental);
          onEvent({
            type: 'tool',
            name: 'ggb_apply-result',
            input: {
              applied: result.applied,
              failed: result.failedFirstPass,
              audit: result.audit,
              validation,
              generation: result.state?.generation,
              objects: Object.keys(result.state?.objects ?? {}),
            },
          });
          return {
            applied: result.applied,
            failedFirstPass: result.failedFirstPass,
            audit: result.audit,
            validation,
            durationMs: result.durationMs,
            generation: result.state?.generation,
            objects: result.state?.objects,
            sliders: result.state?.sliders,
          };
        },
      }),
      ggb_reset: tool({
        description: '清空当前画布和账本。',
        inputSchema: z.object({}),
        execute: async () => {
          ggb.reset();
          return { ok: true };
        },
      }),
    },
  });
}

export async function runAgent(
  config: AgentConfig,
  mode: RunMode,
  text: string,
  imageDataUrl: string | null,
  fetchImpl: typeof fetch,
  ggb: GgbToolset,
  onEvent: (event: SpikeEvent) => void,
  signal?: AbortSignal,
) {
  const agent = createAgent(config, mode, fetchImpl, ggb, onEvent);
  const content: Array<{ type: 'text'; text: string } | { type: 'image'; image: string; mediaType: string }> = [
    { type: 'text', text: text || '请根据题图构建 GeoGebra 图形。' },
  ];
  if (imageDataUrl) {
    content.push({
      type: 'image',
      image: imageDataUrl,
      mediaType: imageDataUrl.startsWith('data:image/png') ? 'image/png' : 'image/jpeg',
    });
  }

  const result = await agent.stream({
    messages: [{ role: 'user', content }],
    abortSignal: signal,
  });
  for await (const delta of result.textStream) onEvent({ type: 'delta', text: delta });
  const finalText = await result.text;
  onEvent({ type: 'done', text: finalText });
  return finalText;
}

/** 用一次极短的请求验证 Base URL、Key 和模型是否可用。 */
export async function testProvider(config: AgentConfig, fetchImpl: typeof fetch = fetch) {
  const result = streamText({
    model: buildModel(config, fetchImpl, 'mathmover-test'),
    prompt: 'ping',
    maxOutputTokens: 8,
    abortSignal: AbortSignal.timeout(15_000),
  });
  await result.text;
}
