import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { archiveName, fileName, manifestName, maxBinaryBytes, version } from '../scripts/opencode.mjs';
import { packOpenCode } from '../scripts/pack-opencode.mjs';
import { createOnlineBinary } from './binary';

const contents = Buffer.from('a small test executable');
let root: string;
let runtime: string;
let temp: string;
let resolve: ReturnType<typeof createOnlineBinary>;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'mathmover-binary-test-'));
  runtime = path.join(root, 'online/runtime');
  temp = path.join(root, 'tmp');
  await fs.mkdir(runtime, { recursive: true });
  await fs.mkdir(temp);
  resolve = createOnlineBinary(root, temp, false);
});

afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

async function fixture(overrides = {}) {
  await fs.writeFile(path.join(runtime, archiveName), gzipSync(contents));
  await fs.writeFile(path.join(runtime, manifestName), JSON.stringify({
    version, platform: process.platform, arch: process.arch, fileName, uncompressedBytes: contents.length,
    sha256: createHash('sha256').update(contents).digest('hex'), ...overrides,
  }));
}

describe('online OpenCode binary', () => {
  it('packs only gzip and metadata, then shares one verified private executable across requests', async () => {
    const binary = path.join(root, fileName);
    await fs.writeFile(binary, contents);
    await packOpenCode(binary, runtime);
    expect((await fs.readdir(runtime)).sort()).toEqual([archiveName, manifestName].sort());
    const paths = await Promise.all(Array.from({ length: 8 }, () => resolve()));
    expect(new Set(paths).size).toBe(1);
    expect(await fs.readdir(temp)).toHaveLength(1);
    expect(await fs.readFile(paths[0])).toEqual(contents);
    expect(path.basename(paths[0])).toBe(fileName);
    if (process.platform !== 'win32') {
      expect((await fs.stat(paths[0])).mode & 0o777).toBe(0o700);
      expect((await fs.stat(path.dirname(paths[0]))).mode & 0o777).toBe(0o700);
    }
    expect(await resolve()).toBe(paths[0]);
  });

  it('recovers from a modified or evicted executable without accumulating extra copies', async () => {
    await fixture();
    const first = await resolve();
    await fs.writeFile(first, Buffer.alloc(contents.length));
    await fs.utimes(first, 1, 1);
    const second = await resolve();
    expect(await fs.readFile(second)).toEqual(contents);
    await fs.unlink(second);
    expect(await fs.readFile(await resolve())).toEqual(contents);
    expect(await fs.readdir(temp)).toHaveLength(1);
  });

  it.each([
    [{ uncompressedBytes: contents.length - 1 }, '超出清单大小'],
    [{ uncompressedBytes: contents.length + 1 }, '摘要校验失败'],
    [{ sha256: '0'.repeat(64) }, '摘要校验失败'],
    [{ fileName: '../opencode' }, '清单无效'],
    [{ version: '2.6.8' }, '清单无效'],
    [{ arch: 'wrong' }, '清单无效'],
    [{ uncompressedBytes: maxBinaryBytes + 1 }, '清单无效'],
  ] as const)('rejects %j and cleans up before retry', async (overrides, message) => {
    await fixture(overrides);
    await expect(resolve()).rejects.toThrow(message);
    expect(await fs.readdir(temp)).toHaveLength(0);
    await fixture();
    expect(await fs.readFile(await resolve())).toEqual(contents);
  });

  it('rejects invalid gzip without publishing partial output', async () => {
    await fixture();
    await fs.writeFile(path.join(runtime, archiveName), 'not gzip');
    await expect(resolve()).rejects.toThrow();
    expect(await fs.readdir(temp)).toHaveLength(0);
  });

  it('only permits the pinned local platform package in development with no archive', async () => {
    const name = `@opencode/cli-${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;
    const folder = path.join(root, 'node_modules', name);
    const local = path.join(folder, 'bin', fileName);
    await fs.mkdir(path.dirname(local), { recursive: true });
    await fs.writeFile(local, contents);
    const dev = createOnlineBinary(path.join(root, 'online'), temp, true);
    await fs.writeFile(path.join(folder, 'package.json'), JSON.stringify({ name, version: '2.6.6' }));
    await expect(dev()).rejects.toThrow('需要内置');
    await fs.writeFile(path.join(folder, 'package.json'), JSON.stringify({ name, version }));
    expect(await dev()).toBe(local);
    await expect(resolve()).rejects.toThrow('二进制缺失');
    await fixture({ sha256: '0'.repeat(64) });
    await expect(dev()).rejects.toThrow('摘要校验失败');
  });
});
