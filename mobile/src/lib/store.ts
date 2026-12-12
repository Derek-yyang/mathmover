import { openIndexedDatabase, requestResult, transactionDone } from '@/lib/indexed-db';

export interface WorkItem {
  id: string;
  title: string;
  commands: string[];
  updatedAt: number;
  thumbnail?: string;
}

export type ModelProtocol =
  | 'openai-responses'
  | 'openai-completions'
  | 'anthropic'
  | 'google';

export interface SettingsValue {
  protocol: ModelProtocol;
  baseURL: string;
  model: string;
  apiKey: string;
}

const DEFAULT_PROTOCOL: ModelProtocol = 'openai-completions';
export const STORAGE_PROTOCOL = 'mathmover:protocol';
export const STORAGE_BASE = 'mathmover:baseURL';
export const STORAGE_MODEL = 'mathmover:model';

/** Old localStorage keys are read once, then migrated into IndexedDB. */
const WORKS_KEY = 'mathmover:works';
const LAST_KEY = 'mathmover:last';
const MIGRATION_KEY = 'legacy-migration';
export const MOBILE_WORKS_DATABASE = 'mathmover-mobile';
const DATABASE_VERSION = 1;
const connections = new Map<string, Promise<IDBDatabase>>();

export function readProtocol(): ModelProtocol {
  const raw = localStorage.getItem(STORAGE_PROTOCOL);
  return raw === 'openai-responses' ||
    raw === 'openai-completions' ||
    raw === 'anthropic' ||
    raw === 'google'
    ? raw
    : DEFAULT_PROTOCOL;
}

export function newId() {
  return crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function normalizeWork(value: unknown): WorkItem | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<WorkItem>;
  if (typeof item.id !== 'string' || !item.id) return null;
  if (!Array.isArray(item.commands) || item.commands.some(command => typeof command !== 'string')) return null;
  return {
    id: item.id,
    title: typeof item.title === 'string' ? item.title : '未命名课件',
    commands: [...item.commands],
    updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt as number : 0,
    ...(typeof item.thumbnail === 'string' ? { thumbnail: item.thumbnail } : {}),
  };
}

function openWorksDatabase(name: string): Promise<IDBDatabase> {
  const cached = connections.get(name);
  if (cached) return cached;
  const opening = openIndexedDatabase(name, DATABASE_VERSION, database => {
    if (!database.objectStoreNames.contains('works')) database.createObjectStore('works', { keyPath: 'id' });
    if (!database.objectStoreNames.contains('meta')) database.createObjectStore('meta');
  }).catch(error => {
    connections.delete(name);
    throw error;
  });
  connections.set(name, opening);
  return opening;
}

function sortWorks(works: WorkItem[]): WorkItem[] {
  return works.sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
}

/** Move the former localStorage library into IndexedDB without dropping damaged source data. */
async function migrateLegacyWorks(database: IDBDatabase): Promise<void> {
  let rawWorks: string | null = null;
  let rawLast: string | null = null;
  try {
    rawWorks = localStorage.getItem(WORKS_KEY);
    rawLast = localStorage.getItem(LAST_KEY);
  } catch {
    return;
  }

  const markerTransaction = database.transaction('meta', 'readonly');
  const markerDone = transactionDone(markerTransaction);
  const marker = await requestResult(markerTransaction.objectStore('meta').get(MIGRATION_KEY));
  await markerDone;
  if (marker) return;

  let status: 'empty' | 'complete' | 'partial' | 'blocked' = 'empty';
  const migrated: WorkItem[] = [];
  if (rawWorks !== null) {
    try {
      const parsed = JSON.parse(rawWorks) as unknown;
      if (!Array.isArray(parsed)) throw new Error('课件列表格式错误');
      for (const value of parsed) {
        const work = normalizeWork(value);
        if (work) migrated.push(work);
        else status = 'partial';
      }
      if (status === 'empty') status = 'complete';
    } catch {
      status = 'blocked';
      migrated.length = 0;
    }
  } else if (rawLast !== null) {
    try {
      const legacy = JSON.parse(rawLast) as { commands?: unknown; updatedAt?: unknown } | null;
      if (!legacy || !Array.isArray(legacy.commands) || !legacy.commands.length
        || legacy.commands.some(command => typeof command !== 'string')) {
        throw new Error('旧课件格式错误');
      }
      migrated.push({
        id: newId(),
        title: '上次的图形',
        commands: [...legacy.commands],
        updatedAt: Number.isFinite(legacy.updatedAt) ? legacy.updatedAt as number : Date.now(),
      });
      status = 'complete';
    } catch {
      status = 'blocked';
    }
  }

  const transaction = database.transaction(['works', 'meta'], 'readwrite');
  const done = transactionDone(transaction);
  for (const work of migrated) transaction.objectStore('works').put(work);
  transaction.objectStore('meta').put(status, MIGRATION_KEY);
  await done;

  // Damaged source data stays in localStorage for recovery. Valid data is removed only
  // after the IndexedDB transaction committed, so a failed migration cannot lose work.
  if (status === 'complete') {
    try {
      localStorage.removeItem(WORKS_KEY);
      localStorage.removeItem(LAST_KEY);
    } catch {
      // The marker prevents duplicate imports; leaving the old keys is harmless.
    }
  }
}

async function listWorks(database: IDBDatabase): Promise<WorkItem[]> {
  const transaction = database.transaction('works', 'readonly');
  const done = transactionDone(transaction);
  const values = await requestResult(transaction.objectStore('works').getAll());
  await done;
  return sortWorks(values.map(normalizeWork).filter((work): work is WorkItem => work !== null));
}

export async function readWorks(databaseName = MOBILE_WORKS_DATABASE): Promise<WorkItem[]> {
  try {
    const database = await openWorksDatabase(databaseName);
    await migrateLegacyWorks(database);
    return await listWorks(database);
  } catch (error) {
    throw new Error('课件库读取失败，请检查设备存储后重试', { cause: error });
  }
}

export async function upsertWork(work: WorkItem, databaseName = MOBILE_WORKS_DATABASE): Promise<WorkItem[]> {
  const normalized = normalizeWork(work);
  if (!normalized) throw new Error('课件数据不合法，未保存');
  try {
    const database = await openWorksDatabase(databaseName);
    await migrateLegacyWorks(database);
    const transaction = database.transaction('works', 'readwrite');
    const done = transactionDone(transaction);
    transaction.objectStore('works').put(normalized);
    await done;
    return await listWorks(database);
  } catch (error) {
    throw new Error('无法保存课件，请检查设备存储空间', { cause: error });
  }
}

export async function updateWorkTitle(id: string, title: string, databaseName = MOBILE_WORKS_DATABASE): Promise<WorkItem[]> {
  try {
    const database = await openWorksDatabase(databaseName);
    await migrateLegacyWorks(database);
    const transaction = database.transaction('works', 'readwrite');
    const done = transactionDone(transaction);
    const store = transaction.objectStore('works');
    const current = normalizeWork(await requestResult(store.get(id)));
    if (!current) {
      transaction.abort();
      await done.catch(() => undefined);
      throw new Error('课件不存在或已损坏');
    }
    store.put({ ...current, title });
    await done;
    return await listWorks(database);
  } catch (error) {
    if (error instanceof Error && error.message === '课件不存在或已损坏') throw error;
    throw new Error('无法保存课件，请检查设备存储空间', { cause: error });
  }
}

export async function deleteWork(id: string, databaseName = MOBILE_WORKS_DATABASE): Promise<WorkItem[]> {
  try {
    const database = await openWorksDatabase(databaseName);
    await migrateLegacyWorks(database);
    const transaction = database.transaction('works', 'readwrite');
    const done = transactionDone(transaction);
    transaction.objectStore('works').delete(id);
    await done;
    return await listWorks(database);
  } catch (error) {
    throw new Error('无法保存课件，请检查设备存储空间', { cause: error });
  }
}

export function timeAgo(timestamp: number) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '时间未知';
  const diff = Math.max(0, Date.now() - timestamp);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}
