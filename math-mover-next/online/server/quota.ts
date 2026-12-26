import { createHash } from 'node:crypto';

/**
 * Anonymous free runs (default model, no user provider) are limited per IP and
 * globally. BYOK runs are not counted. The counters live in Upstash Redis so
 * every serverless instance shares the same limits.
 *
 * Per IP: daily, weekly and monthly. Global: daily and monthly. All windows
 * are checked and incremented together by one Lua script, so a rejected run
 * never consumes any window.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** Quota periods follow China Standard Time (UTC+8) and reset at local boundaries. */
const QUOTA_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

export type QuotaRuleId = 'ip-day' | 'ip-week' | 'ip-month' | 'global-day' | 'global-month';

export interface FreeRunLimits {
  ipDay: number;
  ipWeek: number;
  ipMonth: number;
  globalDay: number;
  globalMonth: number;
}

export const DEFAULT_FREE_RUNS: FreeRunLimits = {
  ipDay: 3,
  ipWeek: 10,
  ipMonth: 30,
  globalDay: 30,
  globalMonth: 300,
};

export interface QuotaRule {
  id: QuotaRuleId;
  key: string;
  limit: number;
  ttlSeconds: number;
  /** Epoch milliseconds of the next reset for this window. */
  resetAt: number;
}

export interface QuotaConsumeResult {
  allowed: boolean;
  /** Counter values after the call, in the same order as the rules. */
  counts: number[];
}

export interface QuotaStore {
  /**
   * Atomically checks every window and increments all of them only when every
   * counter is still below its limit.
   */
  consume(rules: QuotaRule[]): Promise<QuotaConsumeResult>;
}

export interface QuotaStatus {
  id: QuotaRuleId;
  limit: number;
  used: number;
  remaining: number;
  resetAt: number;
}

export interface FreeRunQuota {
  allowed: boolean;
  reason?: 'exceeded' | 'unavailable';
  blockedBy?: QuotaRuleId;
  checks: QuotaStatus[];
}

function positiveInteger(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const value = Number(raw.trim());
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export function configuredFreeRunLimits(env: Record<string, string | undefined> = process.env): FreeRunLimits {
  return {
    ipDay: positiveInteger(env.MATHMOVER_ONLINE_DAILY_RUNS, DEFAULT_FREE_RUNS.ipDay),
    ipWeek: positiveInteger(env.MATHMOVER_ONLINE_WEEKLY_RUNS, DEFAULT_FREE_RUNS.ipWeek),
    ipMonth: positiveInteger(env.MATHMOVER_ONLINE_MONTHLY_RUNS, DEFAULT_FREE_RUNS.ipMonth),
    globalDay: positiveInteger(env.MATHMOVER_ONLINE_GLOBAL_DAILY_RUNS, DEFAULT_FREE_RUNS.globalDay),
    globalMonth: positiveInteger(env.MATHMOVER_ONLINE_GLOBAL_MONTHLY_RUNS, DEFAULT_FREE_RUNS.globalMonth),
  };
}

function shiftedTime(now: Date): number {
  return now.getTime() + QUOTA_UTC_OFFSET_MS;
}

/** YYYY-MM-DD of the quota day (UTC+8). */
export function quotaDay(now: Date): string {
  return new Date(shiftedTime(now)).toISOString().slice(0, 10);
}

/** Epoch milliseconds of the next UTC+8 midnight. */
export function quotaResetAt(now: Date): number {
  return (Math.floor(shiftedTime(now) / DAY_MS) + 1) * DAY_MS - QUOTA_UTC_OFFSET_MS;
}

function shiftedDayStart(now: Date): number {
  return Math.floor(shiftedTime(now) / DAY_MS) * DAY_MS;
}

function daysSinceMonday(dayStartShifted: number): number {
  return (new Date(dayStartShifted).getUTCDay() + 6) % 7;
}

/** YYYY-MM-DD of the Monday that starts the natural week (UTC+8). */
export function quotaWeek(now: Date): string {
  const dayStart = shiftedDayStart(now);
  return new Date(dayStart - daysSinceMonday(dayStart) * DAY_MS).toISOString().slice(0, 10);
}

/** Epoch milliseconds of the next Monday 00:00 in UTC+8. */
export function quotaWeekResetAt(now: Date): number {
  const dayStart = shiftedDayStart(now);
  return dayStart - daysSinceMonday(dayStart) * DAY_MS + 7 * DAY_MS - QUOTA_UTC_OFFSET_MS;
}

/** YYYY-MM of the natural month (UTC+8). */
export function quotaMonth(now: Date): string {
  return new Date(shiftedTime(now)).toISOString().slice(0, 7);
}

/** Epoch milliseconds of the first day of next month 00:00 in UTC+8. */
export function quotaMonthResetAt(now: Date): number {
  const shiftedDate = new Date(shiftedTime(now));
  return Date.UTC(shiftedDate.getUTCFullYear(), shiftedDate.getUTCMonth() + 1, 1) - QUOTA_UTC_OFFSET_MS;
}

/**
 * Vercel's own X-Vercel-Forwarded-For survives a Cloudflare proxy; CF-Connecting-IP
 * is the Cloudflare fallback. x-real-ip / x-forwarded-for are last resorts.
 * These headers are only as trustworthy as the deployment's ingress config.
 */
export function clientIpFromHeaders(headers: Headers): string {
  const first = (value: string | null) => value?.split(',')[0]?.trim() ?? '';
  const ip = first(headers.get('x-vercel-forwarded-for'))
    || headers.get('cf-connecting-ip')?.trim()
    || first(headers.get('x-real-ip'))
    || first(headers.get('x-forwarded-for'));
  return (ip || 'unknown').slice(0, 200);
}

/**
 * Per-IP keys carry only a digest; global keys carry no visitor identity.
 * The digest also includes the rule and period, so hashes are not reusable
 * across days, weeks, months or windows.
 */
export function quotaCounterKey(rule: QuotaRuleId, period: string, ip = ''): string {
  const scope = rule.startsWith('ip-')
    ? `:${createHash('sha256').update(`${rule}:${period}\n${ip}`).digest('hex').slice(0, 32)}`
    : '';
  // Vercel connects both environments to one store. Keep production keys stable.
  const namespace = process.env.VERCEL_ENV === 'preview' ? 'preview' : 'online';
  return `mathmover:${namespace}:free-runs:${rule}:${period}${scope}`;
}

export function buildQuotaRules(ip: string, now: Date, limits: FreeRunLimits = configuredFreeRunLimits()): QuotaRule[] {
  const defs: Array<{ id: QuotaRuleId; period: string; limit: number; resetAt: number }> = [
    { id: 'ip-day', period: quotaDay(now), limit: limits.ipDay, resetAt: quotaResetAt(now) },
    { id: 'ip-week', period: quotaWeek(now), limit: limits.ipWeek, resetAt: quotaWeekResetAt(now) },
    { id: 'ip-month', period: quotaMonth(now), limit: limits.ipMonth, resetAt: quotaMonthResetAt(now) },
    { id: 'global-day', period: quotaDay(now), limit: limits.globalDay, resetAt: quotaResetAt(now) },
    { id: 'global-month', period: quotaMonth(now), limit: limits.globalMonth, resetAt: quotaMonthResetAt(now) },
  ];
  return defs.map(def => ({
    id: def.id,
    key: quotaCounterKey(def.id, def.period, ip),
    limit: def.limit,
    ttlSeconds: Math.max(1, Math.ceil((def.resetAt - now.getTime()) / 1000)),
    resetAt: def.resetAt,
  }));
}

/**
 * Upstash Redis REST: POST the command as a JSON array to the database URL.
 * The Lua script checks all windows first and only then increments each of
 * them, so rejected attempts leave every counter untouched.
 */
const CONSUME_SCRIPT = `
local allowed = 1
for i = 1, #KEYS do
  local used = tonumber(redis.call('GET', KEYS[i]) or '0')
  if used >= tonumber(ARGV[i]) then allowed = 0 end
end
if allowed == 1 then
  for i = 1, #KEYS do
    local nextValue = redis.call('INCR', KEYS[i])
    if nextValue == 1 then redis.call('EXPIRE', KEYS[i], ARGV[i + #KEYS]) end
  end
end
local result = {allowed}
for i = 1, #KEYS do result[#result + 1] = tonumber(redis.call('GET', KEYS[i]) or '0') end
return result
`.trim();

export function createUpstashQuotaStore(baseUrl: string, token: string, fetchImpl: typeof fetch = fetch): QuotaStore {
  const endpoint = baseUrl.replace(/\/+$/, '');
  return {
    async consume(rules) {
      if (!rules.length) throw new Error('配额规则为空。');
      const command = [
        'EVAL', CONSUME_SCRIPT, String(rules.length),
        ...rules.map(rule => rule.key), ...rules.map(rule => String(rule.limit)), ...rules.map(rule => String(rule.ttlSeconds)),
      ];
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`配额存储返回 HTTP ${response.status}`);
      const payload = await response.json() as { result?: unknown; error?: unknown } | null;
      const result = payload?.result;
      if (!Array.isArray(result) || result.length !== rules.length + 1) throw new Error('配额存储返回了无效的结果。');
      const allowed = Number(result[0]) === 1;
      const counts = result.slice(1).map(Number);
      if (counts.some(count => !Number.isInteger(count) || count < 0)) throw new Error('配额存储返回了无效的计数。');
      return { allowed, counts };
    },
  };
}

/** Standard Upstash names first, then the names used by the Vercel KV integration. */
export function quotaStoreFromEnv(env: Record<string, string | undefined> = process.env, fetchImpl: typeof fetch = fetch): QuotaStore | null {
  const pairs = [
    [env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN],
    [env.KV_REST_API_URL, env.KV_REST_API_TOKEN],
  ];
  for (const [rawUrl, rawToken] of pairs) {
    const url = rawUrl?.trim(); const token = rawToken?.trim();
    if (url && token) return createUpstashQuotaStore(url, token, fetchImpl);
  }
  return null;
}

export interface ConsumeFreeRunOptions {
  ip: string;
  now?: Date;
  limits?: FreeRunLimits;
  /** Omit to read Upstash settings from the environment; null forces "unavailable". */
  store?: QuotaStore | null;
}

/**
 * Counts one free run before it starts. Fails closed when the shared counter is
 * unavailable so a misconfiguration never exposes unlimited free generation.
 */
export async function consumeFreeRun(options: ConsumeFreeRunOptions): Promise<FreeRunQuota> {
  const now = options.now ?? new Date();
  const limits = options.limits ?? configuredFreeRunLimits();
  const rules = buildQuotaRules(options.ip, now, limits);
  const store = options.store === undefined ? quotaStoreFromEnv() : options.store;
  const zeroed = () => rules.map(rule => ({ id: rule.id, limit: rule.limit, used: 0, remaining: 0, resetAt: rule.resetAt }));
  if (!store) {
    console.error('在线免费体验配额存储未配置（UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN），默认模型生成已拒绝。');
    return { allowed: false, reason: 'unavailable', checks: zeroed() };
  }
  try {
    const { allowed, counts } = await store.consume(rules);
    const checks: QuotaStatus[] = rules.map((rule, index) => ({
      id: rule.id, limit: rule.limit, used: counts[index], remaining: Math.max(0, rule.limit - counts[index]), resetAt: rule.resetAt,
    }));
    const blockedBy = allowed ? undefined : checks.find(check => check.used >= check.limit)?.id;
    return { allowed, reason: allowed ? undefined : 'exceeded', blockedBy, checks };
  } catch (error) {
    console.error('在线免费体验配额计数失败：', error instanceof Error ? error.message : error);
    return { allowed: false, reason: 'unavailable', checks: zeroed() };
  }
}

export function freeRunQuotaMessage(quota: FreeRunQuota): string {
  if (quota.reason === 'unavailable') return '免费体验配额服务暂时不可用，请稍后再试，或在模型设置里使用自己的模型。';
  const blocked = quota.blockedBy ?? 'ip-day';
  const limit = quota.checks.find(check => check.id === blocked)?.limit ?? 0;
  switch (blocked) {
    case 'ip-week': return `本周免费体验次数已用完（每个 IP 每周 ${limit} 次，北京时间周一 0 点重置），请下周再来，或在模型设置里使用自己的模型。`;
    case 'ip-month': return `本月免费体验次数已用完（每个 IP 每月 ${limit} 次，北京时间每月 1 日 0 点重置），请下月再来，或在模型设置里使用自己的模型。`;
    case 'global-day': return '今日全站免费体验名额已用完，请明天再来，或在模型设置里使用自己的模型。';
    case 'global-month': return '本月全站免费体验名额已用完，请下月再来，或在模型设置里使用自己的模型。';
    default: return `今日免费体验次数已用完（每个 IP 每天 ${limit} 次，北京时间 0 点重置），请明天再来，或在模型设置里使用自己的模型。`;
  }
}
