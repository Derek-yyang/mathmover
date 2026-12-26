import { expect, it, vi } from 'vitest';
import {
  DEFAULT_FREE_RUNS, buildQuotaRules, clientIpFromHeaders, configuredFreeRunLimits, consumeFreeRun,
  createUpstashQuotaStore, freeRunQuotaMessage, quotaCounterKey, quotaDay, quotaMonth, quotaMonthResetAt,
  quotaResetAt, quotaStoreFromEnv, quotaWeek, quotaWeekResetAt,
  type FreeRunLimits, type QuotaRule, type QuotaStore,
} from './quota';

const LIMITS: FreeRunLimits = { ipDay: 3, ipWeek: 10, ipMonth: 30, globalDay: 30, globalMonth: 300 };

function memoryStore() {
  const counts = new Map<string, number>();
  const calls: QuotaRule[][] = [];
  return {
    counts,
    calls,
    store: {
      async consume(rules) {
        calls.push(rules.map(rule => ({ ...rule })));
        const current = rules.map(rule => counts.get(rule.key) ?? 0);
        if (rules.some((rule, index) => current[index] >= rule.limit)) return { allowed: false, counts: current };
        const next = current.map(count => count + 1);
        rules.forEach((rule, index) => counts.set(rule.key, next[index]));
        return { allowed: true, counts: next };
      },
    } satisfies QuotaStore,
  };
}

const at = (iso: string) => new Date(iso);
const decisionFor = (store: QuotaStore, ip: string, iso: string, limits: FreeRunLimits = LIMITS) =>
  consumeFreeRun({ ip, now: at(iso), limits, store });

it('defaults to per-IP 3/10/30 and global 30/300, all overridable', () => {
  expect(DEFAULT_FREE_RUNS).toEqual({ ipDay: 3, ipWeek: 10, ipMonth: 30, globalDay: 30, globalMonth: 300 });
  expect(configuredFreeRunLimits({})).toEqual(DEFAULT_FREE_RUNS);
  expect(configuredFreeRunLimits({
    MATHMOVER_ONLINE_DAILY_RUNS: '4',
    MATHMOVER_ONLINE_WEEKLY_RUNS: '12',
    MATHMOVER_ONLINE_MONTHLY_RUNS: '40',
    MATHMOVER_ONLINE_GLOBAL_DAILY_RUNS: '60',
    MATHMOVER_ONLINE_GLOBAL_MONTHLY_RUNS: '500',
  })).toEqual({ ipDay: 4, ipWeek: 12, ipMonth: 40, globalDay: 60, globalMonth: 500 });
  expect(configuredFreeRunLimits({
    MATHMOVER_ONLINE_DAILY_RUNS: '0',
    MATHMOVER_ONLINE_WEEKLY_RUNS: 'abc',
    MATHMOVER_ONLINE_MONTHLY_RUNS: '-1',
    MATHMOVER_ONLINE_GLOBAL_DAILY_RUNS: '1.5',
    MATHMOVER_ONLINE_GLOBAL_MONTHLY_RUNS: ' ',
  })).toEqual(DEFAULT_FREE_RUNS);
});

it('resets the daily window at midnight in UTC+8', () => {
  const before = at('2026-12-22T15:59:59.500Z'); // 23:59:59.5 in UTC+8
  expect(quotaDay(before)).toBe('2026-12-22');
  expect(quotaResetAt(before)).toBe(Date.parse('2026-12-22T16:00:00.000Z'));
  const after = at('2026-12-22T16:00:00.000Z'); // 00:00 in UTC+8
  expect(quotaDay(after)).toBe('2026-12-23');
  expect(quotaResetAt(after)).toBe(Date.parse('2026-12-23T16:00:00.000Z'));
});

it('uses natural weeks starting Monday 00:00 in UTC+8', () => {
  const monday = at('2026-12-21T04:00:00.000Z');
  expect(quotaWeek(monday)).toBe('2026-12-21');
  expect(quotaWeekResetAt(monday)).toBe(Date.parse('2026-12-27T16:00:00.000Z'));
  const sundayEnd = at('2026-12-27T15:59:59.500Z'); // Sunday 23:59:59.5 in UTC+8
  expect(quotaWeek(sundayEnd)).toBe('2026-12-21');
  expect(quotaWeekResetAt(sundayEnd) - sundayEnd.getTime()).toBe(500);
  const nextMonday = at('2026-12-27T16:00:00.000Z'); // Monday 00:00 in UTC+8
  expect(quotaWeek(nextMonday)).toBe('2026-12-28');
  expect(quotaWeekResetAt(nextMonday)).toBe(Date.parse('2027-01-03T16:00:00.000Z'));
});

it('uses natural months in UTC+8', () => {
  const last = at('2026-12-31T15:59:59.500Z');
  expect(quotaMonth(last)).toBe('2026-12');
  expect(quotaMonthResetAt(last)).toBe(Date.parse('2026-12-31T16:00:00.000Z'));
  const newYear = at('2026-12-31T16:00:00.000Z');
  expect(quotaMonth(newYear)).toBe('2027-01');
  expect(quotaMonthResetAt(newYear)).toBe(Date.parse('2027-01-31T16:00:00.000Z'));
});

it('derives the visitor IP from platform headers in priority order', () => {
  expect(clientIpFromHeaders(new Headers({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }))).toBe('203.0.113.9');
  expect(clientIpFromHeaders(new Headers({ 'x-real-ip': '203.0.113.8', 'x-forwarded-for': '203.0.113.9' }))).toBe('203.0.113.8');
  expect(clientIpFromHeaders(new Headers({ 'cf-connecting-ip': '203.0.113.7', 'x-real-ip': '203.0.113.8' }))).toBe('203.0.113.7');
  expect(clientIpFromHeaders(new Headers({ 'x-vercel-forwarded-for': '203.0.113.6', 'cf-connecting-ip': '203.0.113.7' }))).toBe('203.0.113.6');
  expect(clientIpFromHeaders(new Headers({ 'x-vercel-forwarded-for': '203.0.113.6, 10.0.0.1' }))).toBe('203.0.113.6');
  expect(clientIpFromHeaders(new Headers())).toBe('unknown');
});

it('hashes the IP into period-scoped counter keys and keeps global keys identity-free', () => {
  const ipKey = quotaCounterKey('ip-day', '2026-12-22', '203.0.113.30');
  expect(ipKey).toContain('ip-day:2026-12-22:');
  expect(ipKey).not.toContain('203.0.113.30');
  expect(quotaCounterKey('ip-day', '2026-12-22', '203.0.113.30')).toBe(ipKey);
  expect(quotaCounterKey('ip-day', '2026-12-22', '203.0.113.31')).not.toBe(ipKey);
  expect(quotaCounterKey('ip-day', '2026-12-23', '203.0.113.30')).not.toBe(ipKey);
  expect(quotaCounterKey('ip-week', '2026-12-21', '203.0.113.30')).not.toBe(ipKey);
  expect(quotaCounterKey('global-day', '2026-12-22')).toBe('mathmover:online:free-runs:global-day:2026-12-22');
});

it('never consumes production counters during Preview runs on the same Redis store', () => {
  try {
    vi.stubEnv('VERCEL_ENV', 'production');
    const rules = () => buildQuotaRules('203.0.113.30', at('2026-12-22T04:00:00.000Z'), LIMITS);
    const production = rules();
    vi.stubEnv('VERCEL_ENV', 'preview');
    const preview = rules();
    expect(preview.every((rule, i) => rule.key === production[i].key.replace('mathmover:online:', 'mathmover:preview:'))).toBe(true);
  } finally { vi.unstubAllEnvs(); }
});

it('builds five windows with the right limits, resets and TTLs', () => {
  const rules = buildQuotaRules('203.0.113.30', at('2026-12-22T04:00:00.000Z'), LIMITS);
  expect(rules.map(rule => rule.id)).toEqual(['ip-day', 'ip-week', 'ip-month', 'global-day', 'global-month']);
  expect(rules.map(rule => rule.limit)).toEqual([3, 10, 30, 30, 300]);
  expect(rules[0].ttlSeconds).toBe(12 * 60 * 60); // 12:00 → 24:00 in UTC+8
  expect(rules[0].resetAt).toBe(Date.parse('2026-12-22T16:00:00.000Z'));
  expect(rules[1].resetAt).toBe(Date.parse('2026-12-27T16:00:00.000Z'));
  expect(rules[2].resetAt).toBe(Date.parse('2026-12-31T16:00:00.000Z'));
  expect(rules[0].key).toBe(quotaCounterKey('ip-day', '2026-12-22', '203.0.113.30'));
  expect(rules[3].key).toBe(quotaCounterKey('global-day', '2026-12-22'));
  expect(rules[4].resetAt).toBe(Date.parse('2026-12-31T16:00:00.000Z'));
});

it('sends one EVAL command that checks all windows and increments them together', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify({ result: [1, 1, 1, 1, 1, 1] }), { status: 200 });
  }) as unknown as typeof fetch;
  const store = createUpstashQuotaStore('https://example.upstash.io/', 'secret-token', fetchImpl);
  const rules = buildQuotaRules('203.0.113.30', at('2026-12-22T04:00:00.000Z'), LIMITS);
  const outcome = await store.consume(rules);
  expect(outcome).toEqual({ allowed: true, counts: [1, 1, 1, 1, 1] });
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe('https://example.upstash.io');
  expect(calls[0].init.method).toBe('POST');
  expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer secret-token');
  const command = JSON.parse(String(calls[0].init.body)) as string[];
  expect(command[0]).toBe('EVAL');
  expect(command[1]).toContain('redis.call');
  expect(command[2]).toBe('5');
  expect(command.slice(3, 8)).toEqual(rules.map(rule => rule.key));
  expect(command.slice(8, 13)).toEqual(rules.map(rule => String(rule.limit)));
  expect(command.slice(13)).toEqual(rules.map(rule => String(rule.ttlSeconds)));
});

it('rejects a malformed or failed Upstash response', async () => {
  const rules = buildQuotaRules('203.0.113.30', at('2026-12-22T04:00:00.000Z'), LIMITS);
  const replying = (body: unknown, status = 200) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const base = 'https://example.upstash.io';
  await expect(createUpstashQuotaStore(base, 't', replying({ error: 'ERR nope' })).consume(rules)).rejects.toThrow();
  await expect(createUpstashQuotaStore(base, 't', replying({ error: 'bad' }, 500)).consume(rules)).rejects.toThrow('HTTP 500');
  await expect(createUpstashQuotaStore(base, 't', replying({ result: [1, 1, 1] })).consume(rules)).rejects.toThrow();
  await expect(createUpstashQuotaStore(base, 't', replying({ result: [1, 1, 'x', 1, 1, 1] })).consume(rules)).rejects.toThrow();
  await expect(createUpstashQuotaStore(base, 't', replying({ result: [0, 3, 10, 30, 30, 300] })).consume(rules))
    .resolves.toEqual({ allowed: false, counts: [3, 10, 30, 30, 300] });
});

it('reads Upstash credentials from either the Upstash or Vercel KV env names', () => {
  expect(quotaStoreFromEnv({})).toBeNull();
  expect(quotaStoreFromEnv({ UPSTASH_REDIS_REST_URL: 'https://example.upstash.io', UPSTASH_REDIS_REST_TOKEN: 't' })).not.toBeNull();
  expect(quotaStoreFromEnv({ KV_REST_API_URL: 'https://example.upstash.io', KV_REST_API_TOKEN: 't' })).not.toBeNull();
});

it('allows three runs per IP per day, then reports the daily window as exhausted', async () => {
  const { store } = memoryStore();
  const now = '2026-12-22T04:00:00.000Z';
  const decisions = [];
  for (let i = 0; i < 4; i++) decisions.push(await decisionFor(store, '203.0.113.10', now));
  expect(decisions.map(decision => decision.allowed)).toEqual([true, true, true, false]);
  expect(decisions[0].checks.map(check => check.id)).toEqual(['ip-day', 'ip-week', 'ip-month', 'global-day', 'global-month']);
  expect(decisions[0].checks.map(check => check.remaining)).toEqual([2, 9, 29, 29, 299]);
  expect(decisions[3].reason).toBe('exceeded');
  expect(decisions[3].blockedBy).toBe('ip-day');
  // The rejected attempt did not change any counter.
  expect(decisions[3].checks.map(check => check.used)).toEqual([3, 3, 3, 3, 3]);
  expect(freeRunQuotaMessage(decisions[3])).toContain('每个 IP 每天 3 次');
});

it('caps the natural week per IP without burning the daily counter when the week is full', async () => {
  const { store } = memoryStore();
  const limits = { ...LIMITS, ipWeek: 4 };
  const tuesday = '2026-12-22T04:00:00.000Z';
  const wednesday = '2026-12-23T04:00:00.000Z';
  for (let i = 0; i < 3; i++) expect((await decisionFor(store, '203.0.113.11', tuesday, limits)).allowed).toBe(true);
  expect((await decisionFor(store, '203.0.113.11', wednesday, limits)).allowed).toBe(true);
  const blocked = await decisionFor(store, '203.0.113.11', wednesday, limits);
  expect(blocked.allowed).toBe(false);
  expect(blocked.blockedBy).toBe('ip-week');
  expect(blocked.checks.find(check => check.id === 'ip-day')?.used).toBe(1);
  expect(freeRunQuotaMessage(blocked)).toContain('每个 IP 每周 4 次');
  expect((await decisionFor(store, '203.0.113.11', '2026-12-28T04:00:00.000Z', limits)).allowed).toBe(true);
});

it('caps the natural month per IP and resets on the first day of the next month', async () => {
  const { store } = memoryStore();
  const limits = { ...LIMITS, ipMonth: 5 };
  for (let i = 0; i < 3; i++) expect((await decisionFor(store, '203.0.113.12', '2026-12-29T04:00:00.000Z', limits)).allowed).toBe(true);
  for (let i = 0; i < 2; i++) expect((await decisionFor(store, '203.0.113.12', '2026-12-30T04:00:00.000Z', limits)).allowed).toBe(true);
  const blocked = await decisionFor(store, '203.0.113.12', '2026-12-30T04:00:00.000Z', limits);
  expect(blocked.blockedBy).toBe('ip-month');
  expect(blocked.checks.find(check => check.id === 'ip-day')?.used).toBe(2);
  expect(freeRunQuotaMessage(blocked)).toContain('每个 IP 每月 5 次');
  expect((await decisionFor(store, '203.0.113.12', '2027-02-01T04:00:00.000Z', limits)).allowed).toBe(true);
});

it('caps free runs globally per day across IPs and resets the next day', async () => {
  const { store } = memoryStore();
  const limits = { ...LIMITS, globalDay: 4 };
  const now = '2026-12-22T04:00:00.000Z';
  for (let i = 0; i < 3; i++) expect((await decisionFor(store, '203.0.113.21', now, limits)).allowed).toBe(true);
  expect((await decisionFor(store, '203.0.113.22', now, limits)).allowed).toBe(true);
  const blocked = await decisionFor(store, '203.0.113.23', now, limits);
  expect(blocked.allowed).toBe(false);
  expect(blocked.blockedBy).toBe('global-day');
  expect(blocked.checks.find(check => check.id === 'ip-day')?.used).toBe(0);
  expect(freeRunQuotaMessage(blocked)).toContain('今日全站免费体验名额已用完');
  expect((await decisionFor(store, '203.0.113.23', '2026-12-23T04:00:00.000Z', limits)).allowed).toBe(true);
});

it('caps free runs globally per month across IPs and days', async () => {
  const { store } = memoryStore();
  const limits = { ...LIMITS, globalMonth: 4 };
  expect((await decisionFor(store, '203.0.113.31', '2026-12-30T04:00:00.000Z', limits)).allowed).toBe(true);
  for (let i = 0; i < 3; i++) expect((await decisionFor(store, '203.0.113.31', '2026-12-31T04:00:00.000Z', limits)).allowed).toBe(true);
  const blocked = await decisionFor(store, '203.0.113.32', '2026-12-31T05:00:00.000Z', limits);
  expect(blocked.blockedBy).toBe('global-month');
  expect(blocked.checks.find(check => check.id === 'ip-day')?.used).toBe(0);
  expect(freeRunQuotaMessage(blocked)).toContain('本月全站免费体验名额已用完');
  expect((await decisionFor(store, '203.0.113.32', '2027-01-01T04:00:00.000Z', limits)).allowed).toBe(true);
});

it('uses the atomic store result so parallel starts cannot exceed the limit', async () => {
  const { store } = memoryStore();
  const decisions = await Promise.all(Array.from({ length: 5 }, () =>
    decisionFor(store, '203.0.113.40', '2026-12-22T04:00:00.000Z')));
  expect(decisions.filter(decision => decision.allowed)).toHaveLength(3);
  expect(decisions.filter(decision => decision.blockedBy === 'ip-day')).toHaveLength(2);
});

it('fails closed when the counter store is missing or errors', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const missing = await consumeFreeRun({ ip: '203.0.113.50', store: null });
    expect(missing.allowed).toBe(false);
    expect(missing.reason).toBe('unavailable');
    expect(missing.checks.every(check => check.remaining === 0)).toBe(true);
    expect(freeRunQuotaMessage(missing)).toContain('配额服务暂时不可用');
    const broken = await consumeFreeRun({
      ip: '203.0.113.50',
      store: { consume: async () => { throw new Error('offline'); } },
    });
    expect(broken.allowed).toBe(false);
    expect(broken.reason).toBe('unavailable');
  } finally {
    logged.mockRestore();
  }
});
