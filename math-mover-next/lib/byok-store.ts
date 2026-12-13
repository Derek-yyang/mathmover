/**
 * 内置 Agent（OpenCode）的端点配置仓 —— **应用数据目录**（对齐 OpenDesign 的
 * 密钥模型：key 交给本机应用保管，界面只回显掩码）。
 *
 * 形态（桌面化前置）：配置存 <dataDir>/byok.json，与课件库同属用户的本机资产；
 * 读接口只返回 apiKeyConfigured + apiKeyTail（尾 4 位），**完整 key 永不回传**。
 * 课件备份只打包数据库及其引用资源（courseware-store.createBackup），
 * byok.json 天然不在备份包里——密钥不进备份介质。
 *
 * 2026-10-13 自浏览器 localStorage 迁来（该功能上线不足一天，无存量迁移）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveApiFormat, type ApiFormat } from '../../packages/agent-runtime/src/api-format.ts';
import { resolveByokKey } from './byok-key-scope.ts';

export interface ByokConfig {
  apiFormat: ApiFormat;
  baseUrl: string;
  apiKey: string;
  model: string;
  /**
   * 推理档位清单（用户手填，逗号分隔，如 `low,high`）。空 = 不提供档位。
   *
   * 为什么是手填：档位是各家 provider 私有的，端点上也读不到（`/models` 只给 id）。
   * 我们**不自造**一套通用档位，也不假装知道——用户按自己服务商的文档填，
   * 我们只负责把它变成请求体里的 `reasoning_effort`（通道见 opencode-config.ts）。
   */
  reasoningLevels: string;
}

/** 读接口的掩码形状——不含 key 本体。 */
export interface ByokConfigView {
  apiFormat: ApiFormat;
  baseUrl: string;
  model: string;
  reasoningLevels: string;
  apiKeyConfigured: boolean;
  apiKeyTail: string;
}

const FILE = 'byok.json';
export type ByokConfigDraft = Omit<Partial<ByokConfig>, 'apiKey'> & { apiKey?: string | null };

export function loadByokConfig(root: string): ByokConfig | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, FILE), 'utf-8')) as Partial<ByokConfig>;
    return {
      apiFormat: resolveApiFormat(raw.apiFormat),
      baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
      apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
      model: typeof raw.model === 'string' ? raw.model : '',
      reasoningLevels: typeof raw.reasoningLevels === 'string' ? raw.reasoningLevels : '',
    };
  } catch {
    return null;
  }
}

export function maskByokConfig(config: ByokConfig | null): ByokConfigView {
  return {
    apiFormat: resolveApiFormat(config?.apiFormat),
    baseUrl: config?.baseUrl ?? '',
    model: config?.model ?? '',
    reasoningLevels: config?.reasoningLevels ?? '',
    apiKeyConfigured: !!config?.apiKey,
    apiKeyTail: config?.apiKey ? config.apiKey.slice(-4) : '',
  };
}

/**
 * 合成待保存的配置（同样用于验证草稿；key 语义三态）：
 *   - 非空字符串 → 覆盖
 *   - 空串 / 不传  → 仅同源端点保留原 key；跨源必须填写新 key 或显式清除
 *   - null        → **清除**（换人用/测试还原）
 */
export function mergeByokConfig(prev: ByokConfig | null, next: ByokConfigDraft): ByokConfig {
  const baseUrl = typeof next.baseUrl === 'string' ? next.baseUrl.trim() : (prev?.baseUrl ?? '');
  return {
    apiFormat: resolveApiFormat(next.apiFormat === undefined ? prev?.apiFormat : next.apiFormat),
    baseUrl,
    apiKey: resolveByokKey(baseUrl, next.apiKey, prev),
    model: typeof next.model === 'string' ? next.model.trim() : (prev?.model ?? ''),
    reasoningLevels: typeof next.reasoningLevels === 'string' ? next.reasoningLevels.trim() : (prev?.reasoningLevels ?? ''),
  };
}

/** 整体替换配置文件，返回掩码视图。 */
export function saveByokConfig(root: string, next: ByokConfigDraft): ByokConfigView {
  const merged = mergeByokConfig(loadByokConfig(root), next);
  const target = path.join(root, FILE);
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(merged), { encoding: 'utf-8', flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(temp, target);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* Keep the original write error. */ }
    throw error;
  }
  return maskByokConfig(merged);
}

/** BYOK 是否可用：端点像 URL 且模型非空（key 可空——本地端点不需要）。 */
export function isByokRunnable(config: ByokConfig | null): config is ByokConfig {
  return !!config && /^https?:\/\//i.test(config.baseUrl.trim()) && !!config.model.trim();
}
