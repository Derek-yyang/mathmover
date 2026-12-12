/**
 * 命令白名单（单一事实来源：仓库根 ggb_commands.json）。
 *
 * 输出语义：{ 2d, 3d, attributes, globals } —— 每项是按小写排序后的**规范显示名**列表。
 * （JSON 里已是视图→名字列表；aliases 把旧名映射到规范名。）
 */

import fs from 'node:fs';
import path from 'node:path';
import { createWhitelist, type RawWhitelist, type Whitelist } from './whitelist-content.ts';

export { createWhitelist } from './whitelist-content.ts';
export type { RawWhitelist, Whitelist, WhitelistNames } from './whitelist-content.ts';

let cache: { root: string; value: Whitelist } | null = null;

function loadRaw(rootDir: string): RawWhitelist {
  const file = path.join(rootDir, 'ggb_commands.json');
  return JSON.parse(fs.readFileSync(file, 'utf-8')) as RawWhitelist;
}

export function loadWhitelist(rootDir: string): Whitelist {
  if (cache && cache.root === rootDir) return cache.value;
  const value = createWhitelist(loadRaw(rootDir));
  cache = { root: rootDir, value };
  return value;
}
