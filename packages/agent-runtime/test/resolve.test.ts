/**
 * 可执行解析 —— **命令注入防线**所在的模块。
 *
 * 为什么要这层：npm 全局装出来的是 `.cmd` 包装脚本，Node 的 spawn 无 shell 时
 * 拒绝跑 `.cmd`（EINVAL），开 `shell:true` 又把参数拼进命令行 → 命令注入。
 * 正解是抠出 shim 里真正被调用的入口，改成 `spawn(node, [jsEntry, ...args])`，
 * 参数始终走 argv 数组。
 *
 * 这里锁住三件事：① 能解析出正确入口与 prefixArgs；② **只接受落在 shim 目录内**
 * 的路径（否则 shim 里写个 `C:\Windows\System32\cmd.exe` 就被带跑了）；
 * ③ 未知命令返回 null 而不是瞎猜。
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearResolveCache, resolveRuntimeTarget, resolveSpawnTarget, agentBinEnvKey, codexAppBundleCandidates } from '../src/resolve.ts';

const IS_WIN = process.platform === 'win32';
const dirs: string[] = [];

/** 造一个临时 bin 目录并把它插到 PATH 最前，让 rawWhich 找到我们的 fixture。 */
function fakeBin(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-resolve-test-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    const f = path.join(dir, name);
    fs.writeFileSync(f, body, 'utf-8');
    if (!name.endsWith('.cmd') && !name.endsWith('.bat')) fs.chmodSync(f, 0o755);
  }
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH ?? ''}`;
  clearResolveCache();
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    if (!dir.startsWith(path.join(os.tmpdir(), 'mm-resolve-test-'))) throw new Error('Unsafe cleanup');
    fs.rmSync(dir, { recursive: true, force: true });
  }
  clearResolveCache();
});

describe('resolveSpawnTarget', () => {
  it('未知命令返回 null，不瞎猜', () => {
    expect(resolveSpawnTarget('mm-definitely-not-a-real-cli-xyz')).toBeNull();
  });

  it.runIf(IS_WIN)('.cmd shim 里的 .js 入口 → spawn node + 脚本路径', () => {
    const dir = fakeBin({
      'faketest.cmd': 'node "%dp0%\\faketest.js" %*\r\n',
      'faketest.js': 'console.log(1)\n',
    });
    const target = resolveSpawnTarget('faketest');
    expect(target).not.toBeNull();
    // 关键：command 是 node，脚本路径必须进 prefixArgs —— 丢了它等于 spawn 空 node
    expect(target!.command).toBe(process.execPath);
    expect(target!.prefixArgs).toEqual([path.join(dir, 'faketest.js')]);
    expect(target!.label).toBe('faketest');
  });

  it.runIf(IS_WIN)('.cmd shim 里的 .exe 入口 → 直接 spawn 该 exe', () => {
    const dir = fakeBin({
      'fakeexe.cmd': '"%dp0%\\sub\\fakeexe.exe" %*\r\n',
    });
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'fakeexe.exe'), '');
    const target = resolveSpawnTarget('fakeexe');
    expect(target).not.toBeNull();
    expect(target!.command).toBe(path.join(dir, 'sub', 'fakeexe.exe'));
    expect(target!.prefixArgs).toEqual([]);
  });

  it.runIf(IS_WIN)('拒绝 shim 目录之外的路径（防 shim 被拿来带跑系统命令）', () => {
    // shim 里写了个 shim 目录之外的绝对路径——不许被采纳
    fakeBin({
      'evil.cmd': '"C:\\Windows\\System32\\cmd.exe" %*\r\n',
    });
    const target = resolveSpawnTarget('evil');
    expect(target).not.toBeNull();
    // 兜底：只能用 .cmd 本身，绝不能把外来路径塞进 command
    expect(target!.command.toLowerCase()).not.toContain('cmd.exe');
    expect(target!.prefixArgs).toEqual([]);
  });

  it.runIf(IS_WIN)('shim 指向不存在的文件时不采纳', () => {
    fakeBin({
      'ghost.cmd': '"%dp0%\\missing.js" %*\r\n',
    });
    const target = resolveSpawnTarget('ghost');
    expect(target).not.toBeNull();
    expect(target!.prefixArgs).toEqual([]); // 没解析出 js 入口
  });
});

describe('resolveRuntimeTarget — fallbackBins 分叉兼容（对齐 OpenDesign）', () => {
  it.runIf(IS_WIN)('主名不在 PATH → 试兜底名（如 openclaude）', () => {
    fakeBin({
      'fallbackcli.cmd': 'node "%dp0%\\fallbackcli.js" %*\r\n',
      'fallbackcli.js': 'console.log(1)\n',
    });
    const target = resolveRuntimeTarget({ executable: 'mm-not-here-abc', fallbackBins: ['fallbackcli'] });
    expect(target).not.toBeNull();
    expect(target!.label).toBe('fallbackcli');
  });

  it.runIf(IS_WIN)('主名在 → 主名优先，兜底不越位', () => {
    fakeBin({
      'primarycli.cmd': 'node "%dp0%\\primarycli.js" %*\r\n',
      'primarycli.js': 'console.log(1)\n',
      'fallbackcli.cmd': 'node "%dp0%\\fallbackcli.js" %*\r\n',
      'fallbackcli.js': 'console.log(1)\n',
    });
    const target = resolveRuntimeTarget({ executable: 'primarycli', fallbackBins: ['fallbackcli'] });
    expect(target!.label).toBe('primarycli');
  });

  it('都没有 → null，不瞎猜', () => {
    expect(resolveRuntimeTarget({ executable: 'mm-not-here-abc', fallbackBins: ['mm-not-here-def'] })).toBeNull();
    expect(resolveRuntimeTarget({ executable: 'mm-not-here-abc' })).toBeNull();
  });
});

describe('resolveRuntimeTarget — *_BIN 显式覆盖（对齐 OpenDesign 的 AGENT_BIN_ENV_KEYS）', () => {
  const saved: Record<string, string | undefined> = {};
  const setEnv = (key: string, value: string | undefined) => {
    if (!(key in saved)) saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    clearResolveCache();
  };
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) setEnv(key, value);
    for (const key of Object.keys(saved)) delete saved[key];
    clearResolveCache();
  });

  it('键名映射：claude-code/codex/dsh/opencode → CLAUDE_/CODEX_/DSH_/OPENCODE_BIN', () => {
    expect(agentBinEnvKey('claude-code')).toBe('CLAUDE_BIN');
    expect(agentBinEnvKey('codex')).toBe('CODEX_BIN');
    expect(agentBinEnvKey('dsh')).toBe('DSH_BIN');
    expect(agentBinEnvKey('opencode')).toBe('OPENCODE_BIN');
    expect(agentBinEnvKey('unknown')).toBeNull();
    expect(codexAppBundleCandidates()).toEqual([]);   // Windows 无 app bundle 形态
  });

  it('覆盖优先于 PATH；指向 .cmd 时照常解析 shim 入口', () => {
    const dir = fakeBin({
      'ovrcli.cmd': 'node "%dp0%\\ovrcli.js" %*\r\n',
      'ovrcli.js': 'console.log(1)\n',
    });
    setEnv('CLAUDE_BIN', path.join(dir, 'ovrcli.cmd'));
    const target = resolveRuntimeTarget({ id: 'claude-code', executable: 'mm-not-here-abc' });
    expect(target).not.toBeNull();
    expect(target!.command).toBe(process.execPath);
    expect(target!.prefixArgs).toEqual([path.join(dir, 'ovrcli.js')]);
  });

  it('覆盖指错：如实不可用，绝不静默回退 PATH（用户明示的选择坏了要暴露）', () => {
    fakeBin({ 'pathcli.cmd': 'node "%dp0%\\pathcli.js" %*\r\n', 'pathcli.js': 'console.log(1)\n' });
    setEnv('CLAUDE_BIN', path.join(os.tmpdir(), 'mm-no-such-bin-xyz'));
    expect(resolveRuntimeTarget({ id: 'claude-code', executable: 'pathcli' })).toBeNull();
  });

  it('OPENCODE_BIN 覆盖优先于内置 v2 平台包', () => {
    const dir = fakeBin({ 'opencode-override.exe': '' });
    const override = path.join(dir, 'opencode-override.exe');
    setEnv('OPENCODE_BIN', override);
    const target = resolveRuntimeTarget({ id: 'opencode', executable: 'opencode' });
    expect(target?.command).toBe(override);
  });
});

describe('resolveRuntimeTarget — 自带二进制（opencode 作为依赖装进 node_modules）', () => {
  const cwd = process.cwd();
  afterEach(() => { process.chdir(cwd); clearResolveCache(); });

  /** 造一棵假的 node_modules 树并 chdir 进去（解析是从 cwd 向上找）。 */
  function fakeTree(packages: Record<string, string[]>): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-resolve-test-bundled-'));
    dirs.push(root);
    const modules = path.join(root, 'node_modules');
    for (const [name, files] of Object.entries(packages)) {
      for (const rel of files) {
        const f = path.join(modules, name, rel);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, '');
      }
    }
    process.chdir(root);
    clearResolveCache();
    return root;
  }

  const system = IS_WIN ? 'windows' : process.platform;
  const v2Package = `@opencode/cli-${system}-${process.arch}`;
  const binaryName = process.platform === 'win32' ? 'opencode.exe' : 'opencode';

  it('命中平台包里的二进制（不经 PATH）', () => {
    const root = fakeTree({ [v2Package]: [path.join('bin', binaryName)] });
    const target = resolveRuntimeTarget({ id: 'opencode', executable: 'mm-not-here-abc', fallbackBins: ['mm-not-here-def'] });
    expect(target).not.toBeNull();
    expect(target!.command).toBe(path.join(root, 'node_modules', v2Package, 'bin', binaryName));
    expect(target!.prefixArgs).toEqual([]);
  });

  it('从仓库根目录也能找到独立安装的前端二进制', () => {
    const root = fakeTree({});
    const frontend = path.join(root, 'math-mover-next');
    const binary = path.join(frontend, 'node_modules', v2Package, 'bin', binaryName);
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(path.join(frontend, 'package.json'), '{}');
    fs.writeFileSync(binary, '');
    expect(resolveRuntimeTarget({ id: 'opencode', executable: 'opencode' })?.command).toBe(binary);
  });

  it('忽略 v1 包、错误架构及 PATH 上的同名命令', () => {
    fakeTree({
      'opencode-ai': [path.join('bin', binaryName)],
      [`opencode-${system}-${process.arch}`]: [path.join('bin', binaryName)],
      [`@opencode/cli-${system}-wrongarch`]: [path.join('bin', binaryName)],
    });
    fakeBin({ [binaryName]: '' });
    const target = resolveRuntimeTarget({ id: 'opencode', executable: 'opencode' });
    expect(target).toBeNull();
  });

  it('忽略 v1 baseline 包，即使它与 v2 包并存', () => {
    const root = fakeTree({
      'opencode-windows-x64-baseline': [path.join('bin', 'opencode.exe')],
      [v2Package]: [path.join('bin', binaryName)],
    });
    const target = resolveRuntimeTarget({ id: 'opencode', executable: 'mm-not-here-abc', fallbackBins: ['mm-not-here-def'] });
    expect(target!.command).toBe(path.join(root, 'node_modules', v2Package, 'bin', binaryName));
  });

  it('只有别的 runtime 才走 PATH：这三条 CLI 不受影响', () => {
    fakeTree({ [v2Package]: [path.join('bin', binaryName)] });
    // 树里有 opencode，但 claude-code 的解析不该去看它
    expect(resolveRuntimeTarget({ id: 'claude-code', executable: 'mm-not-here-abc', fallbackBins: ['mm-not-here-def'] })).toBeNull();
  });
});
