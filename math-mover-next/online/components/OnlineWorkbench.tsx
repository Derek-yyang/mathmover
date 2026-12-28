'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { PanelLeftClose, PanelLeftOpen, Plus } from 'lucide-react';
import { AgentRuntimeProvider, useAgentRuntimeState } from '@/components/dashboard/AgentRuntimeState';
import AgentChatPanel from '@/components/dashboard/AgentChatPanel';
import CanvasStage from '@/components/dashboard/CanvasStage';
import ControlDeck from '@/components/dashboard/ControlDeck';
import ResizableChatRegion from '@/components/dashboard/ResizableChatRegion';
import type { AgentChatMessage, ChatAttachment, CoursewareExportFormat } from '@/components/dashboard/types';
import type { AgentEvent } from '@mathmover/agent-runtime';
import { useGgbSession } from '@/hooks/useGgbSession';
import { useGgbGraphics } from '@/hooks/useGgbGraphics';
import { attachGgbBridge } from '@/lib/ggb-bridge';
import { prepareAgentImages } from '@/lib/agent-image-payload';
import { finishExecution, retryStatus, updateToolProgress } from '@/lib/agent-progress';
import { agentFailure } from '@/lib/agent-diagnostics';
import type { RawApplyResult } from '@mathmover/ggb-core';
import { appendActivityText, classifyActivityText, recordActivityTool, settleActivity } from '@/lib/agent-activity';
import type { OnlineModelConfig } from '../model-config';
import type { PickableModel } from '@/components/dashboard/ComposerModelPicker';
import OnlineModelSettings from './OnlineModelSettings';
import { recentHistory } from '../history';
import { onlineQuotaNotice } from '../quota-notice';
import type { OnlineCoursewarePage } from '../storage';
import { useCoursewarePool } from '../useCoursewarePool';

function connect() {
  const url = new URL('/api/run', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return new WebSocket(url);
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export default function OnlineWorkbench() {
  return <AgentRuntimeProvider runtimeEndpoint="/api/run"><Workbench /></AgentRuntimeProvider>;
}

function Workbench() {
  const { runtimes } = useAgentRuntimeState();
  const runtime = runtimes.find(value => value.id === 'pi');
  const defaultModelLabel = runtime?.models?.list.find(model => model.id === 'default')?.label ?? '默认模型';
  const {
    pages, active, mounted, storageState, storageError,
    activate, addPage, rename, updateMessages, updateCommands,
    setPageBusy, hibernate, snapshotFor, consumeSnapshot, retryStorage,
  } = useCoursewarePool();
  const [sidebar, setSidebar] = useState(true);
  const [customModel, setCustomModel] = useState<OnlineModelConfig | null>(null);
  const [modelMode, setModelMode] = useState<'default' | 'custom'>('default');
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false);

  if (storageState === 'loading') {
    return <main className="grid h-dvh w-full place-items-center bg-[var(--mm-canvas-shell)] text-sm text-[var(--mm-text-stone-600)]">
      <p role="status">正在读取本地课件…</p>
    </main>;
  }

  return <>
    <div className="flex h-dvh w-full overflow-hidden bg-[var(--mm-canvas-shell)] text-[var(--mm-text-stone-800)]">
      <aside aria-label="课件栏" className={`shrink-0 overflow-hidden border-r border-[var(--mm-border-stone-200)] transition-[width] duration-300 ${sidebar ? 'w-56' : 'w-12'}`}>
        <div className="flex h-14 items-center gap-2 px-3">
          {sidebar && <a href="https://mathmover.top" className="mr-auto flex items-center gap-2 font-semibold"><span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-700 text-white">M</span>MathMover</a>}
          <button aria-label={sidebar ? '收起课件栏' : '展开课件栏'} onClick={() => setSidebar(value => !value)}>{sidebar ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}</button>
        </div>
        {sidebar && <div className="w-56 p-3">
          <button className="mb-7 flex w-full items-center gap-2 rounded-lg p-2 text-sm text-emerald-700 hover:bg-emerald-50" onClick={addPage}><Plus size={16} />新建课件</button>
          <p className="mb-2 px-2 text-xs text-[var(--mm-text-stone-500)]">本地课件</p>
          {pages.map(page => <button key={page.id} onClick={() => activate(page.id)} className={`mb-1 block w-full truncate rounded-lg px-2 py-2 text-left text-sm ${active === page.id ? 'bg-[var(--mm-bg-emerald-50)] text-[var(--mm-text-emerald-700)]' : 'hover:bg-[var(--mm-bg-stone-100)]'}`}>{page.title}</button>)}
          {storageState !== 'error' && <p className="mt-6 px-2 text-xs leading-5 text-[var(--mm-text-stone-500)]">课件与对话保存在此浏览器，清除站点数据会一并删除。</p>}
          {storageError && <p role="alert" className="mt-3 px-2 text-xs leading-5 text-[var(--mm-text-amber-900)]">
            {storageError}{storageState === 'error' && '临时课件不会自动保存。重新读取前，请先导出需要保留的内容。'}
          </p>}
          {storageState === 'error' && <button type="button" className="mt-2 px-2 text-xs font-medium text-[var(--mm-text-emerald-700)] underline underline-offset-2" onClick={retryStorage}>重新读取</button>}
        </div>}
      </aside>
      <main className="relative min-w-0 flex-1">
        {pages.filter(page => active === page.id || mounted.has(page.id)).map(page => <div key={page.id} aria-hidden={active !== page.id} inert={active !== page.id} className={`absolute inset-0 ${active === page.id ? '' : 'invisible pointer-events-none'}`}>
          <Workspace key={page.id} page={page} active={active === page.id} onTitle={rename}
            onMessagesChange={updateMessages} onCommandsChange={updateCommands}
            onBusyChange={setPageBusy} onHibernate={hibernate} initialSnapshot={snapshotFor(page.id)}
            onSnapshotConsumed={consumeSnapshot}
            customModel={customModel} modelMode={modelMode} onModelMode={setModelMode}
            onOpenModelSettings={() => setModelSettingsOpen(true)} defaultModelLabel={defaultModelLabel} />
        </div>)}
      </main>
    </div>
    <OnlineModelSettings open={modelSettingsOpen} onOpenChange={setModelSettingsOpen}
      current={customModel} defaultModelLabel={defaultModelLabel} defaultAvailable={Boolean(runtime?.usable)}
      onSave={config => { setCustomModel(config); setModelMode('custom'); }}
      onUseDefault={() => setModelMode('default')}
      onClear={() => { setCustomModel(null); setModelMode('default'); }} />
  </>;
}

function Workspace({ page, active, onTitle, onMessagesChange, onCommandsChange, onBusyChange, onHibernate, onSnapshotConsumed, initialSnapshot, customModel, modelMode, onModelMode, onOpenModelSettings, defaultModelLabel }: {
  page: OnlineCoursewarePage; active: boolean; onTitle: (id: string, title: string) => void;
  onMessagesChange: (id: string, update: (messages: AgentChatMessage[]) => AgentChatMessage[]) => void;
  onCommandsChange: (id: string, commands: string[]) => void;
  onBusyChange: (id: string, busy: boolean) => void;
  onHibernate: (id: string, snapshot: string | null) => void;
  onSnapshotConsumed: (id: string) => void;
  initialSnapshot: string | null;
  customModel: OnlineModelConfig | null; modelMode: 'default' | 'custom';
  onModelMode: (mode: 'default' | 'custom') => void; onOpenModelSettings: () => void;
  defaultModelLabel: string;
}) {
  const { id, title, messages, commands } = page;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fullscreen, setFullscreen] = useState(false);
  const [bridgeReady, setBridgeReady] = useState(false);
  const [boardReady, setBoardReady] = useState(false);
  const [restoreSettled, setRestoreSettled] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  const ledger = useRef<string[]>(commands);
  const restored = useRef(false);
  const transport = useRef<((op: string, args?: unknown) => Promise<unknown>) | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sending = useRef(false);
  const { runtimes } = useAgentRuntimeState();
  const runtime = runtimes.find(value => value.id === 'pi');
  const models: PickableModel[] = [
    ...(runtime?.usable || !customModel ? [{ id: 'default', label: `默认 · ${defaultModelLabel}` }] : []),
    ...(customModel ? [{ id: 'custom', label: `自定义 · ${customModel.model}` }] : []),
  ];
  const selectedModel = modelMode === 'custom' && customModel ? 'custom' : 'default';
  const selectedModelReady = selectedModel === 'custom' ? Boolean(customModel) : Boolean(runtime?.usable);
  const displayRuntimes = runtimes.map(value => value.id === 'pi'
    ? { ...value, usable: selectedModelReady, authStatus: selectedModelReady ? 'ok' as const : value.authStatus,
      authMessage: selectedModelReady ? undefined : value.authMessage,
      models: { ...value.models, list: models, source: 'live' as const } }
    : value);
  const selectModel = (id: string) => {
    if (id === 'custom') {
      if (customModel) onModelMode('custom');
      else onOpenModelSettings();
      return;
    }
    onModelMode('default');
  };
  const session = useGgbSession({ containerRef: canvasRef });
  const graphics = useGgbGraphics(session.ggbApplet);
  const { ggbApplet, restoreCommandLedger } = session;
  const execute = useRef(session.executeCommands);
  execute.current = session.executeCommands;
  const setMessages = useCallback((update: (previous: AgentChatMessage[]) => AgentChatMessage[]) =>
    onMessagesChange(id, update), [id, onMessagesChange]);
  const persistCommands = useCallback((next: string[]) => onCommandsChange(id, next), [id, onCommandsChange]);
  const setRunBusy = useCallback((value: boolean) => {
    setBusy(value);
    onBusyChange(id, value);
  }, [id, onBusyChange]);
  const captureSnapshot = useCallback(() => new Promise<string | null>((resolve) => {
    if (!ggbApplet?.getBase64) { resolve(null); return; }
    const timeout = setTimeout(() => resolve(null), 10000);
    try {
      ggbApplet.getBase64(value => {
        clearTimeout(timeout);
        resolve(value || null);
      });
    } catch {
      clearTimeout(timeout);
      resolve(null);
    }
  }), [ggbApplet]);

  useEffect(() => { ledger.current = commands; }, [commands]);
  useEffect(() => {
    if (!ggbApplet) return;
    const cleanup = attachGgbBridge(ggbApplet, {
      getLedger: () => ledger.current,
      onLedgerChange: next => { ledger.current = next; restoreCommandLedger(next); persistCommands(next); },
      applyCommands: async ({ commands, incremental }) => {
        const result = await execute.current(commands, { incremental: incremental === true });
        if (!result) throw new Error('画板执行被中断，请读取状态后重试');
        return result;
      },
      canvasRoot: canvasRef.current ?? undefined,
      transport: request => { transport.current = request; return { close: () => { transport.current = null; }, reconnect: () => {} }; },
    });
    setBridgeReady(true);
    return () => {
      cleanup();
      restored.current = false;
      setBoardReady(false);
      setRestoreSettled(false);
      setBridgeReady(false);
    };
  }, [ggbApplet, restoreCommandLedger, persistCommands]);

  useEffect(() => {
    if (!ggbApplet || !bridgeReady || restored.current) return;
    restored.current = true;
    let cancelled = false;
    const restore = async () => {
      try {
        let restoredFromSnapshot = false;
        if (initialSnapshot && ggbApplet.setBase64) {
          try {
            await new Promise<void>((resolve, reject) => {
              const timeout = setTimeout(() => reject(new Error('画板快照恢复超时。')), 20000);
              try {
                ggbApplet.setBase64!(initialSnapshot, () => { clearTimeout(timeout); resolve(); });
              } catch (error) {
                clearTimeout(timeout);
                reject(error);
              }
            });
            restoredFromSnapshot = true;
            onSnapshotConsumed(id);
          } catch {
            onSnapshotConsumed(id);
            setError('完整快照恢复失败，已改用指令账本恢复。');
          }
        }
        if (!restoredFromSnapshot && commands.length) {
          const result = await execute.current(commands);
          if (!result) throw new Error('画板恢复被中断，请刷新后重试。');
          if (result.failedFirstPass.length) {
            setError(`有 ${result.failedFirstPass.length} 行已保存指令未能恢复，请检查画板。`);
          }
        }
        if (cancelled) return;
        ledger.current = commands;
        restoreCommandLedger(commands);
        setBoardReady(true);
      } catch (restoreError) {
        if (!cancelled) setError(errorMessage(restoreError));
      } finally {
        if (!cancelled) setRestoreSettled(true);
      }
    };
    void restore();
    return () => { cancelled = true; };
  }, [ggbApplet, bridgeReady, commands, initialSnapshot, restoreCommandLedger, id, onSnapshotConsumed]);

  useEffect(() => {
    if (active || busy || !ggbApplet || !restoreSettled) return;
    let cancelled = false;
    void captureSnapshot().then(snapshot => {
      if (!cancelled) onHibernate(id, snapshot);
    });
    return () => { cancelled = true; };
  }, [active, busy, ggbApplet, restoreSettled, id, captureSnapshot, onHibernate]);

  useEffect(() => () => {
    abortRef.current?.abort();
    socketRef.current?.close();
    onBusyChange(id, false);
  }, [id, onBusyChange]);

  const send = async (text: string, attachments: ChatAttachment[]) => {
    if (sending.current || !transport.current || !boardReady) return;
    sending.current = true;
    const controller = new AbortController(); abortRef.current = controller;
    setRunBusy(true); setError('');
    const assistantId = crypto.randomUUID();
    const startedAt = Date.now();
    const patch = (update: (message: AgentChatMessage) => AgentChatMessage) => setMessages(previous => previous.map(message => message.id === assistantId ? update(message) : message));
    let sawDone = false; let sawError = false; let streamed = false;
    let waitingForRetry = false;
    const report = (message: string, code?: 'quota_exhausted', incomplete = false) => {
      if (sawError) return;
      sawError = true;
      const diagnostic = selectedModel === 'default' && code === 'quota_exhausted'
        ? onlineQuotaNotice(message)
        : incomplete
          ? { kind: 'incomplete' as const, title: '本轮未完成', guidance: message, detail: message }
          : agentFailure({ stage: 'runtime', message, code });
      patch(value => ({ ...value, meta: { ...value.meta, retry: undefined, errorMessage: diagnostic.detail, diagnostic, status: 'error' } }));
    };
    const consume = (event: AgentEvent & { incomplete?: boolean }) => {
      if (waitingForRetry && ['text', 'text-delta', 'tool-call', 'tool-result'].includes(event.kind)) {
        waitingForRetry = false;
        patch(value => ({ ...value, meta: { ...value.meta, retry: undefined } }));
      }
      switch (event.kind) {
        case 'retry': {
          if (sawError || sawDone) break;
          const retry = retryStatus(event);
          waitingForRetry = Boolean(retry);
          patch(value => ({ ...value, meta: { ...value.meta, retry } }));
          break;
        }
        case 'title': if (title === '未命名课件') onTitle(id, event.title); break;
        case 'text-delta': streamed = true; patch(value => appendActivityText(value, event)); break;
        case 'text': if (!streamed) patch(value => appendActivityText(value, event, true)); streamed = false; break;
        case 'text-phase': patch(value => classifyActivityText(value, event.phase, event.messageId)); break;
        case 'tool-call': case 'tool-result':
          streamed = false;
          patch(value => {
            if (!value.meta?.execution) return value;
            const execution = updateToolProgress(value.meta.execution, event, Date.now());
            const next = { ...value, meta: { ...value.meta, execution } };
            const step = execution.steps.find(step => step.toolCallId === event.toolCallId);
            return step ? recordActivityTool(next, step.id, event.kind === 'tool-call') : next;
          }); break;
        case 'error': report(event.message, event.code, event.incomplete); break;
        case 'done': sawDone = true; patch(value => settleActivity(value, sawError ? undefined : event.resultText)); break;
      }
    };
    try {
      // Prepare all images before accepting the question; failed image reads never produce an incomplete send.
      const images = await prepareAgentImages(attachments, controller.signal);
      controller.signal.throwIfAborted();
      if (JSON.stringify(images).length > 28 * 1024 * 1024) throw new Error('题图总大小过大，请减少图片后重试。');
      setMessages(previous => [...previous,
        { id: crypto.randomUUID(), role: 'user', content: text, attachments, createdAt: startedAt },
        { id: assistantId, role: 'assistant', content: '', createdAt: startedAt,
          meta: { status: 'generating', execution: { status: 'running', startedAt, steps: [] } } }]);
      await new Promise<void>((resolve, reject) => {
        const socket = connect(); socketRef.current = socket;
        let finished = false;
        const timeout = setTimeout(() => { reject(new Error('生成连接等待超时。')); socket.close(); }, 295000);
        const handshake = setTimeout(() => { reject(new Error('无法连接云端生成服务，请稍后重试。')); socket.close(); }, 15000);
        const abort = () => { socket.close(); reject(new DOMException('已停止', 'AbortError')); };
        controller.signal.addEventListener('abort', abort, { once: true });
        socket.onopen = () => { clearTimeout(handshake); socket.send(JSON.stringify({ type: 'start', text, images,
          provider: selectedModel === 'custom' ? customModel : undefined,
          commands: ledger.current, history: recentHistory(messages) })); };
        socket.onmessage = async message => {
          if (controller.signal.aborted || finished) return;
          let data;
          try { data = JSON.parse(message.data); }
          catch { reject(new Error('云端返回了无效消息。')); return; }
          if (!data || typeof data.type !== 'string') { reject(new Error('云端消息格式无效。')); return; }
          if (data.type === 'event') consume(data.event);
          else if (data.type === 'finished') { finished = true; resolve(); }
          else if (data.type === 'canvas') {
            try {
              if (!transport.current) throw new Error('画板尚未就绪。');
              const payload = await transport.current(data.op, data.args);
              if (data.op === 'apply' && !controller.signal.aborted && !finished) {
                const result = payload as RawApplyResult;
                const commands = [...result.state.commands];
                patch(value => ({ ...value, meta: { ...value.meta, commands, auditResult: result.audit } }));
              } else if (data.op === 'reset' && !controller.signal.aborted && !finished) {
                patch(value => ({ ...value, meta: { ...value.meta, commands: [], auditResult: null } }));
              }
              if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'canvas-result', id: data.id, payload }));
            } catch (error) {
              if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'canvas-result', id: data.id, error: error instanceof Error ? error.message : '画板执行失败。' }));
            }
          }
        };
        socket.onerror = () => reject(new Error('云端连接失败，请稍后重试。'));
        socket.onclose = () => { clearTimeout(timeout); clearTimeout(handshake); controller.signal.removeEventListener('abort', abort); if (!finished) reject(new Error('生成连接中断，本轮未能完成。')); };
      });
      if (!sawDone && !sawError) report('没有收到生成完成标记。');
    } catch (error) {
      const message = error instanceof Error ? error.message : '生成失败。';
      if (!controller.signal.aborted) { report(message); setError(message); }
    } finally {
      const status = controller.signal.aborted ? 'stopped' : sawError || !sawDone ? 'error' : 'completed';
      patch(value => {
        const settled = settleActivity(value);
        return { ...settled, meta: { ...settled.meta, status, retry: undefined,
          execution: value.meta?.execution ? finishExecution(value.meta.execution, status, Date.now()) : undefined } };
      });
      socketRef.current?.close(); socketRef.current = null; abortRef.current = null; sending.current = false;
      setRunBusy(false);
    }
  };
  const exportFile = async (format: CoursewareExportFormat) => {
    if (!boardReady) return;
    const safeTitle = title.replace(/[\\/:*?"<>|]/g, '_');
    try {
      if (format === 'html') await session.exportHTML(`${safeTitle}.html`, title);
      else if (format === 'ggb') session.exportGGB(`${safeTitle}.ggb`);
      else if (!session.exportPNG(`${safeTitle}.png`)) setError('图片导出未成功，请稍后重试。');
    } catch { setError('导出未成功，请稍后重试。'); }
  };
  return <div className={`flex h-full w-full min-w-0 ${fullscreen ? 'fixed inset-0 z-50' : ''}`}>
    <div ref={canvasRef} className="flex min-w-0 flex-1 flex-col bg-[var(--mm-canvas-shell)]">
      <ControlDeck title={title} onRename={async value => onTitle(id, value)} renameDisabled={busy}
        boardDisabled={!session.isReady || !boardReady} showAxes={graphics.axes === 'all'} axesMixed={graphics.axes === 'mixed'} showGrid={graphics.showGrid}
        settingsOpen={graphics.settingsOpen} onToggleSettings={graphics.toggleSettings} isFullscreen={fullscreen}
        onToggleAxes={graphics.toggleAxes} onToggleGrid={graphics.toggleGrid} onResetView={session.resetView}
        onToggleFullscreen={() => setFullscreen(value => !value)} onExport={format => void exportFile(format)} />
      {error && <p role="alert" className="px-4 py-2 text-sm text-[var(--mm-text-amber-900)]">{error}</p>}
      {runtime && !selectedModelReady && <p role="status" className="px-4 py-2 text-sm text-[var(--mm-text-stone-500)]">
        默认模型配置缺失或无效。<button type="button" className="font-medium underline underline-offset-2" onClick={onOpenModelSettings}>使用自己的模型</button>
      </p>}
      <div className="relative mx-2 mb-2 flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border border-[var(--mm-border-stone-300)]">
        <CanvasStage onAppletReady={session.handleAppletReady} active={active} />
      </div>
    </div>
    <ResizableChatRegion disabled={fullscreen}>
      <AgentChatPanel editorId={id} messages={messages} isLoading={busy} sendDisabled={!session.isReady || !boardReady || !selectedModelReady}
        onSendMessage={send} onStopRun={() => abortRef.current?.abort()} runtimes={displayRuntimes} activeRuntimeId="pi"
        selectedModel={selectedModel} onSelectModel={selectModel} onConfigureModel={onOpenModelSettings}
        />
    </ResizableChatRegion>
  </div>;
}
