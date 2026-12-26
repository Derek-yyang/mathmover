import fs from 'node:fs';
import path from 'node:path';

export const version = '2.6.7';
export const fileName = process.platform === 'win32' ? 'opencode.exe' : 'opencode';
export const archiveName = 'opencode.bin.gz';
export const manifestName = 'opencode-binary.json';
export const maxBinaryBytes = 320 * 1024 * 1024;
export const maxArchiveBytes = 200 * 1024 * 1024;

// npm ci --ignore-scripts installs the native package, but does not create the CLI shim.
// Never use a user-supplied executable, PATH or a different release as a fallback.
/** @param {string} frontend */
export function bundledBinary(frontend) {
  const system = process.platform === 'win32' ? 'windows' : process.platform;
  const name = `@opencode/cli-${system}-${process.arch}`;
  const directory = path.join(frontend, 'node_modules', name);
  const binary = path.join(directory, 'bin', fileName);
  if (!fs.existsSync(binary)) return undefined;
  const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  if (pkg.name !== name || pkg.version !== version || !fs.statSync(binary).isFile()) {
    throw new Error(`需要内置 ${name}@${version}。`);
  }
  return binary;
}
