import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { archiveName, fileName, manifestName, maxArchiveBytes, maxBinaryBytes, version } from './opencode.mjs';

/** @param {string} binary @param {string} runtime */
export async function packOpenCode(binary, runtime) {
  const uncompressedBytes = fs.statSync(binary).size;
  if (!uncompressedBytes || uncompressedBytes > maxBinaryBytes) throw new Error('OpenCode 二进制大小无效。');
  const archive = path.join(runtime, archiveName);
  const temporary = `${archive}.partial-${process.pid}`;
  const hash = createHash('sha256');
  try {
    await pipeline(fs.createReadStream(binary), new Transform({
      transform(chunk, _encoding, callback) { hash.update(chunk); callback(null, chunk); },
    }), createGzip(), fs.createWriteStream(temporary));
    const compressedBytes = fs.statSync(temporary).size;
    if (compressedBytes > maxArchiveBytes) throw new Error('OpenCode 压缩包超过函数体积预算。');
    fs.renameSync(temporary, archive);
    fs.writeFileSync(path.join(runtime, manifestName), JSON.stringify({
      version, platform: process.platform, arch: process.arch, fileName, uncompressedBytes, sha256: hash.digest('hex'),
    }));
    console.log(`OpenCode ${version}: ${uncompressedBytes} → ${compressedBytes} bytes`);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
