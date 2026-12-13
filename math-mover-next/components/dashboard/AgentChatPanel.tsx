'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AssistantRuntimeProvider, ComposerPrimitive, SimpleImageAttachmentAdapter, ThreadPrimitive, useExternalStoreRuntime, type AttachmentAdapter } from '@assistant-ui/react';
import { ChevronDown, Loader2, Sparkles } from 'lucide-react';
import type { AgentChatMessage, ChatAttachment } from './types';
import AgentDiagnosticNotice from './AgentDiagnosticNotice';
import ChatMessageList from './AssistantChatMessage';
import AssistantChatComposer from './AssistantChatComposer';
import type { PickableModel } from './ComposerModelPicker';
import ConversationIndex from './ConversationIndex';
import { ImagePreviewProvider } from './ImagePreview';
import { useAgentRuntimeState } from './AgentRuntimeState';
import { toAssistantMessage, fromAssistantInput } from '@/lib/assistant-chat-adapter';
import { createConversationTurnSelector } from '@/lib/conversation-index';
import { ChatMessageVisibility } from './ChatMessageVisibility';
import { ComposerDrafts } from '@/lib/composer-drafts';
import { useComposerDraft } from '@/hooks/useComposerDraft';
import {
  ATTACHMENT_ACCEPT, ATTACHMENT_CHANNEL_MESSAGE, ATTACHMENT_FORMAT_MESSAGE,
  ATTACHMENT_LIMIT, ATTACHMENT_LIMIT_MESSAGE, ATTACHMENT_MAX_BYTES, ATTACHMENT_SIZE_MESSAGE,
  attachmentSlots, isSupportedAttachmentType,
} from '@/lib/attachment-policy';
import type { SendBlock } from '@/lib/agent-send-readiness';
import { FIRST_DRAWING_PROMPT } from '@/lib/model-onboarding';

export interface RuntimeOption {
  id: string; name: string; version: string | null; usable: boolean;
  /** 版本策略警告（未验证版本/拒启原因）；没问题不带。 */
  versionWarning?: string;
  authStatus?: 'ok' | 'missing' | 'unknown'; authMessage?: string; canAttachImages?: boolean;
  /** 该 agent 可选的模型（发现或兜底）。缺省/空 = 没得选，UI 藏掉模型控件。 */
  models?: { list: PickableModel[]; source?: 'live' | 'fallback' };
}
interface AgentChatPanelProps {
  composerDrafts?: ComposerDrafts;
  firstDrawing?: boolean;
  messages: AgentChatMessage[]; isLoading: boolean; sendDisabled?: boolean;
  sendBlock?: SendBlock; onReconnectBoard?: () => void; onOpenSettings?: () => void;
  conversationId?: string; editorId?: string; loadingStatusText?: string;
  onSendMessage: (text: string, attachments: ChatAttachment[]) => void | Promise<void>;
  onEditMessage?: (messageId: string, text: string, attachments: ChatAttachment[]) => void | Promise<void>;
  /** 停止当前这一轮（agent 正在跑时才用得上） */
  onStopRun?: () => void;
  runtimes?: RuntimeOption[];
  activeRuntimeId?: string;
  selectedModel?: string; onSelectModel?: (id: string) => void;
  selectedEffort?: string; onSelectEffort?: (id: string) => void;
  onConfigureModel?: () => void;
}

const reducedMotionQuery = '(prefers-reduced-motion: reduce)';
const subscribeReducedMotion = (notify: () => void) => {
  const query = window.matchMedia(reducedMotionQuery);
  query.addEventListener('change', notify);
  return () => query.removeEventListener('change', notify);
};
const getReducedMotion = () => window.matchMedia(reducedMotionQuery).matches;
const getServerReducedMotion = () => true;

function ChatThread({ messages, firstDrawing, isLoading, sendDisabled = false, sendBlock, onReconnectBoard, onOpenSettings, loadingStatusText = '等待 Agent 回复…',
  onSendMessage, onEditMessage, onStopRun, canAttachImages,
  models, modelSource, selectedModel, onSelectModel,
  reasoningOptions, selectedEffort, onSelectEffort, onConfigureModel, drafts, draftId, header }: AgentChatPanelProps & {
    drafts: ComposerDrafts; draftId: string;
    canAttachImages: boolean;
    models?: Array<PickableModel>;
    modelSource?: 'live' | 'fallback';
    reasoningOptions?: Array<{ id: string; label: string; default?: boolean }>;
    /** 面板标题行。由外层传进来渲染——**必须落在拖入区里面**，否则拖到那 56px 上
        还是会落到浏览器的默认行为（导航到那个文件、把页面顶掉）。 */
    header?: ReactNode;
  }) {
  const { detecting, detectionError, refreshRuntimes } = useAgentRuntimeState();
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [indexBrowsing, setIndexBrowsing] = useState(false);
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, getReducedMotion, getServerReducedMotion);
  const selectTurns = useMemo(() => createConversationTurnSelector(), []);
  const turns = selectTurns(messages);
  const browseIndex = useCallback(() => setIndexBrowsing(true), []);
  // 上限要看「库里已有的 + 正在读取还没落库的」，而 adapter 是在 provider **之上**建的
  // （`useExternalStoreRuntime` 需要它才能建运行时），拿不到 `useAui()`——只能经这个 ref
  // 读运行时里的实时附件表。render 期赋值即可：每次渲染刷成最新的那个运行时。
  const runtimeRef = useRef<ReturnType<typeof useExternalStoreRuntime> | null>(null);
  const pendingAdds = useRef(new Map<File, number>());
  const imageAdapter = useMemo<AttachmentAdapter>(() => {
    const base = new SimpleImageAttachmentAdapter();
    return {
      accept: ATTACHMENT_ACCEPT,
      async *add({ file }) {
        // 三条入口（上传 / 粘贴 / 拖入）都汇到这里，规则与文案只此一份
        //（见 lib/attachment-policy.ts：拖入那条不经过 composer 的 addImages）。
        if (!canAttachImages) throw new Error(ATTACHMENT_CHANNEL_MESSAGE);
        if (!isSupportedAttachmentType(file.type)) throw new Error(ATTACHMENT_FORMAT_MESSAGE);
        if (file.size > ATTACHMENT_MAX_BYTES) throw new Error(ATTACHMENT_SIZE_MESSAGE);
        const attached = runtimeRef.current?.thread.composer.getState().attachments ?? [];
        if (attachmentSlots(attached, pendingAdds.current) >= ATTACHMENT_LIMIT) {
          throw new Error(ATTACHMENT_LIMIT_MESSAGE);
        }
        pendingAdds.current.set(file, (pendingAdds.current.get(file) ?? 0) + 1);
        try {
          const pending = await base.add({ file });
          // Publish the File before the preview read finishes, so switching away
          // during that read still preserves the selected attachment.
          yield { ...pending, status: { type: 'running' as const, reason: 'uploading' as const, progress: 0 } };
          const complete = await base.send(pending);
          yield { ...pending, content: complete.content };
        } finally {
          const remaining = (pendingAdds.current.get(file) ?? 1) - 1;
          if (remaining) pendingAdds.current.set(file, remaining);
          else pendingAdds.current.delete(file);
        }
      },
      remove: () => base.remove(),
      async send(attachment) {
        if (!canAttachImages) throw new Error('当前 Agent 没有图片通道，请移除图片或切换 Agent。');
        return { ...attachment, status: { type: 'complete' }, content: attachment.content ?? [] };
      },
    };
  }, [canAttachImages]);
  const runtime = useExternalStoreRuntime({
    messages, convertMessage: toAssistantMessage, isRunning: isLoading, isSendDisabled: sendDisabled,
    adapters: { attachments: imageAdapter },
    onEdit: onEditMessage ? async message => {
      if (isLoading || sendDisabled || !message.sourceId) return;
      setIndexBrowsing(false);
      const input = fromAssistantInput(message);
      await onEditMessage(message.sourceId, input.text, input.attachments);
    } : undefined,
    onNew: async message => {
      if (isLoading || sendDisabled) return;
      setIndexBrowsing(false);
      const input = fromAssistantInput(message);
      await onSendMessage(input.text, input.attachments);
    },
  });
  // 供 adapter 读实时附件表（见上：它在 provider 之上，够不着 useAui）
  runtimeRef.current = runtime;
  const draftError = useComposerDraft(runtime.thread.composer, drafts, draftId);
  const hasPrefilledExample = useRef(false);
  useLayoutEffect(() => {
    if (!firstDrawing || hasPrefilledExample.current) return;
    hasPrefilledExample.current = true;
    const composer = runtime.thread.composer;
    if (!composer.getState().text) composer.setText(FIRST_DRAWING_PROMPT);
  }, [firstDrawing, runtime.thread.composer]);
  return <AssistantRuntimeProvider runtime={runtime}>
    {/* 拖入区是**整个对话区**，不只是输入框。
        库的 dropzone 用 capture 阶段接管 dragenter/over/leave/drop（消息区里子元素自己的
        交互不受影响），拖拽期间给自己挂 `data-dragging="true"` 供 CSS 用（下面的蒙层就靠它）。
        `disabled`（agent 没有图片通道）时它**照样** preventDefault——不拦的话浏览器的默认行为
        是导航到那个文件、把整个页面顶掉——但把 dropEffect 设成 none，也就是「禁止」光标。 */}
    <ComposerPrimitive.AttachmentDropzone disabled={!canAttachImages}
      aria-label="题目图片放置区"
      className="group/dropzone relative flex min-h-0 flex-1 flex-col">
      {/* 蒙层必须 pointer-events-none：不然它自己会把 drop 吃掉 */}
      <span aria-hidden className="pointer-events-none absolute inset-2 z-10 hidden items-center justify-center rounded-xl border-2 border-dashed border-[var(--mm-border-emerald-600)] bg-[color-mix(in_oklab,var(--mm-bg-emerald-50)_88%,transparent)] text-sm font-medium text-[var(--mm-text-emerald-800)] group-data-[dragging=true]/dropzone:flex">把题图拖到这里</span>
      {header}
      <ThreadPrimitive.Root className="aui-root flex min-h-0 flex-1 flex-col" style={{ '--composer-radius': '1rem', '--composer-padding': '8px' } as React.CSSProperties}>
      <div className="relative min-h-0 flex-1">
        <ThreadPrimitive.Viewport ref={viewportRef} autoScroll={!indexBrowsing} scrollToBottomOnRunStart={!indexBrowsing}
          tabIndex={0} role="region" aria-label="聊天消息"
          className={`chat-scroll-viewport h-full overflow-x-hidden overflow-y-auto overscroll-contain pl-4 ${turns.length > 1 ? 'pr-9' : 'pr-4'} pt-5 pb-3 select-text focus-visible:outline-2 focus-visible:outline-[var(--mm-border-emerald-700)]`}>
          {detectionError && <div className="mb-4"><AgentDiagnosticNotice diagnostic={detectionError} detecting={detecting} onRescan={() => void refreshRuntimes()} /></div>}
          <ThreadPrimitive.Empty>
            <div className="flex min-h-64 h-full flex-col items-center justify-center px-5 text-center">
              <Sparkles aria-hidden className="mb-4 h-6 w-6 text-[var(--mm-text-emerald-700)]" />
              <h2 className="text-base font-semibold text-[var(--mm-text-stone-800)]">把数学题变成动态图形</h2>
              <p className="mt-2 max-w-60 text-sm leading-6 text-[var(--mm-text-stone-600)]">输入题目或上传题图，和 Agent 一起构建、调整画板上的模型。</p>
            </div>
          </ThreadPrimitive.Empty>
          <ChatMessageVisibility messages={messages} viewportRef={viewportRef}>
            <div ref={contentRef} className="space-y-6"><ChatMessageList messages={messages} /></div>
          </ChatMessageVisibility>
          {isLoading && !messages.some(msg => msg.meta?.execution?.status === 'running') && <p role="status" className="mt-3 flex items-center gap-2 text-xs text-[var(--mm-text-stone-600)]"><Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />{loadingStatusText}</p>}
          <ThreadPrimitive.ScrollToBottom behavior={reducedMotion ? 'instant' : 'smooth'} onClick={() => setIndexBrowsing(false)} aria-label="回到最新" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-[var(--mm-border-stone-300)] bg-[var(--mm-surface)] p-2 text-[var(--mm-text-stone-700)] hover:bg-[var(--mm-bg-stone-100)] disabled:hidden focus-visible:outline-2 focus-visible:outline-[var(--mm-border-emerald-700)]"><ChevronDown className="h-4 w-4" /></ThreadPrimitive.ScrollToBottom>
        </ThreadPrimitive.Viewport>
        <ConversationIndex turns={turns} viewportRef={viewportRef} contentRef={contentRef} onNavigate={browseIndex} />
      </div>
      <AssistantChatComposer canAttachImages={canAttachImages} isLoading={isLoading} onStopRun={onStopRun}
        sendBlock={sendBlock} onResolveSendBlock={sendBlock?.action === 'reconnect' ? onReconnectBoard
          : sendBlock?.action === 'settings' ? onOpenSettings
          : sendBlock?.action === 'rescan' ? () => void refreshRuntimes() : undefined}
        models={models} modelSource={modelSource} selectedModel={selectedModel} onSelectModel={onSelectModel}
        reasoningOptions={reasoningOptions} selectedEffort={selectedEffort} onSelectEffort={onSelectEffort}
        onConfigureModel={onConfigureModel} />
      {draftError && <p role="alert" className="px-3 pb-3 text-xs leading-5 text-[var(--mm-text-amber-900)]">{draftError}</p>}
      </ThreadPrimitive.Root>
    </ComposerPrimitive.AttachmentDropzone>
  </AssistantRuntimeProvider>;
}

export default function AgentChatPanel(props: AgentChatPanelProps) {
  const { runtimes = [], activeRuntimeId, conversationId, editorId, selectedModel, onSelectModel, selectedEffort, onSelectEffort } = props;
  const [localDrafts] = useState(() => new ComposerDrafts());
  const drafts = props.composerDrafts ?? localDrafts;
  const editorKey = editorId ?? conversationId ?? 'new';
  useEffect(() => {
    const changed = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.kind === 'delete' && Array.isArray(detail.ids)) drafts.delete(detail.ids);
    };
    window.addEventListener('mathmover_coursewares_changed', changed);
    return () => window.removeEventListener('mathmover_coursewares_changed', changed);
  }, [drafts]);
  const { detecting, detectionError } = useAgentRuntimeState();
  const active = runtimes.find(runtime => runtime.id === activeRuntimeId);
  const agentLabel = active?.name ?? (detecting ? '正在检测 Agent…'
    : detectionError ? 'Agent 检测失败'
    : runtimes.length === 0 ? '未检测到 Agent' : '未选择 Agent');
  const canAttachImages = active?.canAttachImages !== false;
  // 模型清单跟着当前 agent 走。只有「默认」一项时视为没得选（UI 藏控件）——
  // 清单以 agent 配置为唯一真相，不留手填入口（产品裁决 2026-10-12）。
  const models = active?.models?.list ?? [];
  const modelSource = active?.models?.source;
  // 档位是**当前模型**的属性：换模型要跟着换，所以从选中项取，不从 agent 取。
  const selected = models.find((m) => m.id === (selectedModel || 'default')) ?? models[0];
  const reasoningOptions = selected?.reasoningOptions ?? [];
  // 标题行交给 ChatThread 渲染：它要落在拖入区**里面**（见那边的注释）。
  const header = <div className="flex h-14 shrink-0 items-center justify-between gap-2 px-4">
    <span className="shrink-0 text-sm font-semibold text-[var(--mm-text-stone-800)]">对话</span>
    <span role="status" aria-label={active ? `当前 Agent：${active.name}` : agentLabel} title={agentLabel}
      className="min-w-0 max-w-40 truncate text-xs text-[var(--mm-text-stone-500)]">{agentLabel}</span>
  </div>;
  return <aside aria-label="对话" className="flex h-full w-full min-w-0 shrink-0 flex-col overflow-hidden bg-[var(--mm-canvas-shell)]">
    <ImagePreviewProvider key={editorKey}><ChatThread {...props} canAttachImages={canAttachImages} drafts={drafts} draftId={conversationId ?? editorKey}
      header={header}
      models={models} modelSource={modelSource} selectedModel={selectedModel} onSelectModel={onSelectModel}
        reasoningOptions={reasoningOptions} selectedEffort={selectedEffort} onSelectEffort={onSelectEffort} /></ImagePreviewProvider>
  </aside>;
}
