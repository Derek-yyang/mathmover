import { normalizeOnlineModelConfig, type OnlineModelConfig } from '../model-config';
import { PI_VERSION } from '@/lib/server/pi-version';

/** Deployment-owned default. Visitor-owned BYOK is resolved separately per run. */
export function onlineConfig(): OnlineModelConfig | null {
  const apiKey = process.env.MATHMOVER_ONLINE_API_KEY?.trim() ?? '';
  const baseUrl = process.env.MATHMOVER_ONLINE_BASE_URL?.trim() ?? '';
  const model = process.env.MATHMOVER_ONLINE_MODEL?.trim() ?? '';
  const raw = { apiKey, baseUrl, model, apiFormat: process.env.MATHMOVER_ONLINE_API_FORMAT };
  // Invalid or client-exclusive defaults must never prevent a visitor using their own API.
  try { return normalizeOnlineModelConfig(raw); } catch { return null; }
}
export function resolveRunConfig(provider: unknown): OnlineModelConfig {
  if (provider === undefined) {
    const config = onlineConfig();
    if (!config) throw new Error('默认模型未配置或与内置 Agent 不兼容，请使用自己的模型。');
    return config;
  }
  return normalizeOnlineModelConfig(provider);
}
export function publicConfig() {
  const config = onlineConfig();
  const ready = Boolean(config);
  const model = config?.model ?? '默认模型';
  return { ready, runtimes: [{ id: 'pi', name: '内置 Agent', version: PI_VERSION, usable: ready,
    canAttachImages: true, authStatus: ready ? 'ok' : 'missing',
    authMessage: ready ? undefined : '默认模型未配置或不兼容，请使用自己的模型。',
    models: { list: [{ id: 'default', label: model }], source: 'live' } }],
    supportsCustomModel: true, defaultModelLabel: model };
}
