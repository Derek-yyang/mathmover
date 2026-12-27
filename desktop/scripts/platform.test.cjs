const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { macPath } = require('../src/platform.cjs');
const { verifyRuntimeAssets } = require('./runtime-assets.cjs');

test('桌面包包含 Agent 路由和外部 CLI 的 MCP 入口，并排除旧二进制与插件', (t) => {
  const root = path.resolve('mock-resources');
  const files = new Set([
    'next/server.js', 'next/.next-desktop/server/app/api/agent/route.js', 'app/ggb_commands.json',
    'app/packages/daemon/src/cli.mjs', 'app/packages/daemon/src/mcp-stdio.ts',
    'app/packages/daemon/mcp/dsh-mathmover.patch.yml', 'node/node', 'node/node.exe',
  ].map(file => path.join(root, file)));
  t.mock.method(fs, 'existsSync', file => files.has(file));
  t.mock.method(fs, 'statSync', file => files.has(file) ? { size: 100, isFile: () => true } : undefined);
  verifyRuntimeAssets(root);
  for (const file of ['bin/opencode', 'bin/opencode.exe', 'bin/opencode-config', 'next/node_modules/@opencode-ai/plugin']) {
    const old = path.join(root, file);
    files.add(old);
    assert.throws(() => verifyRuntimeAssets(root), /残留旧运行时/);
    files.delete(old);
  }
  files.delete(path.join(root, 'app/packages/daemon/src/mcp-stdio.ts'));
  assert.throws(() => verifyRuntimeAssets(root), /mcp-stdio/);
});

test('Finder PATH 保留登录 shell 的 Agent 路径，同时让脚本使用随包 Node', () => {
  const value = macPath({ nodeDir: '/Applications/MathMover.app/Contents/Resources/node',
    shellPath: '/Users/test/.nvm/versions/node/v24/bin:/opt/homebrew/bin:/usr/bin',
    inheritedPath: '/usr/bin:/bin', home: '/Users/test' });
  const dirs = value.split(':');
  assert.equal(dirs[0], '/Applications/MathMover.app/Contents/Resources/node');
  assert(dirs.includes('/Users/test/.nvm/versions/node/v24/bin'));
  assert(dirs.includes('/Users/test/.local/bin'));
  assert(dirs.includes('/opt/homebrew/bin'));
  assert.equal(dirs.filter(dir => dir === '/usr/bin').length, 1);
  assert(!dirs.includes(''), '不能引入空 PATH 段（当前目录）');
});

test('登录 shell 不可用时仍能找到常见的 Agent 安装目录', () => {
  const dirs = macPath({ nodeDir: '/app/node', home: '/Users/test' }).split(':');
  for (const dir of ['/app/node', '/Users/test/.volta/bin', '/usr/local/bin', '/bin']) assert(dirs.includes(dir));
});
