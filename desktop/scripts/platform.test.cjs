const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { opencodeBinary, stageOpenCode, macPath } = require('../src/platform.cjs');

test('OpenCode 按系统与 CPU 选择，禁止把 Intel 二进制装入 Apple 芯片包', () => {
  assert.equal(opencodeBinary('darwin', 'arm64'), path.normalize('@opencode/cli-darwin-arm64/bin/opencode'));
  assert.equal(opencodeBinary('win32', 'x64'), path.normalize('@opencode/cli-windows-x64/bin/opencode.exe'));
  assert.equal(opencodeBinary('linux', 'x64'), path.normalize('@opencode/cli-linux-x64/bin/opencode'));
});

test('桌面只收一份原生 CLI，拒绝 Next 夹带的另一份', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-stage-opencode-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const modules = path.join(root, 'node_modules');
  const build = path.join(root, 'build');
  const source = path.join(modules, opencodeBinary(process.platform, process.arch));
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, 'v2');
  const dest = stageOpenCode(modules, build);
  assert.deepEqual(fs.readdirSync(path.join(build, 'bin')), [path.basename(source)]);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'v2');
  fs.mkdirSync(path.join(build, 'next'));
  fs.copyFileSync(source, path.join(build, 'next', path.basename(source)));
  assert.throws(() => stageOpenCode(modules, build), /OpenCode 必须只有一份/);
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
