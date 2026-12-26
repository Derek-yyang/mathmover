import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { archiveName, bundledBinary, fileName, manifestName, maxArchiveBytes, maxBinaryBytes, version } from '../scripts/opencode.mjs';

async function readManifest(directory: string) {
  const data = JSON.parse(await fs.readFile(path.join(directory, manifestName), 'utf8'));
  if (data?.version !== version || data.platform !== process.platform || data.arch !== process.arch ||
      data.fileName !== fileName || !Number.isSafeInteger(data.uncompressedBytes) ||
      data.uncompressedBytes <= 0 || data.uncompressedBytes > maxBinaryBytes ||
      typeof data.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(data.sha256)) {
    throw new Error('OpenCode 二进制清单无效或平台不匹配。');
  }
  return data as { uncompressedBytes: number; sha256: string };
}

async function unpack(directory: string, temp: string) {
  const manifest = await readManifest(directory);
  const archive = path.join(directory, archiveName);
  const stats = await fs.stat(archive);
  if (!stats.isFile() || !stats.size || stats.size > maxArchiveBytes) throw new Error('OpenCode 压缩包大小无效。');

  // Never trust a pre-existing name in /tmp. No path is published until verification succeeds.
  const privateDir = await fs.mkdtemp(path.join(temp, 'mathmover-opencode-'));
  const executable = path.join(privateDir, fileName);
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    await pipeline(createReadStream(archive), createGunzip(), new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > manifest.uncompressedBytes) return callback(new Error('OpenCode 解压数据超出清单大小。'));
        hash.update(chunk);
        callback(null, chunk);
      },
    }), createWriteStream(executable, { flags: 'wx', mode: 0o600 }));
    if (bytes !== manifest.uncompressedBytes || hash.digest('hex') !== manifest.sha256) {
      throw new Error('OpenCode 解压二进制摘要校验失败。');
    }
    await fs.chmod(executable, 0o700);
    return { executable, fingerprint: await fingerprint(executable) };
  } catch (error) {
    await fs.rm(privateDir, { recursive: true, force: true });
    throw error;
  }
}

// Do not re-hash ~270 MB on every warm request. Recreate on deletion, replacement or modification.
async function fingerprint(executable: string) {
  const stat = await fs.lstat(executable, { bigint: true });
  if (!stat.isFile()) throw new Error('OpenCode 缓存文件无效。');
  return `${stat.ino}:${stat.size}:${stat.mode}:${stat.ctimeNs}:${stat.mtimeNs}`;
}

export function createOnlineBinary(cwd: string, temp: string, allowLocal: boolean) {
  let cached: Awaited<ReturnType<typeof unpack>> | undefined;
  let pending: Promise<string> | undefined;
  async function resolve() {
    if (cached) {
      if (await fingerprint(cached.executable).catch(() => null) === cached.fingerprint) return cached.executable;
      // Release the old copy before writing another one in limited serverless scratch space.
      await fs.rm(path.dirname(cached.executable), { recursive: true, force: true });
      cached = undefined;
    }
    for (const relative of ['runtime', 'online/runtime', 'math-mover-next/online/runtime']) {
      const directory = path.resolve(cwd, relative);
      if (existsSync(path.join(directory, archiveName)) || existsSync(path.join(directory, manifestName))) {
        cached = await unpack(directory, temp);
        return cached.executable;
      }
    }
    if (allowLocal) {
      const binary = bundledBinary(path.join(cwd, 'math-mover-next')) ?? bundledBinary(cwd) ?? bundledBinary(path.dirname(cwd));
      if (binary) return binary;
    }
    throw new Error('云端 OpenCode 二进制缺失，请重新构建部署。');
  }
  return async function onlineBinary(): Promise<string> {
    // Share only the immutable CLI, never a run's workspace, environment or data.
    pending ??= resolve().finally(() => { pending = undefined; });
    return pending;
  };
}

export const onlineBinary = createOnlineBinary(process.cwd(), os.tmpdir(), process.env.NODE_ENV !== 'production');
