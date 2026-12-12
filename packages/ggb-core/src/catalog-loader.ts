import fs from 'node:fs';
import path from 'node:path';
import { createCatalog, type Catalog, type RawCatalog } from './catalog.ts';

let cached: { root: string; value: Catalog } | null = null;

/** Read and index the repository command catalog. Browser hosts use `createCatalog` instead. */
export function loadCatalog(rootDir: string): Catalog {
  if (cached && cached.root === rootDir) return cached.value;
  const raw = JSON.parse(fs.readFileSync(path.join(rootDir, 'ggb_commands.json'), 'utf-8')) as RawCatalog;
  const value = createCatalog(raw);
  cached = { root: rootDir, value };
  return value;
}
