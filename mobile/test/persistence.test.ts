import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { readWorks, upsertWork, deleteWork, updateWorkTitle } from '../src/lib/store';
import { loadApiKey, saveApiKey } from '../src/lib/secure-key';

const work = { id: 'one', title: '圆', commands: ['A=(1,1)'], updatedAt: 1 };
let databaseId = 0;
const nextDatabase = () => `mathmover-mobile-test-${databaseId++}`;

function stubLocalStorage(values: Record<string, string> = {}) {
  const storage = new Map(Object.entries(values));
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => storage.set(name, value),
    removeItem: (name: string) => storage.delete(name),
  });
  return storage;
}

afterEach(() => vi.unstubAllGlobals());

it('reads legacy keys and scopes newly saved keys to the provider origin', async () => {
  const storage = new Map([['apiKey', 'legacy']]);
  vi.stubGlobal('sessionStorage', {
    getItem: (name: string) => storage.get(name),
    setItem: (name: string, value: string) => storage.set(name, value),
  });
  const base = 'https://provider.example/v1';
  expect(await loadApiKey(base)).toBe('legacy');
  await saveApiKey('saved', base);
  expect(await loadApiKey('https://provider.example/v2')).toBe('saved');
  expect(await loadApiKey('https://different.example/v1')).toBe('');
  expect(await loadApiKey('https://provider.example:9000/v1')).toBe('');
});

it('migrates the former localStorage library only after IndexedDB commits', async () => {
  const storage = stubLocalStorage({ 'mathmover:works': JSON.stringify([work]) });
  const database = nextDatabase();

  expect(await readWorks(database)).toEqual([work]);
  expect(storage.has('mathmover:works')).toBe(false);
  expect(await readWorks(database)).toEqual([work]);
});

it('keeps more than thirty coursewares instead of silently evicting the oldest', async () => {
  stubLocalStorage();
  const database = nextDatabase();
  for (let index = 0; index < 35; index++) {
    await upsertWork({ id: `work-${index}`, title: `课件 ${index}`, commands: [`A=(${index},0)`], updatedAt: index }, database);
  }

  const works = await readWorks(database);
  expect(works).toHaveLength(35);
  expect(works.map(item => item.id)).toContain('work-0');
  expect(works[0].id).toBe('work-34');
});

it('renames and deletes only the selected courseware', async () => {
  stubLocalStorage();
  const database = nextDatabase();
  await upsertWork(work, database);
  await upsertWork({ ...work, id: 'two', title: '直线', updatedAt: 2 }, database);

  expect((await updateWorkTitle('one', '新名称', database)).find(item => item.id === 'one')?.title).toBe('新名称');
  expect((await deleteWork('two', database)).map(item => item.id)).toEqual(['one']);
});

it('keeps damaged legacy source data while exposing and extending valid records', async () => {
  const raw = JSON.stringify([work, { commands: null }]);
  const storage = stubLocalStorage({ 'mathmover:works': raw });
  const database = nextDatabase();

  expect(await readWorks(database)).toEqual([work]);
  expect(storage.get('mathmover:works')).toBe(raw);
  expect((await upsertWork({ ...work, id: 'two', updatedAt: 2 }, database)).map(item => item.id)).toEqual(['two', 'one']);
  expect(storage.get('mathmover:works')).toBe(raw);
});

it('fails explicitly when IndexedDB is unavailable', async () => {
  stubLocalStorage();
  vi.stubGlobal('indexedDB', undefined);
  await expect(readWorks(nextDatabase())).rejects.toThrow('课件库读取失败');
});
