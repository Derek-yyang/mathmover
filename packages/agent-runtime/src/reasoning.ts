import { resolveApiFormat, type ApiFormat } from './api-format.ts';

/** Browser-safe BYOK settings. Keep the order and stored custom values across upgrades. */
export const REASONING_LEVEL_VOCABULARY = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export const DEFAULT_REASONING_LEVELS = ['low', 'medium', 'high'] as const;

export function normalizeReasoningLevels(levels: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  for (const raw of levels ?? []) {
    const value = String(raw ?? '').trim();
    if (value.length <= 32 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) seen.add(value);
  }
  return [...seen];
}

/** Legacy profiles with no saved setting use the defaults. An explicit `none` is a real option. */
export function effectiveReasoningLevels(stored: string | undefined): string[] {
  const saved = normalizeReasoningLevels((stored ?? '').split(','));
  if (!saved.length) return [...DEFAULT_REASONING_LEVELS];
  const known: readonly string[] = REASONING_LEVEL_VOCABULARY;
  return [...known.filter(level => saved.includes(level)), ...saved.filter(level => !known.includes(level))];
}

/** These are the two API formats with a configurable effort field in MathMover. */
export const REASONING_DIALECTS: Partial<Record<ApiFormat, { field: string; suggestions: readonly string[] }>> = {
  'openai-chat': { field: 'reasoning_effort', suggestions: ['minimal', 'low', 'medium', 'high'] },
  'openai-responses': { field: 'reasoning.effort', suggestions: ['minimal', 'low', 'medium', 'high'] },
};

export function reasoningDialect(apiFormat: ApiFormat | undefined) {
  return REASONING_DIALECTS[resolveApiFormat(apiFormat)];
}
