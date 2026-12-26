import fs from 'node:fs';
import path from 'node:path';
import { archiveName, manifestName } from './opencode.mjs';

const serverDirectory = path.resolve(import.meta.dirname, '../.next/server');
const frontendRoot = path.resolve(import.meta.dirname, '../..');
const wsRoot = path.resolve(import.meta.dirname, '../node_modules/ws');
const wsFiles = fs.existsSync(wsRoot)
  ? fs.readdirSync(wsRoot, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
  : [];
const ignored = [
  '/.next/cache/', '/.next/dev/', '/.next/standalone/',
  '/.next-desktop/', '/site/.next/', '/site/out/',
  '/public/vendor/', '/online/public/vendor/',
  '/node_modules/@opencode/',
];

const tracePaths = fs.readdirSync(serverDirectory, { recursive: true })
  .filter((name) => `${name}`.endsWith('.nft.json'))
  .map((name) => path.join(serverDirectory, `${name}`));
let before = 0;
let after = 0;
for (const tracePath of tracePaths) {
  const trace = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
  const pageDirectory = path.dirname(tracePath);
  const runRoute = tracePath.endsWith(path.join('app', 'api', 'run', 'route.js.nft.json'));
  if (runRoute) {
    const existing = new Set(trace.files.map(file => path.resolve(pageDirectory, file)));
    const binaryFiles = [archiveName, manifestName].map(file => path.resolve(import.meta.dirname, '../runtime', file));
    for (const file of binaryFiles) {
      if (!fs.statSync(file).isFile()) throw new Error(`Missing online runtime file: ${file}`);
    }
    for (const file of [...wsFiles, ...binaryFiles]) {
      if (!existing.has(file)) trace.files.push(path.relative(pageDirectory, file).replaceAll(path.sep, '/'));
    }
  }
  // Next may list the same input with both separator styles on Windows.
  const unique = [...new Set(trace.files.map(file => path.relative(pageDirectory, path.resolve(pageDirectory, file)).replaceAll('\\', '/')))];
  const files = unique.filter((relative) => {
    const absolute = path.resolve(pageDirectory, relative);
    if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) return false;
    const normalized = `/${path.relative(frontendRoot, absolute).replaceAll(path.sep, '/')}`;
    if (/\/\.?opencode2?(?:\.exe)?$/i.test(normalized)) return false;
    if (!runRoute && [archiveName, manifestName].includes(path.basename(absolute))) return false;
    if (ignored.some((prefix) => normalized.includes(prefix))) return false;
    if (normalized.endsWith('.map')) return false;
    if (normalized.includes('/node_modules/') &&
        (normalized.endsWith('.ts') || normalized.endsWith('.tsx') ||
         normalized.endsWith('.d.ts') || normalized.endsWith('.md') ||
         normalized.includes('/test/') || normalized.includes('/tests/') ||
         normalized.includes('/fixtures/') || normalized.includes('/examples/'))) return false;
    return true;
  });
  if (runRoute) {
    if (files.filter(file => path.basename(file) === archiveName).length !== 1) throw new Error('Expected exactly one OpenCode archive');
    const bytes = files.reduce((size, file) => size + fs.statSync(path.resolve(pageDirectory, file)).size, 0);
    console.log(`Online function trace: ${(bytes / 1048576).toFixed(1)} MiB`);
    if (bytes > 250 * 1024 * 1024) throw new Error('Online function trace exceeds 250 MiB');
  }
  before += trace.files.length;
  after += files.length;
  fs.writeFileSync(tracePath, JSON.stringify({ ...trace, files }));
}
console.log(`Pruned ${tracePaths.length} traces from ${before} to ${after} files.`);
