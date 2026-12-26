import fs from 'node:fs';
import path from 'node:path';
import { openCodePaths } from '../../../packages/agent-runtime/src/opencode-environment.ts';

// Resolve through Node: Next's Node 20 types predate node:sqlite. The desktop
// runtime and the daemon both use Node 24.
const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as unknown as {
  DatabaseSync: new (file: string, options: { readOnly: true }) => {
    prepare(sql: string): { get(...values: string[]): { directory?: unknown } | undefined };
    close(): void;
  };
};

/** `run -s` can create a missing session in v2. Resume only an existing session
 * for this courseware in our private v2 DB. On first launch after an upgrade,
 * the route rebuilds context from saved chat instead of migrating a user's DB. */
export async function prepareOpenCodeSession(options: {
  sessionId?: string; dataDirectory: string; directory: string;
}): Promise<string | undefined> {
  const { sessionId, directory } = options;
  if (!sessionId || !/^ses_[a-zA-Z0-9_-]+$/.test(sessionId)) return undefined;
  const database = path.join(openCodePaths(options.dataDirectory).data, 'opencode.db');
  if (!fs.existsSync(database)) return undefined;
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_v2'").get()) return undefined;
    const row = db.prepare('SELECT directory FROM session_v2 WHERE id=? AND parent_id IS NULL').get(sessionId);
    const normalize = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
    return typeof row?.directory === 'string' && normalize(row.directory) === normalize(directory) ? sessionId : undefined;
  } finally { db.close(); }
}
