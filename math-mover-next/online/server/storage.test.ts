import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { loadOnlineWorkbench, saveOnlineWorkbench, type OnlineWorkbenchState } from '../storage';
import { openIndexedDatabase, requestResult, transactionDone } from '@/lib/indexed-db';

let databaseId = 0;
const nextDatabase = () => `mathmover-online-test-${databaseId++}`;

const state = (): OnlineWorkbenchState => ({
  version: 1,
  activeId: 'page-2',
  pages: [
    { id: 'page-1', title: '圆', commands: ['A=(0,0)'], messages: [], updatedAt: 1 },
    {
      id: 'page-2',
      title: '动点',
      commands: ['P=(1,1)'],
      messages: [{
        id: 'message-1',
        role: 'assistant',
        content: '正在构造',
        createdAt: 2,
        meta: { status: 'generating', execution: { status: 'running', startedAt: 2, steps: [{ id: 'step', name: 'ggb_apply', status: 'running' }] } },
      }],
      updatedAt: 2,
    },
  ],
});

it('returns no state for a first visit', async () => {
  await expect(loadOnlineWorkbench(nextDatabase())).resolves.toBeNull();
});

it('persists pages, commands, messages and the active page', async () => {
  const database = nextDatabase();
  await saveOnlineWorkbench(state(), database);
  const loaded = await loadOnlineWorkbench(database);
  expect(loaded?.activeId).toBe('page-2');
  expect(loaded?.pages.map(page => page.title)).toEqual(['圆', '动点']);
  expect(loaded?.pages[1].commands).toEqual(['P=(1,1)']);
  expect(loaded?.pages[1].messages[0].content).toBe('正在构造');
});

it('settles an interrupted generation instead of restoring it as running', async () => {
  const database = nextDatabase();
  await saveOnlineWorkbench(state(), database);
  const message = (await loadOnlineWorkbench(database))?.pages[1].messages[0];
  expect(message?.meta?.status).toBe('error');
  expect(message?.meta?.execution?.status).toBe('error');
  expect(message?.meta?.execution?.steps[0].status).toBe('unconfirmed');
  expect(message?.meta?.errorMessage).toContain('中断');
});

it('rejects malformed state before writing it', async () => {
  const database = nextDatabase();
  await expect(saveOnlineWorkbench({ ...state(), activeId: 'missing' }, database)).rejects.toThrow('不合法');
  await expect(loadOnlineWorkbench(database)).resolves.toBeNull();
});

it.each(['open', 'read'])('keeps existing pages and allows a fresh retry after a stalled %s', async phase => {
  const name = nextDatabase();
  const db = await openIndexedDatabase(name, 1, database => database.createObjectStore('state'));
  const tx = db.transaction('state', 'readwrite');
  const original = state();
  tx.objectStore('state').put(original, 'workbench');
  await transactionDone(tx);
  const request = {} as IDBOpenDBRequest;
  const open = vi.spyOn(indexedDB, 'open').mockReturnValueOnce(request);
  const close = vi.fn();
  const transaction = vi.fn(() => ({ objectStore: () => ({ get: () => ({}) }) }));
  const finishOpen = () => {
    Object.assign(request, { result: { close, transaction } });
    request.onsuccess!(new Event('success'));
  };
  vi.useFakeTimers();
  try {
    const assertion = expect(loadOnlineWorkbench(name)).rejects.toThrow('读取超时');
    await vi.advanceTimersByTimeAsync(6000);
    if (phase === 'read') finishOpen();
    await vi.advanceTimersByTimeAsync(2000);
    await assertion;
    vi.useRealTimers();
    const restored = await loadOnlineWorkbench(name);
    expect(open).toHaveBeenCalledTimes(2);
    expect(restored?.pages.map(page => page.title)).toEqual(['圆', '动点']);
    if (phase === 'open') finishOpen();
    const stored = await requestResult(db.transaction('state').objectStore('state').get('workbench'));
    expect(stored).toEqual(original);
    expect(close).toHaveBeenCalledOnce();
    expect(transaction).toHaveBeenCalledTimes(phase === 'open' ? 0 : 1);
  } finally {
    open.mockRestore();
    db.close();
    vi.useRealTimers();
  }
});
