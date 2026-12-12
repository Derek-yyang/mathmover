import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { loadOnlineWorkbench, saveOnlineWorkbench, type OnlineWorkbenchState } from '../storage';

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
