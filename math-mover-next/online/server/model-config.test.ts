import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeOnlineModelConfig, normalizeOnlineReasoningEffort } from '../model-config';
import { onlineConfig, publicConfig, resolveRunConfig } from './config';
import { PI_VERSION } from '@/lib/server/pi-version';

const valid = {
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'test-key',
  model: 'model-a',
  apiFormat: 'openai-chat',
} as const;

describe('online model config', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('publishes only Pi metadata for a compatible default provider', () => {
    vi.stubEnv('MATHMOVER_ONLINE_API_KEY', valid.apiKey);
    vi.stubEnv('MATHMOVER_ONLINE_BASE_URL', valid.baseUrl);
    vi.stubEnv('MATHMOVER_ONLINE_MODEL', valid.model);
    vi.stubEnv('MATHMOVER_ONLINE_API_FORMAT', valid.apiFormat);
    expect(resolveRunConfig(undefined)).toEqual(valid);
    const metadata = publicConfig();
    expect(metadata.runtimes).toMatchObject([{ id: 'pi', version: PI_VERSION, usable: true }]);
    expect(JSON.stringify(metadata)).not.toContain(valid.apiKey);
    expect(JSON.stringify(metadata)).not.toContain(valid.baseUrl);
  });

  it('defers model access to the provider for both hosted and BYOK requests', () => {
    const baseUrl = 'https://opencode.ai/zen/v1';
    const model = 'deepseek-v4.1-flash-free';
    vi.stubEnv('MATHMOVER_ONLINE_API_KEY', valid.apiKey);
    vi.stubEnv('MATHMOVER_ONLINE_BASE_URL', baseUrl);
    vi.stubEnv('MATHMOVER_ONLINE_MODEL', model);
    vi.stubEnv('MATHMOVER_ONLINE_API_FORMAT', valid.apiFormat);
    const config = { ...valid, baseUrl, model };
    expect(onlineConfig()).toEqual(config);
    expect(publicConfig()).toMatchObject({ ready: true, defaultModelLabel: model, supportsCustomModel: true });
    expect(resolveRunConfig(undefined)).toEqual(config);
    expect(resolveRunConfig(config)).toEqual(config);
    expect(() => resolveRunConfig({ ...config, baseUrl: 'http://opencode.ai/zen/v1' })).toThrow('公开的 HTTPS 地址');
    expect(() => resolveRunConfig({ ...config, apiKey: '' })).toThrow('请完整填写');
    expect(resolveRunConfig({ ...valid, model })).toMatchObject({ model });
  });
  it('does not allow malformed defaults to block a valid custom model', () => {
    vi.stubEnv('MATHMOVER_ONLINE_API_KEY', valid.apiKey);
    vi.stubEnv('MATHMOVER_ONLINE_MODEL', 'example-free');
    vi.stubEnv('MATHMOVER_ONLINE_BASE_URL', 'https://127.0.0.1/v1');
    expect(onlineConfig()).toBeNull();
    expect(publicConfig()).toMatchObject({ ready: false, supportsCustomModel: true });
    expect(() => resolveRunConfig(undefined)).toThrow('配置缺失或无效');
    expect(resolveRunConfig(valid)).toEqual(valid);
  });
  it('accepts a public HTTPS provider', () => {
    expect(normalizeOnlineModelConfig(valid)).toEqual(valid);
    const baseUrl = 'https://fc.example.com/v1';
    expect(normalizeOnlineModelConfig({ ...valid, baseUrl }).baseUrl).toBe(baseUrl);
  });

  it.each([
    'http://localhost:3000/v1',
    'https://127.0.0.1/v1',
    'https://192.168.1.4/v1',
    'http://api.example.com/v1',
    'https://service.internal./v1',
    'https://api.example.com/v1?key=unsafe',
    'https://api.example.com/v1#anchor',
    'https://user:pass@api.example.com/v1',
  ])('rejects unsafe provider URL %s', (baseUrl) => {
    expect(() => normalizeOnlineModelConfig({ ...valid, baseUrl })).toThrow('公开的 HTTPS 地址');
  });

  it('rejects incomplete and unknown formats', () => {
    expect(() => normalizeOnlineModelConfig({ ...valid, apiKey: '' })).toThrow('请完整填写');
    expect(() => normalizeOnlineModelConfig({ ...valid, apiFormat: 'unknown' })).toThrow('API 格式');
  });

  it('always uses low for the hosted experience', () => {
    expect(normalizeOnlineReasoningEffort(undefined)).toBe('low');
    expect(normalizeOnlineReasoningEffort('unknown')).toBe('low');
    expect(normalizeOnlineReasoningEffort('low')).toBe('low');
    expect(normalizeOnlineReasoningEffort('high')).toBe('low');
    expect(normalizeOnlineReasoningEffort('max')).toBe('low');
  });
});
