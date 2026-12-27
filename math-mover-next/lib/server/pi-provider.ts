import type { StreamFn } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy';
import type { ApiFormat } from '@mathmover/agent-runtime/api-format';

export interface PiProvider {
  apiFormat: ApiFormat;
  baseUrl: string;
  model: string;
  apiKey: string;
}

const protocols = {
  'openai-chat': ['openai-completions', openAICompletionsApi],
  'openai-responses': ['openai-responses', openAIResponsesApi],
  anthropic: ['anthropic-messages', anthropicMessagesApi],
  gemini: ['google-generative-ai', googleGenerativeAIApi],
} as const;

/** Use Pi's protocol adapters directly. No global provider registration or ambient credentials. */
export function piProvider(config: PiProvider, effort?: string, maxTokens = 8192) {
  const [api, create] = protocols[config.apiFormat];
  const adapter = create();
  const deepseek = api === 'openai-completions' && /deepseek/i.test(config.model);
  const base = config.baseUrl.replace(/\/+$/, '');
  const model: Model<Api> = {
    id: config.model, name: config.model, api, provider: 'mathmover',
    baseUrl: api === 'anthropic-messages' ? base.replace(/\/v1$/, '') : base,
    input: ['text', 'image'], reasoning: !!effort && effort !== 'none',
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000, maxTokens,
    ...(api === 'openai-completions' ? { compat: {
      maxTokensField: 'max_tokens' as const, supportsDeveloperRole: false,
      ...(deepseek ? { thinkingFormat: 'deepseek' as const, requiresReasoningContentOnAssistantMessages: true } : {}),
    } } : {}),
  };

  // Local, keyless endpoints are supported. Some SDKs require a nonempty constructor argument.
  // Strip their synthetic auth before sending, and do not forward credentials on redirects.
  const request: typeof fetch = async (url, init) => {
    const headers = new Headers(init?.headers ?? (url instanceof Request ? url.headers : undefined));
    if (!config.apiKey) {
      for (const name of ['authorization', 'x-api-key', 'x-goog-api-key']) headers.delete(name);
    }
    return fetch(url, { ...init, headers, redirect: 'error', cache: 'no-store' });
  };
  const streamFn: StreamFn = (current, context, options) => adapter.streamSimple(current, context, {
    ...options, apiKey: config.apiKey || 'local-no-auth', fetch: request,
    maxTokens, maxRetries: 0, timeoutMs: 180_000, disableContinuation: true,
    // Respect the saved effort vocabulary even when a gateway adds its own levels.
    onPayload(payload) {
      if (!payload || typeof payload !== 'object') return;
      const body = payload as Record<string, unknown>;
      if (api === 'openai-completions') {
        if (effort) body.reasoning_effort = effort;
        if (deepseek && !effort) delete body.thinking;
        if (deepseek && effort) body.thinking = { type: effort === 'none' ? 'disabled' : 'enabled' };
      } else if (api === 'openai-responses' && effort) {
        body.reasoning = { ...(body.reasoning as object), effort };
      }
    },
  });
  return { model, streamFn };
}
