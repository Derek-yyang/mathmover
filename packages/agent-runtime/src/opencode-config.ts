/**
 * 内置 Agent（OpenCode）的运行时配置组装 —— `OPENCODE_CONFIG_CONTENT`。
 *
 * OpenCode 从多个来源合并配置（全局 `~/.config/opencode/opencode.json`、项目
 * `opencode.json`、以及**环境变量 `OPENCODE_CONFIG_CONTENT` 里的 inline JSON**）。
 * 配置内容本身仍然会合并，因此宿主还必须使用 createOpenCodeEnvironment
 * 隔离配置、技能和运行数据目录；仅设置 inline JSON 并不能隔离全局配置。
 *
 * OpenCode v2.6.7 的原生字段见 `opencode api --standalone GET /openapi.json`。
 *  1. **providers**：把 MathMover 设置里的 BYOK 端点翻译成一个自定义 provider
 *     （`mathmover-byok/<模型>`）。密钥不落这份 JSON，走 `{env:MATHMOVER_BYOK_API_KEY}`
 *     引用——配置内容会作为子进程环境存在，明文写进去等于多一处泄漏面。
 *  2. **mcp.servers**：直接暴露画布工具，禁用 code mode。
 *  3. **permissions**：显式拒绝命令执行、工作区外访问、网络和交互工具。
 *
 * 没有 provider/MCP 时返回 null，由宿主拒绝不完整的内置运行时配置。
 */

import { API_FORMATS, resolveApiFormat, type ApiFormat } from './api-format.ts';

/** 自定义 provider 的 id（模型下发给 CLI 时形如 `mathmover-byok/<模型>`）。 */
export const OPENCODE_BYOK_PROVIDER_ID = 'mathmover-byok';

/** 密钥经此环境变量传给子进程，配置里用 `{env:…}` 引用。 */
export const OPENCODE_BYOK_API_KEY_ENV = 'MATHMOVER_BYOK_API_KEY';

const DENIED_ACTIONS = [
  'shell', 'external_directory', 'webfetch', 'websearch', 'subagent', 'question', 'execute', 'opencode_*',
] as const;

/**
 * 上下文/输出上限：只喂给 OpenCode 做预算用，不是对端点的断言。
 * BYOK 端点五花八门、无法枚举真实限制——给一个宽裕值，超限由端点自己报错。
 */
const CONTEXT_TOKEN_LIMIT = 200_000;
const OUTPUT_TOKEN_LIMIT = 8_192;

export interface OpenCodeProviderInput {
  /** Protocol base URL, including its version prefix (not the request path). */
  baseUrl: string;
  apiFormat?: ApiFormat;
  /** 用户填的模型名。 */
  model: string;
  /** 密钥本体；空串 = 本地端点不需要（配置里就不写 apiKey 项）。 */
  apiKey: string;
  /** 可用档位。v2 用 provider/model#variant 选择对应的请求体。 */
  reasoningLevels?: string[];
}

export interface OpenCodeMcpInput {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface OpenCodeConfigInput {
  provider?: OpenCodeProviderInput | null;
  /** Deployment override for a known endpoint. Never read from a visitor's provider settings. */
  outputTokenLimit?: number;
  mcp?: OpenCodeMcpInput | null;
  statusPluginUrl?: string;
}

function splitModel(model: string) {
  const [raw, embedded] = (model ?? '').trim().split('#');
  const prefix = `${OPENCODE_BYOK_PROVIDER_ID}/`;
  return { name: raw.startsWith(prefix) ? raw.slice(prefix.length) : raw, embedded };
}

/** CLI 使用 provider/model#variant，配置表只使用原始模型名。 */
export function opencodeModelId(model: string, reasoningEffort?: string): string {
  const { name, embedded } = splitModel(model);
  if (!name) return '';
  const id = `${OPENCODE_BYOK_PROVIDER_ID}/${name}`;
  const [variant] = normalizeReasoningLevels([reasoningEffort || embedded || '']);
  return variant ? `${id}#${variant}` : id;
}

/**
 * 可选档位词汇表 —— 取自 **opencode 自己的档位集合**，不是我们编的。
 * 二进制里它的定义是 `["none","minimal",...["low","medium","high"],"xhigh"]`，
 * provider options 的枚举则是 `low|medium|high|xhigh|max`。
 */
export const REASONING_LEVEL_VOCABULARY = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;

/**
 * 默认档位 —— **与 opencode 自己的默认一致**：它内部 `let Z = [...u]` 里
 * `u = ["low","medium","high"]`。所以这个默认值有出处，不是我们拍的。
 */
export const DEFAULT_REASONING_LEVELS = ['low', 'medium', 'high'] as const;

/**
 * 生效的档位清单：存的是逗号串，**空 = 用默认三个**（不是"没有档位"）。
 * 想表示"不要推理档位"，用词汇表里的 `none` 这个值——它本身就是一个真值。
 */
export function effectiveReasoningLevels(stored: string | undefined): string[] {
  // 收 undefined：老配置、或桩数据里根本没这个字段时都得活（实测这一条炸过整个设置卡）
  const saved = normalizeReasoningLevels((stored ?? '').split(','));
  if (!saved.length) return [...DEFAULT_REASONING_LEVELS];
  // 按**词汇表顺序**排：点阵的顺序不该取决于点击先后（用户先点 high 再点 low，
  // 圆点却变成 high 在左，看着像坏了）。词表外的值（老配置/自填）原序接在后面。
  const inVocab = REASONING_LEVEL_VOCABULARY.filter(value => saved.includes(value));
  return [...inVocab, ...saved.filter(value => !(REASONING_LEVEL_VOCABULARY as readonly string[]).includes(value))];
}

/**
 * 哪些**接口格式**有「推理档位」这个方言，以及它的建议值。
 *
 * 生成 variant.body 时只为已支持的方言指定字段。
 *
 * | 格式 | 请求路径 | 档位对应字段 |
 * |---|---|---|
 * | openai-chat | `/chat/completions` | `reasoning_effort: "<值>"` |
 * | openai-responses | `/responses` | `reasoning: { effort: "<值>" }` |
 * | anthropic | `/messages` | **丢掉**（那边是 `thinking.budget_tokens`） |
 * | gemini | `:streamGenerateContent` | **丢掉**（那边是 `thinkingConfig.thinkingBudget`） |
 *
 * 所以：**没有条目的格式就不该给档位控件**——给一个点了没反应的控件是骗人。
 * 条目里的 `suggestions` 是**服务商文档里写着的值**，不是我们自造的档位表；
 * 用户仍可加自己的值（"任意 OpenAI 兼容端点"口径太宽，不能假装确定）。
 */
export const REASONING_DIALECTS: Partial<Record<ApiFormat, { field: string; suggestions: readonly string[] }>> = {
  'openai-chat': { field: 'reasoning_effort', suggestions: ['minimal', 'low', 'medium', 'high'] },
  'openai-responses': { field: 'reasoning.effort', suggestions: ['minimal', 'low', 'medium', 'high'] },
};

/** 该格式的档位方言；`undefined` = 这个格式没有档位可配（UI 据此收起控件）。 */
export function reasoningDialect(apiFormat: ApiFormat | undefined): { field: string; suggestions: readonly string[] } | undefined {
  return REASONING_DIALECTS[resolveApiFormat(apiFormat)];
}

/**
 * 档位值清洗：去空白、去重、只留能当 variant 名的短 token（字母数字开头，含 `._-`）。
 * 值会被当成 JSON 键与命令行参数用，形状必须收窄。
 */
export function normalizeReasoningLevels(levels: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  for (const raw of levels ?? []) {
    const value = String(raw ?? '').trim();
    if (!value || value.length > 32) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) continue;
    seen.add(value);
  }
  return [...seen];
}

function providerEntry(input: OpenCodeProviderInput, outputTokenLimit = OUTPUT_TOKEN_LIMIT): Record<string, unknown> | null {
  const baseUrl = (input.baseUrl ?? '').trim().replace(/\/+$/, '');
  const { name: model, embedded } = splitModel(input.model);
  if (!baseUrl || !model) return null;
  const apiKey = (input.apiKey ?? '').trim();
  const apiFormat = resolveApiFormat(input.apiFormat);
  const levels = reasoningDialect(apiFormat)
    ? normalizeReasoningLevels([...(input.reasoningLevels ?? []), embedded ?? '']) : [];
  return {
    [OPENCODE_BYOK_PROVIDER_ID]: {
      name: 'MathMover',
      package: API_FORMATS.find(format => format.id === apiFormat)!.npm,
      settings: {
        baseURL: baseUrl,
        ...(apiKey ? { apiKey: `{env:${OPENCODE_BYOK_API_KEY_ENV}}` } : {}),
      },
      models: {
        [model]: {
          name: model,
          // 声明收图，让附件能转发到端点（端点认不认是端点的事，不在这里判死）。
          capabilities: { tools: true, input: ['text', 'image'], output: ['text'] },
          limit: { context: CONTEXT_TOKEN_LIMIT, output: outputTokenLimit },
          ...(apiFormat === 'openai-chat' ? {
            compatibility: { maxTokensField: 'max_tokens', reasoningField: 'reasoning_content' },
          } : {}),
          ...(levels.length ? {
            variants: levels.map(id => ({
              id,
              body: apiFormat === 'openai-responses' ? { reasoning: { effort: id } } : { reasoning_effort: id },
            })),
          } : {}),
        },
      },
    },
  };
}

function mcpEntry(input: OpenCodeMcpInput): Record<string, unknown> | null {
  const command = (input.command ?? '').trim();
  if (!command) return null;
  const environment = input.env && Object.keys(input.env).length > 0
    ? { environment: { ...input.env } }
    : {};
  return {
    mathmover: {
      type: 'local',
      command: [command, ...(input.args ?? [])],
      ...environment,
      codemode: false,
    },
  };
}

/**
 * 组装 `OPENCODE_CONFIG_CONTENT`。
 *
 * provider 与 mcp 都组不出来时返回 null，宿主应先拒绝不完整的内置配置。
 * inline JSON 仍会与其他来源合并，不能代替宿主的环境隔离。
 */
export function buildOpenCodeConfigContent(input: OpenCodeConfigInput): string | null {
  const provider = input.provider ? providerEntry(input.provider, input.outputTokenLimit) : null;
  const mcp = input.mcp ? mcpEntry(input.mcp) : null;
  if (!provider && !mcp) return null;
  return JSON.stringify({
    // This builder belongs to the embedded agent. App settings are its only model source.
    ...(provider ? {
      providers: provider,
      policies: [
        { action: 'provider.use', resource: '*', effect: 'deny' },
        { action: 'provider.use', resource: OPENCODE_BYOK_PROVIDER_ID, effect: 'allow' },
      ],
    } : {}),
    agents: { title: { disabled: true } },
    update: 'disable',
    share: 'disabled',
    automations: false,
    websearch: false,
    experimental: { session_tools: false, full_codemode: false },
    ...(input.statusPluginUrl ? { plugins: [input.statusPluginUrl] } : {}),
    ...(mcp ? { mcp: { servers: mcp } } : {}),
    permissions: DENIED_ACTIONS.map(action => ({ action, resource: '*', effect: 'deny' })),
  });
}
