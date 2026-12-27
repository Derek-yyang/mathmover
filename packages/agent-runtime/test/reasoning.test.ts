import { describe, expect, it } from 'vitest';
import { API_FORMATS, DEFAULT_API_FORMAT, DEFAULT_REASONING_LEVELS, REASONING_LEVEL_VOCABULARY,
  effectiveReasoningLevels, normalizeReasoningLevels, reasoningDialect, resolveApiFormat, RUNTIMES } from '../src/index.ts';

describe('BYOK settings shared by desktop and web', () => {
  it('preserves the four saved format IDs and only defaults missing values', () => {
    expect(API_FORMATS.map(f => f.id)).toEqual(['openai-chat', 'openai-responses', 'anthropic', 'gemini']);
    expect(resolveApiFormat(undefined)).toBe(DEFAULT_API_FORMAT);
    expect(() => resolveApiFormat('unknown')).toThrow('接口格式');
    expect(reasoningDialect(undefined)?.field).toBe('reasoning_effort');
    expect(reasoningDialect('openai-chat')?.field).toBe('reasoning_effort');
    expect(reasoningDialect('openai-responses')?.field).toBe('reasoning.effort');
    expect(reasoningDialect('anthropic')).toBeUndefined();
    expect(reasoningDialect('gemini')).toBeUndefined();
  });

  it('distinguishes legacy empty settings from an explicit none', () => {
    expect(DEFAULT_REASONING_LEVELS).toEqual(['low', 'medium', 'high']);
    for (const stored of ['', undefined, '  ']) expect(effectiveReasoningLevels(stored)).toEqual(DEFAULT_REASONING_LEVELS);
    expect(effectiveReasoningLevels('none')).toEqual(['none']);
  });

  it('keeps known levels in UI order and custom levels in saved order', () => {
    expect(REASONING_LEVEL_VOCABULARY).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    expect(effectiveReasoningLevels('high,turbo,minimal,low,custom-v2,turbo')).toEqual(['minimal', 'low', 'high', 'turbo', 'custom-v2']);
    expect(normalizeReasoningLevels([' low ', 'high', 'high', '', 'bad value!', 'x'.repeat(33), 'gpt-5.1-mini']))
      .toEqual(['low', 'high', 'gpt-5.1-mini']);
    expect(normalizeReasoningLevels(undefined)).toEqual([]);
  });

  it('only probes the three external CLIs', () => {
    expect(RUNTIMES.map(r => r.id)).toEqual(['claude-code', 'codex', 'dsh']);
  });
});
