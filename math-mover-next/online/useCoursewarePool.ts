'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentChatMessage } from '@/components/dashboard/types';
import {
  loadOnlineWorkbench,
  saveOnlineWorkbench,
  type OnlineCoursewarePage,
  type OnlineWorkbenchState,
} from './storage';

export function createPage(id = 'initial'): OnlineCoursewarePage {
  return { id, title: '未命名课件', commands: [], messages: [], updatedAt: Date.now() };
}

const MAX_SNAPSHOT_CHARS = 64 * 1024 * 1024;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Owns the browser-persisted courseware list and the set of live boards.
 * Only the active page and pages with a running turn stay mounted; an idle
 * page is snapshotted and removed, then restored when it becomes active.
 * Full board snapshots are transient. Persisted pages retain commands and
 * chat, so a reload rebuilds the board without manual view state.
 */
export function useCoursewarePool() {
  const [pages, setPages] = useState<OnlineCoursewarePage[]>([]);
  const [active, setActive] = useState('');
  const [storageState, setStorageState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [storageError, setStorageError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [mounted, setMounted] = useState<Set<string>>(() => new Set());
  const activeRef = useRef('');
  const runningRef = useRef(new Set<string>());
  const snapshots = useRef(new Map<string, string>());
  const latestState = useRef<OnlineWorkbenchState | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveChain = useRef(Promise.resolve());

  useEffect(() => { activeRef.current = active; }, [active]);

  const flush = useCallback(() => {
    const state = latestState.current;
    if (!state) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const write = () => saveOnlineWorkbench(state).then(
      () => setStorageError(''),
      error => setStorageError(errorMessage(error)),
    );
    saveChain.current = saveChain.current.then(write, write);
  }, []);

  const retryStorage = useCallback(() => {
    setStorageError('');
    setStorageState('loading');
    setLoadAttempt(previous => previous + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadOnlineWorkbench().then(state => {
      if (cancelled) return;
      const next = state ?? { version: 1 as const, activeId: 'initial', pages: [createPage()] };
      activeRef.current = next.activeId;
      runningRef.current = new Set();
      snapshots.current.clear();
      setPages(next.pages);
      setActive(next.activeId);
      setMounted(new Set([next.activeId]));
      setStorageState('ready');
    }).catch(error => {
      if (cancelled) return;
      // Keep late callbacks from the temporary board away from the saved 'initial' page.
      const fallback = createPage(`temporary-${loadAttempt}`);
      activeRef.current = fallback.id;
      runningRef.current = new Set();
      snapshots.current.clear();
      setPages([fallback]);
      setActive(fallback.id);
      setMounted(new Set([fallback.id]));
      setStorageState('error');
      setStorageError(errorMessage(error));
    });
    return () => { cancelled = true; };
  }, [loadAttempt]);

  useEffect(() => {
    if (storageState !== 'ready' || !pages.length) return;
    latestState.current = { version: 1, activeId: active, pages };
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, 250);
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = null;
    };
  }, [pages, active, storageState, flush]);

  useEffect(() => {
    if (storageState !== 'ready') return;
    const flushWhenHidden = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flushWhenHidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flushWhenHidden);
    };
  }, [storageState, flush]);

  const activate = useCallback((id: string) => {
    activeRef.current = id;
    setMounted(previous => previous.has(id) ? previous : new Set(previous).add(id));
    setActive(id);
  }, []);

  const addPage = useCallback(() => {
    const page = createPage(crypto.randomUUID());
    activeRef.current = page.id;
    setPages(previous => [...previous, page]);
    setMounted(previous => new Set(previous).add(page.id));
    setActive(page.id);
  }, []);

  const rename = useCallback((id: string, title: string) => setPages(previous => previous.map(page =>
    page.id === id ? { ...page, title, updatedAt: Date.now() } : page)), []);
  const updateMessages = useCallback((id: string, update: (messages: AgentChatMessage[]) => AgentChatMessage[]) =>
    setPages(previous => previous.map(page => page.id === id
      ? { ...page, messages: update(page.messages), updatedAt: Date.now() }
      : page)), []);
  const updateCommands = useCallback((id: string, commands: string[]) => {
    snapshots.current.delete(id);
    setPages(previous => previous.map(page => page.id === id
      ? { ...page, commands: [...commands], updatedAt: Date.now() }
      : page));
  }, []);
  const setPageBusy = useCallback((id: string, busy: boolean) => {
    const current = runningRef.current;
    if (busy === current.has(id)) return;
    if (busy) current.add(id);
    else current.delete(id);
  }, []);
  const hibernate = useCallback((id: string, snapshot: string | null) => {
    if (activeRef.current === id || runningRef.current.has(id)) return;
    snapshots.current.delete(id);
    if (snapshot) {
      snapshots.current.set(id, snapshot);
      let size = [...snapshots.current.values()].reduce((total, value) => total + value.length, 0);
      while (size > MAX_SNAPSHOT_CHARS && snapshots.current.size > 1) {
        const oldest = snapshots.current.keys().next().value as string;
        size -= snapshots.current.get(oldest)?.length ?? 0;
        snapshots.current.delete(oldest);
      }
    }
    setMounted(previous => {
      if (!previous.has(id)) return previous;
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
  }, []);
  const consumeSnapshot = useCallback((id: string) => { snapshots.current.delete(id); }, []);
  const snapshotFor = useCallback((id: string) => snapshots.current.get(id) ?? null, []);

  return {
    pages, active, mounted, storageState, storageError,
    activate, addPage, rename, updateMessages, updateCommands,
    setPageBusy, hibernate, snapshotFor,
    consumeSnapshot, retryStorage,
  };
}
