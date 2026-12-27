/** Local workbench. The built-in Pi agent and external CLIs share an NDJSON
 * response contract and the daemon's per-window and per-courseware identities.
 * Pi uses the daemon's typed HTTP tools in process. External CLIs use MCP stdio.
 */
import fs from 'node:fs';
import path from 'node:path';
import { libraryToken, dataDirectory } from '../../../../packages/daemon/src/data-directory.ts';
import { createHttpBackedTools } from '../../../../packages/daemon/src/tools-http.ts';
import {
  RUNTIMES, runAgent, effectiveReasoningLevels, reasoningDialect, resolveRuntimeTarget,
  resumesSession, buildTranscript, validateImages, resolveModel, resolveEffort, createTitleExtractor,
  type AgentEvent, type TranscriptTurn,
} from '@mathmover/agent-runtime';
import { agentRequestHistory } from '@/lib/agent-request-history';
import { loadByokConfig, isByokRunnable } from '@/lib/byok-store';
import { fetchByokModels } from '@/lib/byok-probe';
import { buildByokRuntime, sameByokConnection } from '@/lib/server/byok-runtime';
import { buildSystemBrief } from '@/lib/server/system-brief';
import { agentTimeouts, composeAgentPrompt } from '@/lib/server/agent-prompt';
import { isSameLocalOrigin } from '@/lib/server/same-origin';
import { readFreshDetectionCache, writeDetectionCache, type DetectedRuntime } from '@/lib/server/detection-cache';
import { constructionPath, ensureConstructionDraft, ensureMcpConfig, workspaceDir } from '@/lib/server/workspace';
import { PiAgentError, runPiAgent } from '@/lib/server/pi-agent';

function findRepoRoot(): string {
  const override = process.env.MATHMOVER_ROOT;
  if (override && fs.existsSync(path.join(override, 'packages', 'daemon'))) return override;
  let dir = process.cwd();
  for (let i = 0; i < 5; i++) {
    if (fs.existsSync(path.join(dir, 'packages', 'daemon', 'src', 'mcp-stdio.ts'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

const REPO_ROOT = findRepoRoot();
const DAEMON_URL = process.env.MATHMOVER_DAEMON_URL ?? 'http://127.0.0.1:8788';
const streamHeaders = {
  'content-type': 'application/x-ndjson; charset=utf-8',
  'cache-control': 'no-store',
  'x-accel-buffering': 'no',
};

// Explicit choices must never silently fall back to another agent.
function findRuntime(id?: string) {
  const wanted = id?.trim();
  return RUNTIMES.find(def => (!wanted || def.id === wanted) && resolveRuntimeTarget(def));
}

function line(e: AgentEvent): string {
  return JSON.stringify(e) + '\n';
}

function failure(message: string, status = 400) {
  return new Response(line({ kind: 'error', message }), { status, headers: streamHeaders });
}

function runBuiltin(req: Request, windowId: string | undefined, coursewareId: string | undefined,
  input: Omit<Parameters<typeof runPiAgent>[0], 'root' | 'tools' | 'signal' | 'onEvent'>) {
  if (req.signal.aborted) return new Response(null, { status: 499 });
  const cancel = new AbortController();
  const signal = AbortSignal.any([req.signal, cancel.signal]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const onEvent = (event: AgentEvent) => {
        if (!signal.aborted) controller.enqueue(encoder.encode(line(event)));
      };
      try {
        await runPiAgent({
          ...input, root: REPO_ROOT, signal, onEvent,
          tools: createHttpBackedTools(DAEMON_URL, { windowId, coursewareId, signal }),
        });
      } catch (error) {
        // Only the shared adapter's classified public errors are safe to stream.
        onEvent(error instanceof PiAgentError
          ? { kind: 'error', message: error.message, code: error.code }
          : { kind: 'error', message: '内置 Agent 未能完成本轮，请检查模型服务和画板连接。' });
      } finally {
        if (!cancel.signal.aborted) controller.close();
      }
    },
    cancel() { cancel.abort(); },
  });
  return new Response(stream, { headers: streamHeaders });
}

export async function POST(req: Request): Promise<Response> {
  const origin = req.headers.get('origin');
  if (!isSameLocalOrigin(req.url, origin)) return Response.json({ error: '只接受工作台同源请求' }, { status: 403 });
  const body = await req.json().catch(() => null) as {
    text?: string;
    sessionId?: string;
    restartFromHistory?: boolean;
    runtimeId?: string;
    model?: string;
    reasoningEffort?: string;
    windowId?: string;
    coursewareId?: string;
    history?: TranscriptTurn[];
    images?: unknown;
  } | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || [body.text, body.runtimeId, body.sessionId].some(v => v !== undefined && typeof v !== 'string')) {
    return failure('请求格式无效');
  }
  const invalidId = (v: unknown) => v !== undefined && (typeof v !== 'string' || (v !== '' && !/^[a-zA-Z0-9_-]{1,100}$/.test(v)));
  if (invalidId(body.windowId)) return failure('窗口 ID 无效');
  if (invalidId(body.coursewareId)) return failure('课件 ID 无效');
  if (body.windowId) {
    try {
      const health = await fetch(`${DAEMON_URL}/api/health`, {
        headers: { 'x-mathmover-window': body.windowId, 'x-mathmover-token': libraryToken() },
        signal: AbortSignal.any([req.signal, AbortSignal.timeout(5000)]),
      });
      if (!health.ok || !(await health.json()).canvasConnected) throw new Error('window unavailable');
    } catch {
      if (req.signal.aborted) return new Response(null, { status: 499 });
      return failure('当前窗口的画板尚未连接，请稍后重试；没有启动 Agent。', 503);
    }
  }

  const prompt = (body.text ?? '').trim();
  const checked = validateImages(body.images);
  if (checked.error) return failure(`图片不合规：${checked.error}`);
  if (!prompt && !checked.images.length) return failure('内容为空');
  const coursewareKey = body.coursewareId?.trim() || undefined;
  const effort = typeof body.reasoningEffort === 'string' && body.reasoningEffort.trim()
    ? body.reasoningEffort.trim().slice(0, 32) : undefined;

  if (body.runtimeId === 'byok') {
    const config = loadByokConfig(dataDirectory());
    if (!isByokRunnable(config)) return failure('内置 Agent 尚未配置：请在设置里填写 API 端点与模型。');
    const selected = typeof body.model === 'string' ? body.model.trim() : '';
    const model = selected && selected !== 'default' ? selected : config.model;
    const { apiFormat, apiKey, baseUrl, reasoningLevels } = config;
    const allowed = reasoningDialect(apiFormat) ? effectiveReasoningLevels(reasoningLevels) : [];
    // Older courseware may still carry a native session ID. The retained chat is
    // authoritative for Pi even in that case, including the prefix before an edit.
    return runBuiltin(req, body.windowId, coursewareKey, {
      provider: { apiFormat, apiKey, baseUrl, model }, text: prompt,
      reasoningEffort: effort && allowed.includes(effort) ? effort : undefined,
      history: agentRequestHistory(body, true), images: checked.images,
    });
  }

  const def = findRuntime(body.runtimeId);
  if (!def) {
    const wanted = body.runtimeId?.trim();
    return failure(wanted
      ? `你选的 agent（${wanted}）当前不可用：要么没安装，要么起不来。请在面板里换一个已安装的，或先安装该 CLI。（不会自动降级到别的 agent）`
      : '本机没有可用的 agent CLI。请安装 Claude Code / Codex / dsh 其一，或在设置里配置内置 Agent。', 503);
  }
  let model: string | undefined;
  if (typeof body.model === 'string' && body.model.trim()) {
    const resolved = resolveModel(def.id, body.model);
    if (!resolved.ok) return failure(resolved.reason);
    model = resolved.model;
  }
  if (effort) {
    const resolved = resolveEffort(def.id, model ?? 'default', effort);
    if (!resolved.ok) return failure(resolved.reason);
  }
  const sandbox = workspaceDir(coursewareKey);
  ensureConstructionDraft(coursewareKey);
  const resumeSessionId = body.sessionId || undefined;
  const priorTurns = agentRequestHistory(body, def.recomposesHistory === true && !resumesSession(def));
  const transcript = priorTurns.length ? buildTranscript(priorTurns) : '';
  const composedPrompt = composeAgentPrompt({
    brief: resumeSessionId ? '' : buildSystemBrief(REPO_ROOT),
    firstTurn: priorTurns.length === 0 && !body.sessionId,
    transcript, draftPath: constructionPath(coursewareKey), text: prompt,
  });

  // CLI startup may produce events before the response stream exists.
  const queued: AgentEvent[] = [];
  let sink: (e: AgentEvent) => void = (e) => queued.push(e);
  const handle = runAgent({
    def, prompt: composedPrompt, cwd: sandbox,
    mcpConfigPath: ensureMcpConfig(REPO_ROOT, DAEMON_URL),
    resumeSessionId, images: checked.images, model, reasoningEffort: effort,
    env: {
      MATHMOVER_WINDOW_ID: body.windowId ?? '',
      MATHMOVER_COURSEWARE_ID: coursewareKey ?? '',
    },
    ...agentTimeouts(def),
    onEvent: e => sink(e),
  });
  if (!handle.proc) {
    const first = queued.find(e => e.kind === 'error');
    return failure(first?.kind === 'error' ? first.message : `启动 ${def.displayName} 被拒绝`);
  }

  const encoder = new TextEncoder();
  const titleExtractor = createTitleExtractor();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (e: AgentEvent) => {
        try { controller.enqueue(encoder.encode(line(e))); } catch { /* Already closed. */ }
      };
      const send = (e: AgentEvent) => {
        for (const out of titleExtractor.push(e)) write(out);
      };
      for (const e of queued.splice(0)) send(e);
      sink = send;
      const finish = () => {
        for (const out of titleExtractor.flush()) write(out);
        try { controller.close(); } catch { /* Already closed. */ }
      };
      handle.done.then(finish, finish);
    },
    cancel() {
      try { handle.cancel(); } catch { /* Already exited. */ }
    },
  });
  return new Response(stream, { headers: streamHeaders });
}

/** 健康检查：有哪些 agent 可用 + 画布是否连着。 */
export async function GET(req: Request): Promise<Response> {
  const { detectRuntimes, listAgentModels } = await import('@mathmover/agent-runtime');
  const fresh = new URL(req.url).searchParams.has('fresh');
  // 保存配置时同步更新缓存中的内置 Agent；手动刷新才重跑完整检测。
  let runtimes = fresh ? null : readFreshDetectionCache();
  if (!runtimes) {
    // 清单发现与探测**并行**发：两边都含 CLI 冷启动（秒级），串行会让墙钟翻倍
    // （实测 14s → 并行后≈单阶段）。探失败不影响运行时本身可用——只是没得选。
    const listingPromises = new Map(RUNTIMES.map((def) => [def.id,
      listAgentModels(def, resolveRuntimeTarget(def) ?? def.executable).catch(() => null)]));
    // 内置位的模型清单也**同时**发：它是一次对端点的网络请求（超时 8s），
    // 串在 CLI 冷启动后面会白等一轮（实测整条 GET 因此从 ~4s 涨到 ~11s）。
    const byokRaw = loadByokConfig(dataDirectory());
    const byokModelsPromise = isByokRunnable(byokRaw)
      ? fetchByokModels(byokRaw!, fetch, { allPages: false }).catch(() => null)
      : Promise.resolve(null);
    const runs = await detectRuntimes();
    const detected: DetectedRuntime[] = await Promise.all(runs.map(async (d) => {
      let models: { list: Array<{ id: string; label: string }>; source: string } | undefined;
      if (d.usable) {
        const listing = await listingPromises.get(d.def.id);
        if (listing) models = { list: listing.models, source: listing.source };
      }
      return {
        id: d.def.id,
        name: d.def.displayName,
        version: d.version,
        usable: d.usable,
        versionWarning: d.versionWarning,
        authStatus: d.authStatus,
        authMessage: d.authMessage,
        canAttachImages: d.def.imageDelivery != null,
        models,
      };
    }));
    const listed = await byokModelsPromise;
    // A save can finish while the CLI/network probes are pending. Build from the
    // latest config, and discard a catalog fetched with obsolete credentials.
    const currentByok = loadByokConfig(dataDirectory());
    const models = sameByokConnection(byokRaw, currentByok) && listed?.ok && listed.models?.length
      ? { list: listed.models, source: 'live' }
      : undefined;
    detected.push(buildByokRuntime(currentByok, models));
    writeDetectionCache(detected);
    runtimes = detected;
  }

  let canvasConnected = false;
  try {
    const h = await fetch(`${DAEMON_URL}/api/health`).then((r) => r.json());
    canvasConnected = Boolean((h as { canvasConnected?: boolean }).canvasConnected);
  } catch {
    /* daemon 未启动 */
  }

  return Response.json({
    ok: true,
    daemon: DAEMON_URL,
    canvasConnected,
    runtimes,
    activeRuntime: RUNTIMES[0].id,
  });
}
