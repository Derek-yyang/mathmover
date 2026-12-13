/**
 * 内置 Agent（OpenCode）的端点配置接口 —— BYOK：端点与密钥由用户自带，
 * 运行时随应用内置（2026-10-18 起那是个自带的 OpenCode，不再是自研循环）。
 *
 * GET：掩码视图（apiFormat / baseUrl / model / apiKeyConfigured / apiKeyTail）——
 * **完整 key 永不回传**（对齐 OpenDesign 的 apiKeyConfigured + 尾 4 位模式）。
 * POST：保存。引导传 verify=true 时，先校验草稿再保存。
 * key 传空仅在同源端点保留；跨源须提供新 key 或显式传 null。
 * 配置落在应用数据目录（byok.json），不进课件备份（备份只打包 DB 及引用资源）。
 */

import { dataDirectory } from '../../../../packages/daemon/src/data-directory.ts';
import { loadByokConfig, maskByokConfig, mergeByokConfig, saveByokConfig, type ByokConfigDraft } from '@/lib/byok-store';
import { probeByokConfig } from '@/lib/byok-probe';
import { readCachedRuntime, updateCachedRuntime } from '@/lib/server/detection-cache';
import { buildByokRuntime, sameByokConnection } from '@/lib/server/byok-runtime';
import { opencode, resolveRuntimeTarget } from '@mathmover/agent-runtime';
import { isSameLocalOrigin } from '@/lib/server/same-origin';
import { isApiFormat } from '../../../../packages/agent-runtime/src/api-format.ts';
import { ByokKeyScopeError } from '@/lib/byok-key-scope';

export async function GET(req: Request): Promise<Response> {
  const origin = req.headers.get('origin');
  if (!isSameLocalOrigin(req.url, origin)) return Response.json({ error: '只接受工作台同源请求' }, { status: 403 });
  return Response.json(maskByokConfig(loadByokConfig(dataDirectory())));
}

export async function POST(req: Request): Promise<Response> {
  const origin = req.headers.get('origin');
  if (!isSameLocalOrigin(req.url, origin)) return Response.json({ error: '只接受工作台同源请求' }, { status: 403 });
  const raw: unknown = await req.json().catch(() => null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return Response.json({ error: '配置必须是 JSON 对象' }, { status: 400 });
  }
  const body = raw as ByokConfigDraft & { verify?: boolean };
  if (body.apiFormat !== undefined && !isApiFormat(body.apiFormat)) {
    return Response.json({ error: '不支持的 API 接口格式' }, { status: 400 });
  }
  if (body.apiKey !== undefined && body.apiKey !== null && typeof body.apiKey !== 'string') {
    return Response.json({ error: 'API 密钥必须是字符串或 null' }, { status: 400 });
  }
  const root = dataDirectory();
  const previous = loadByokConfig(root);
  const draft: ByokConfigDraft = {
    apiFormat: body.apiFormat,
    baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
    apiKey: body.apiKey,
    model: typeof body.model === 'string' ? body.model : undefined,
    reasoningLevels: typeof body.reasoningLevels === 'string' ? body.reasoningLevels : undefined,
  };
  const binaryAvailable = Boolean(resolveRuntimeTarget(opencode));
  let view;
  try {
    if (body.verify === true) {
      if (!binaryAvailable) return Response.json({ error: '内置 Agent 缺失，请重新安装 MathMover 后再试。' }, { status: 503 });
      const candidate = mergeByokConfig(previous, draft);
      const result = await probeByokConfig(candidate, fetch, { signal: req.signal });
      if (req.signal.aborted) return new Response(null, { status: 499 });
      if (!result.ok) return Response.json({ error: result.message, field: result.field }, { status: 422 });
      // A model probe may take several seconds. Do not overwrite a save made
      // from Settings while it was in flight.
      if (JSON.stringify(loadByokConfig(root)) !== JSON.stringify(previous)) {
        return Response.json({ error: '测试期间模型配置已更改，请重新打开引导后再试。' }, { status: 409 });
      }
    }
    view = saveByokConfig(root, draft);
  } catch (error) {
    if (error instanceof ByokKeyScopeError) return Response.json({ error: error.message, field: 'key' }, { status: 400 });
    throw error;
  }
  const config = loadByokConfig(root);
  const runtime = buildByokRuntime(config, binaryAvailable,
    sameByokConnection(previous, config) ? readCachedRuntime('byok')?.models : undefined);
  updateCachedRuntime(runtime);
  // Return canonical runtime metadata together with the masked configuration.
  // No CLI launches or network probes are needed to apply a saved setting.
  return Response.json({ ...view, runtime });
}
