const fs = require('node:fs');
const path = require('node:path');

/** Check the same layout in build/ and in a packaged Electron Resources directory. */
function verifyRuntimeAssets(root) {
  for (const relative of [
    'next/server.js',
    'next/.next-desktop/server/app/api/agent/route.js',
    'app/ggb_commands.json',
    'app/packages/daemon/src/cli.mjs',
    'app/packages/daemon/src/mcp-stdio.ts',
    'app/packages/daemon/mcp/dsh-mathmover.patch.yml',
    process.platform === 'win32' ? 'node/node.exe' : 'node/node',
  ]) {
    const file = path.join(root, relative);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size) throw new Error(`缺少桌面运行时资产：${file}`);
  }
  for (const relative of ['bin/opencode', 'bin/opencode.exe', 'bin/opencode-config', 'next/node_modules/opencode-ai', 'next/node_modules/@opencode-ai/plugin']) {
    if (fs.existsSync(path.join(root, relative))) throw new Error(`桌面包残留旧运行时：${relative}`);
  }
}

module.exports = { verifyRuntimeAssets };
