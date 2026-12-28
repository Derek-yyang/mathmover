import { openIndexedDatabase, requestResult, transactionDone } from '@/lib/indexed-db';
import type { AgentChatMessage } from '@/components/dashboard/types';

/**
 * Browser-persisted courseware data. The live GeoGebra snapshot is deliberately
 * excluded, so a reload rebuilds the board from commands while manual view
 * changes remain session-only.
 */
export interface OnlineCoursewarePage {
  id: string;
  title: string;
  commands: string[];
  messages: AgentChatMessage[];
  updatedAt: number;
}

export interface OnlineWorkbenchState {
  version: 1;
  activeId: string;
  pages: OnlineCoursewarePage[];
}

export const ONLINE_WORKBENCH_DATABASE = 'mathmover-online';
const DATABASE_VERSION = 1;
const STATE_KEY = 'workbench';
const connections = new Map<string, Promise<IDBDatabase>>();

function openOnlineDatabase(name: string): Promise<IDBDatabase> {
  const cached = connections.get(name);
  if (cached) return cached;
  const opening = openIndexedDatabase(name, DATABASE_VERSION, database => {
    if (!database.objectStoreNames.contains('state')) database.createObjectStore('state');
  }).catch(error => {
    if (connections.get(name) === opening) connections.delete(name);
    throw error;
  });
  connections.set(name, opening);
  return opening;
}

function isMessage(value: unknown): value is AgentChatMessage {
  if (!value || typeof value !== 'object') return false;
  const message = value as Partial<AgentChatMessage>;
  return typeof message.id === 'string'
    && ['user', 'assistant', 'system'].includes(message.role ?? '')
    && typeof message.content === 'string'
    && Number.isFinite(message.createdAt);
}

function normalizePage(value: unknown, settleInterrupted: boolean): OnlineCoursewarePage | null {
  if (!value || typeof value !== 'object') return null;
  const page = value as Partial<OnlineCoursewarePage>;
  if (typeof page.id !== 'string' || !page.id || typeof page.title !== 'string') return null;
  if (!Array.isArray(page.commands) || page.commands.some(command => typeof command !== 'string')) return null;
  if (!Array.isArray(page.messages) || page.messages.some(message => !isMessage(message))) return null;
  return {
    id: page.id,
    title: page.title,
    commands: [...page.commands],
    messages: settleInterrupted ? page.messages.map(settleInterruptedMessage) : [...page.messages],
    updatedAt: Number.isFinite(page.updatedAt) ? page.updatedAt as number : 0,
  };
}

/** A refresh cannot continue a running WebSocket turn, so never restore it as running. */
function settleInterruptedMessage(message: AgentChatMessage): AgentChatMessage {
  const meta = message.meta;
  if (meta?.status !== 'generating' && meta?.execution?.status !== 'running') return message;
  const endedAt = Date.now();
  return {
    ...message,
    meta: {
      ...meta,
      status: 'error',
      errorMessage: meta.errorMessage ?? '上次生成在页面关闭时中断。',
      execution: meta.execution ? {
        ...meta.execution,
        status: 'error',
        endedAt: meta.execution.endedAt ?? endedAt,
        steps: meta.execution.steps.map(step => step.status === 'running'
          ? { ...step, status: 'unconfirmed', endedAt: step.endedAt ?? endedAt }
          : step),
      } : undefined,
    },
  };
}

function normalizeState(value: unknown, settleInterrupted: boolean): OnlineWorkbenchState | null {
  if (!value || typeof value !== 'object') return null;
  const state = value as Partial<OnlineWorkbenchState>;
  if (state.version !== 1 || typeof state.activeId !== 'string' || !Array.isArray(state.pages) || !state.pages.length) return null;
  const pages = state.pages.map(page => normalizePage(page, settleInterrupted));
  if (pages.some(page => page === null)) return null;
  const normalized = pages as OnlineCoursewarePage[];
  if (new Set(normalized.map(page => page.id)).size !== normalized.length) return null;
  if (!normalized.some(page => page.id === state.activeId)) return null;
  return { version: 1, activeId: state.activeId, pages: normalized };
}

export async function loadOnlineWorkbench(databaseName = ONLINE_WORKBENCH_DATABASE): Promise<OnlineWorkbenchState | null> {
  // One deadline covers opening the database, reading and completing the transaction.
  const opening = openOnlineDatabase(databaseName);
  const timeout = new Error('本地课件读取超时，原记录已保留。');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeout), 8_000);
  });
  try {
    const database = await Promise.race([opening, deadline]);
    const transaction = database.transaction('state', 'readonly');
    const read = requestResult(transaction.objectStore('state').get(STATE_KEY));
    const [value] = await Promise.race([Promise.all([read, transactionDone(transaction)]), deadline]);
    if (value === undefined) return null;
    const state = normalizeState(value, true);
    if (!state) throw new Error('本地课件记录格式无效');
    return state;
  } catch (error) {
    if (connections.get(databaseName) === opening) {
      connections.delete(databaseName);
      // IndexedDB cannot cancel open(). Release a late connection without starting a read.
      void opening.then(database => database.close(), () => {});
    }
    if (error === timeout) throw error;
    throw new Error('本地课件读取失败，原记录已保留。', { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

export async function saveOnlineWorkbench(state: OnlineWorkbenchState, databaseName = ONLINE_WORKBENCH_DATABASE): Promise<void> {
  const normalized = normalizeState(state, false);
  if (!normalized) throw new Error('在线课件记录不合法，未保存');
  try {
    const database = await openOnlineDatabase(databaseName);
    const transaction = database.transaction('state', 'readwrite');
    const done = transactionDone(transaction);
    transaction.objectStore('state').put(normalized, STATE_KEY);
    await done;
  } catch (error) {
    throw new Error('在线课件保存失败，请检查浏览器存储空间', { cause: error });
  }
}
