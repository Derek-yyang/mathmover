'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight, Check, ExternalLink, KeyRound, Loader2, Terminal } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../assistant-ui/ui/dialog';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '../assistant-ui/ui/select';
import { ByokModelField, type ModelListState } from '../settings/ByokModelField';
import { SettingsButton } from '../settings/SettingsControls';
import { useAgentRuntimeState } from './AgentRuntimeState';
import { API_FORMATS, DEFAULT_API_FORMAT, ByokSetupError, isApiFormat,
  fetchByokConfig, fetchByokModelList, saveByokConfig, type ApiFormat, type ByokConfigView } from '@/lib/byok-config';
import { agentGuide } from '@/lib/agent-settings';
import { sameByokKeyOrigin } from '@/lib/byok-key-scope';
import { ONBOARDING_PROVIDERS } from '@/lib/model-onboarding';

const inputClass = 'mt-1 h-10 w-full rounded-lg border border-[var(--mm-border-stone-300)] bg-[var(--mm-surface)] px-3 text-sm text-[var(--mm-text-stone-900)] focus-visible:outline-2 focus-visible:outline-[var(--mm-border-emerald-700)] aria-invalid:border-[var(--mm-border-amber-800)] disabled:opacity-60';
const providerOptionClass = 'min-h-9 cursor-pointer rounded-md ps-3 pe-9 data-[state=checked]:bg-[var(--mm-bg-emerald-50)] data-[state=checked]:text-[var(--mm-text-emerald-900)] [&_[data-slot=select-item-indicator]]:text-current';
const linkClass = 'inline-flex items-center gap-1 rounded text-[var(--mm-text-emerald-800)] underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--mm-border-emerald-700)]';
const labelClass = 'text-xs font-medium text-[var(--mm-text-stone-700)]';
const mutedClass = 'text-xs leading-5 text-[var(--mm-text-stone-600)]';
const errorClass = 'mt-1 text-xs leading-5 text-[var(--mm-text-amber-900)]';

type Step = 'welcome' | 'api' | 'local' | 'done';
type Completion = { name: string; api: boolean };
type SetupError = { message: string; field?: ByokSetupError['field'] };
type Draft = { baseUrl: string; apiFormat: ApiFormat; apiKey: string; model: string; providerId: string };
const emptyDraft: Draft = { providerId: '', apiFormat: DEFAULT_API_FORMAT, baseUrl: '', apiKey: '', model: '' };

export default function ModelSetupDialog({ welcome, onClose, onReady, onTryDrawing }: {
  welcome: boolean; onClose: () => void; onReady?: () => void; onTryDrawing: () => void;
}) {
  // 欢迎页要区分「模型已配置好」和「还没配置」。Agent 检测冷启动可能要二十多秒，
  // 所以这里直接读本机记录：选过第三方 Agent，或保存过模型 API，都算已配置。
  const [configured, setConfigured] = useState<boolean | null>(welcome ? null : false);
  useEffect(() => {
    if (!welcome) return;
    let active = true;
    const settle = (value: boolean) => { if (active) setConfigured(value); };
    const agent = (() => { try { return localStorage.getItem('mm.agentId'); } catch { return null; } })();
    if (agent && agent !== 'byok') { settle(true); return; }
    void fetchByokConfig()
      .then(view => settle(!!view.baseUrl.trim() && !!view.model.trim()))
      .catch(() => settle(false));
    return () => { active = false; };
  }, [welcome]);
  // 读完配置、弹窗真正出现后告诉宿主一声。
  useEffect(() => { if (configured !== null) onReady?.(); }, [configured, onReady]);
  const [step, setStep] = useState<Step>(welcome ? 'welcome' : 'api');
  const [completion, setCompletion] = useState<Completion>();
  const reopenHintId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => { title.current?.focus(); }, [step]);

  const finish = (next: Completion) => { setCompletion(next); setStep('done'); };
  const heading = step === 'done' ? (completion?.api ? '模型已连接' : '本机 Agent 已启用')
    : step === 'local' ? '使用已安装的 Agent' : '配置模型';
  const description = step === 'api' ? '选服务商，填入密钥，再测试并启用一个模型。'
    : step === 'local' ? '选择已经安装的 Agent。登录和模型配置由它自己的程序管理。'
    : `当前使用 ${completion?.name ?? ''}。可以打开绘图示例，了解工作台的基本操作。`;

  if (configured === null) return null;
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent showCloseButton={false}
      onOpenAutoFocus={event => {
        event.preventDefault();
        if (document.activeElement instanceof HTMLElement) returnFocus.current = document.activeElement;
        title.current?.focus();
      }}
      onCloseAutoFocus={event => {
        event.preventDefault();
        if (returnFocus.current?.isConnected) returnFocus.current.focus();
      }}
      overlayClassName="bg-[var(--mm-bg-stone-900)]/35"
      className="block max-h-[calc(100dvh-64px)] w-[540px] max-w-[calc(100%-32px)] overflow-y-auto rounded-2xl border-[var(--mm-border-stone-200)] bg-[var(--mm-surface)] p-0 text-[var(--mm-text-stone-900)] shadow-2xl">
      {step === 'welcome' ? <div className="px-6 py-7 sm:p-8">
        <DialogTitle ref={title} tabIndex={-1} className="text-balance text-2xl font-bold leading-tight tracking-normal focus:outline-none">
          初始配置与基本使用
        </DialogTitle>
        <DialogDescription className="mt-2.5 text-sm leading-6 text-[var(--mm-text-stone-600)]">
          {configured ? '模型已配置好，可以直接打开绘图示例，了解工作台的基本操作。' : '配置模型后，可将题目转换为可编辑的图形课件。'}
        </DialogDescription>
        <ol aria-label="引导步骤" className="mt-6 space-y-3.5">
          <li className="flex items-start gap-3">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--mm-bg-stone-100)] text-xs font-semibold" aria-hidden>
              {configured ? <Check size={14} className="text-[var(--mm-text-emerald-700)]" /> : '1'}
            </span>
            <div>
              <p className="text-sm font-semibold">配置模型</p>
              <p className="mt-0.5 text-xs leading-5 text-[var(--mm-text-stone-600)]">{configured ? '已完成，可随时在设置中调整。' : '连接模型 API，或启用已安装的 Agent。'}</p>
            </div>
          </li>
          <li className="flex items-start gap-3">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--mm-bg-stone-100)] text-xs font-semibold" aria-hidden>2</span>
            <div>
              <p className="text-sm font-semibold">使用工作台</p>
              <p className="mt-0.5 text-xs leading-5 text-[var(--mm-text-stone-600)]">发送题目生成图形，在画板上调整参数。</p>
            </div>
          </li>
        </ol>
        <div className="mt-7 flex flex-wrap items-center gap-2">
          {configured
            ? <SettingsButton className="h-10 px-4" variant="default" onClick={onTryDrawing}>打开绘图示例 <ArrowRight size={16} aria-hidden /></SettingsButton>
            : <SettingsButton className="h-10 px-4" variant="default" onClick={() => setStep('api')}>开始配置 <ArrowRight size={16} aria-hidden /></SettingsButton>}
          <SettingsButton className="h-10 px-4" aria-describedby={reopenHintId} onClick={onClose}>{configured ? '稍后' : '稍后配置'}</SettingsButton>
        </div>
        <p id={reopenHintId} className="mt-2 text-xs leading-5 text-[var(--mm-text-stone-600)]">
          可在「设置 → 帮助与快捷键」中选择「打开使用引导」。
        </p>
      </div> : <header className="px-6 pt-6 pb-4">
        {welcome ? <ol aria-label="使用引导进度" className="mb-4 flex flex-wrap items-center gap-2.5 text-xs font-medium text-[var(--mm-text-stone-600)]">
          <li aria-current={step === 'done' ? undefined : 'step'} className="flex items-center gap-1.5 aria-[current=step]:text-[var(--mm-text-stone-900)]">
            {step === 'done' ? <Check size={14} className="text-[var(--mm-text-emerald-700)]" aria-hidden /> : <span aria-hidden>1.</span>} 配置模型
          </li>
          <li aria-current={step === 'done' ? 'step' : undefined} className="flex items-center gap-1.5 aria-[current=step]:text-[var(--mm-text-stone-900)]">
            <span className="mr-1 h-px w-4 bg-[var(--mm-border-stone-300)]" aria-hidden />
            <span aria-hidden>2.</span> 使用工作台
          </li>
        </ol> : <span className="mb-3 inline-flex size-9 items-center justify-center rounded-xl bg-[var(--mm-bg-emerald-50)] text-[var(--mm-text-emerald-800)]">
          {step === 'done' ? <Check size={19} aria-hidden /> : step === 'local' ? <Terminal size={18} aria-hidden /> : <KeyRound size={18} aria-hidden />}
        </span>}
        <DialogTitle ref={title} tabIndex={-1} className="text-xl leading-tight focus:outline-none">{heading}</DialogTitle>
        <DialogDescription className="mt-2 break-words text-sm leading-6 text-[var(--mm-text-stone-600)]">{description}</DialogDescription>
      </header>}
      {(step === 'api' || step === 'local') && <>
        <div hidden={step !== 'api'}><ApiSetup onLater={onClose} onLocal={() => setStep('local')} onDone={finish} /></div>
        {step === 'local' && <LocalAgentSetup onBack={() => setStep('api')} onLater={onClose} onDone={finish} />}
      </>}
      {step === 'done' && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--mm-border-stone-200)] px-6 py-4">
        <SettingsButton onClick={onClose}>返回工作台</SettingsButton>
        <SettingsButton variant="default" onClick={onTryDrawing}>打开绘图示例 <ArrowRight size={15} aria-hidden /></SettingsButton>
      </div>}
    </DialogContent>
  </Dialog>;
}

function ApiSetup({ onLater, onLocal, onDone }: {
  onLater: () => void; onLocal: () => void; onDone: (completion: Completion) => void;
}) {
  const { busy, selectRuntime, selectModelFor, clearFailure } = useAgentRuntimeState();
  const id = useId();
  const [saved, setSaved] = useState<ByokConfigView>();
  const [draft, setDraft] = useState(emptyDraft);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState<SetupError>();
  const [saving, setSaving] = useState(false);
  const [models, setModels] = useState<ModelListState>({ loading: false });
  const [modelsOpen, setModelsOpen] = useState(false);
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  const testing = useRef<AbortController | null>(null);
  const listing = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    void fetchByokConfig().then(view => {
      if (!active) return;
      const preset = ONBOARDING_PROVIDERS.find(item => item.baseUrl === view.baseUrl && item.apiFormat === view.apiFormat);
      setSaved(view);
      if (view.baseUrl) setDraft({ apiKey: '', apiFormat: view.apiFormat, baseUrl: view.baseUrl, model: view.model, providerId: preset?.id ?? 'custom' });
    }).catch(() => { if (active) setLoadError('无法读取当前配置，请重试。'); });
    return () => { active = false; };
  }, [loadAttempt]);

  useEffect(() => () => {
    testing.current?.abort();
    listing.current?.abort();
  }, []);

  const provider = ONBOARDING_PROVIDERS.find(item => item.id === draft.providerId);
  const reusableKey = Boolean(saved?.apiKeyConfigured && sameByokKeyOrigin(saved.baseUrl, draft.baseUrl));
  const apiKey = draft.apiKey.trim() || (reusableKey ? '' : null);
  const canFetch = !!draft.baseUrl.trim() && (!provider || !!apiKey || reusableKey);
  const disabled = !saved || saving;

  const update = (patch: Partial<Draft>) => {
    if (testing.current) return;
    if ('apiKey' in patch || 'baseUrl' in patch || 'apiFormat' in patch || 'providerId' in patch) {
      listing.current?.abort();
      listing.current = null;
      setModels({ loading: false });
      setModelsOpen(false);
    }
    setError(undefined);
    setDraft(previous => ({ ...previous, ...patch }));
  };
  const chooseProvider = (providerId: string) => {
    const preset = ONBOARDING_PROVIDERS.find(item => item.id === providerId);
    update({ ...emptyDraft, providerId, baseUrl: preset?.baseUrl ?? '', apiFormat: preset?.apiFormat ?? DEFAULT_API_FORMAT });
  };
  const getModels = async () => {
    if (!canFetch || testing.current || listing.current) return;
    const controller = new AbortController();
    listing.current = controller;
    setModels({ loading: true });
    setModelsOpen(false);
    try {
      const list = await fetchByokModelList({ apiFormat: draft.apiFormat, baseUrl: draft.baseUrl, apiKey }, controller.signal);
      if (!controller.signal.aborted) {
        setModels({ loading: false, models: list });
        setModelsOpen(list.length > 0);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setModels({ loading: false, error: cause instanceof Error ? cause.message : '获取模型列表失败，可手动输入模型 ID。' });
    } finally {
      if (listing.current === controller) listing.current = null;
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (testing.current || !saved || busy || !draft.providerId) return;
    if (!draft.baseUrl.trim()) { setError({ field: 'endpoint', message: '请填写服务商提供的 API 地址。' }); return; }
    if (provider && !(apiKey || reusableKey)) { setError({ field: 'key', message: '请先粘贴从服务商获取的 API 密钥。' }); return; }
    if (!draft.model.trim()) { setError({ field: 'model', message: '请从列表选择或填写模型 ID。' }); return; }
    listing.current?.abort();
    listing.current = null;
    setModels(current => ({ ...current, loading: false }));
    setModelsOpen(false);
    const controller = new AbortController();
    testing.current = controller;
    setSaving(true);
    setError(undefined);
    try {
      const result = await saveByokConfig({ apiFormat: draft.apiFormat, baseUrl: draft.baseUrl, apiKey, model: draft.model },
        { verify: true, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!selectRuntime('byok', result.runtime)) throw new Error('模型已验证，当前有课件正在生成，请等这一轮结束后重试。');
      selectModelFor('byok', result.model);
      clearFailure('byok');
      onDone({ name: result.model, api: true });
    } catch (cause) {
      if (!controller.signal.aborted) setError({
        message: cause instanceof Error ? cause.message : '测试请求失败，请稍后重试。',
        field: cause instanceof ByokSetupError ? cause.field : undefined,
      });
    } finally {
      if (!controller.signal.aborted) setSaving(false);
      if (testing.current === controller) testing.current = null;
    }
  };
  const fieldError = (field: NonNullable<SetupError['field']>) => error && error.field === field
    ? <p role="alert" id={`${id}-${field}-error`} className={errorClass}>{error.message}</p> : null;

  return <form noValidate onSubmit={event => void submit(event)}>
    <div className="space-y-4 px-6 pb-5">
      <div className="flex justify-between gap-3 border-b border-[var(--mm-border-stone-200)] pb-3">
        <span className="self-center text-sm font-medium">连接模型 API</span>
        <SettingsButton type="button" disabled={saving} onClick={onLocal}>使用已安装的 Agent <ArrowRight size={14} aria-hidden /></SettingsButton>
      </div>
      {loadError ? <div role="alert" className={errorClass}>{loadError} <SettingsButton type="button" onClick={() => {
        setLoadError(''); setLoadAttempt(attempt => attempt + 1);
      }}>重新读取</SettingsButton></div> : !saved && <p role="status" className={mutedClass}>正在读取模型配置…</p>}
      <div>
        <label className={labelClass} htmlFor={`${id}-provider`}>服务商</label>
        <Select disabled={disabled} value={draft.providerId} onValueChange={chooseProvider}>
          <SelectTrigger id={`${id}-provider`} className={`${inputClass} data-[size=default]:h-10 hover:bg-[var(--mm-bg-stone-50)] focus-visible:ring-0 data-[state=open]:border-[var(--mm-border-emerald-700)]`}>
            <SelectValue placeholder="请选择服务商" />
          </SelectTrigger>
          <SelectContent portalContainer={portal} position="popper" align="start"
            collisionBoundary={portal?.closest('[role="dialog"]')} collisionPadding={12}
            className="w-[var(--radix-select-trigger-width)] border border-[var(--mm-border-stone-200)] shadow-md ring-0">
            {ONBOARDING_PROVIDERS.map(item => <SelectItem key={item.id} value={item.id} className={providerOptionClass}>{item.label}</SelectItem>)}
            <SelectSeparator className="mx-1" />
            <SelectItem value="custom" className={providerOptionClass}>自定义接口</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {draft.providerId === 'custom' && <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={labelClass} htmlFor={`${id}-format`}>接口格式</label>
          <select id={`${id}-format`} className={inputClass} disabled={disabled} value={draft.apiFormat} onChange={e => {
            if (isApiFormat(e.target.value)) update({ apiFormat: e.target.value });
          }}>
            {API_FORMATS.map(format => <option key={format.id} value={format.id}>{format.label}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor={`${id}-endpoint`}>API 地址</label>
          <input id={`${id}-endpoint`} type="url" className={inputClass} disabled={disabled} value={draft.baseUrl}
            placeholder={API_FORMATS.find(format => format.id === draft.apiFormat)?.placeholder}
            aria-invalid={error?.field === 'endpoint'} aria-describedby={error?.field === 'endpoint' ? `${id}-endpoint-error` : undefined}
            onChange={e => update({ baseUrl: e.target.value,
              apiKey: sameByokKeyOrigin(draft.baseUrl, e.target.value) ? draft.apiKey : '' })} />
          {fieldError('endpoint')}
        </div>
      </div>}
      {draft.providerId && <>
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className={labelClass} htmlFor={`${id}-key`}>API 密钥</label>
            {provider && <a className={`${linkClass} text-xs`} href={provider.keyUrl} target="_blank" rel="noreferrer">获取 API 密钥 <ExternalLink size={12} aria-hidden /></a>}
          </div>
          <input id={`${id}-key`} type="password" autoComplete="new-password" className={inputClass} disabled={disabled}
            value={draft.apiKey} placeholder={reusableKey ? `已保存 •••• ${saved?.apiKeyTail}` : '粘贴 API 密钥'}
            aria-invalid={error?.field === 'key'} aria-describedby={error?.field === 'key' ? `${id}-key-error` : undefined}
            onChange={e => update({ apiKey: e.target.value })} />
          {fieldError('key')}
          {provider ? <>
            {provider.video && <details className="mt-2 text-xs">
              <summary className={linkClass}>观看获取密钥的短视频</summary>
              <video className="mt-2 w-full rounded-lg" controls preload="none" src={provider.video.src}>
                <track kind="captions" srcLang="zh" label="中文字幕" default src={provider.video.captions} />
              </video>
            </details>}
            <ol className={`mt-2 list-decimal space-y-0.5 pl-4 ${mutedClass}`}>
              <li>打开 {provider.label} 的 API 密钥页面并登录。</li>
              <li>新建一个密钥，复制完整内容。</li>
              <li>回到 MathMover，把密钥粘贴到上方。</li>
            </ol>
          </> : <p className={`mt-1 ${mutedClass}`}>{reusableKey ? '留空会沿用当前地址已保存的密钥。' : '如果端点不要求密钥，可以留空。'}</p>}
        </div>
        <ByokModelField value={draft.model} onChange={value => update({ model: value })} disabled={disabled}
          canFetch={canFetch} fetchHint="请先填写 API 地址和所需密钥" list={models} onFetch={() => void getModels()}
          open={modelsOpen} onOpenChange={setModelsOpen} portalContainer={portal} inputClassName={inputClass}
          error={error?.field === 'model' ? error.message : undefined} />
      </>}
      {error && !error.field && <p role="alert" className={errorClass}>{error.message}</p>}
      {provider && fieldError('endpoint')}
    </div>
    <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--mm-border-stone-200)] px-6 py-4">
      <p className={mutedClass}>{busy ? '请等当前课件生成结束。' : '测试会发出一次简短请求，可能产生少量费用。'}</p>
      <div className="ml-auto flex items-center gap-2">
        <SettingsButton type="button" onClick={saving ? () => {
          testing.current?.abort();
          testing.current = null;
          setSaving(false);
        } : onLater}>{saving ? '取消测试' : '稍后配置'}</SettingsButton>
        <SettingsButton type="submit" variant="default" disabled={disabled || busy || !draft.providerId} aria-busy={saving}>
          {saving && <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden />}
          {saving ? '正在测试模型…' : '测试并启用'}
        </SettingsButton>
      </div>
    </footer>
    {/* 浮层挂载点必须留在间距容器外：弹层插进 space-y-4 会让原末项多出 16px 下边距，把对话框撑高。 */}
    <div ref={setPortal} />
  </form>;
}

function LocalAgentSetup({ onBack, onLater, onDone }: {
  onBack: () => void; onLater: () => void; onDone: (completion: Completion) => void;
}) {
  const { runtimes, detecting, detectionError, refreshRuntimes, busy, selectRuntime, clearFailure } = useAgentRuntimeState();
  const id = useId();
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [testing, setTesting] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); }, []);
  const available = runtimes.filter(runtime => runtime.id !== 'byok' && runtime.usable);
  const runtime = available.find(item => item.id === selected) ?? available[0];
  const guide = runtime && agentGuide(runtime.id);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!runtime || detecting || busy || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setTesting(true);
    try {
      const response = await fetch('/api/agent/test', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ runtimeId: runtime.id }),
      });
      const result = await response.json() as { ok?: boolean; status?: string; message?: string; authStatus?: 'ok' | 'unknown' };
      if (controller.signal.aborted) return;
      if (result.status === 'not-logged-in') throw new Error(`请在终端完成 ${runtime.name} 的登录，然后回来重试。`);
      if (!response.ok || !result.ok) throw new Error(result.message ?? 'Agent 测试失败，请检查登录和配置。');
      if (!selectRuntime(runtime.id, { ...runtime, authStatus: result.authStatus ?? 'unknown', authMessage: result.message })) {
        throw new Error('当前有课件正在生成，请等这一轮结束后重试。');
      }
      clearFailure(runtime.id);
      onDone({ name: runtime.name, api: false });
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Agent 测试失败，请重试。');
    } finally {
      if (!controller.signal.aborted) setTesting(false);
      if (request.current === controller) request.current = null;
    }
  };
  return <form onSubmit={event => void submit(event)}>
    <div className="space-y-3 px-6 pb-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className={labelClass} htmlFor={id}>本机 Agent</label>
        <SettingsButton type="button" disabled={detecting || testing} onClick={() => { setError(''); void refreshRuntimes(); }}>刷新检测</SettingsButton>
      </div>
      <select id={id} className={inputClass} value={runtime?.id ?? ''} disabled={!runtime || detecting || testing} onChange={e => { setSelected(e.target.value); setError(''); }}>
        {!runtime && <option value="">{detecting ? '正在检测…' : '未检测到可用的 Agent'}</option>}
        {available.map(item => <option key={item.id} value={item.id}>{item.name}{item.authStatus === 'missing' ? '（待登录）' : ''}</option>)}
      </select>
      {!runtime && !detecting && <p role="status" className={mutedClass}>{detectionError ? '检测失败，请点击「刷新检测」重试。' : '装好并登录 Agent 后，回来点击「刷新检测」。也可以返回连接模型 API。'}</p>}
      {guide && <p className={mutedClass}>{guide.configure} <a className={linkClass} href={guide.docsUrl} target="_blank" rel="noreferrer">打开配置文档 <ExternalLink size={12} aria-hidden /></a></p>}
      {error && <p role="alert" className={errorClass}>{error}</p>}
      {!error && runtime && <p className={mutedClass}>测试会检查程序和登录状态，启用后可以发送示例验证绘图。</p>}
    </div>
    <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--mm-border-stone-200)] px-6 py-4">
      <SettingsButton type="button" disabled={testing} onClick={onBack}><ArrowLeft size={14} aria-hidden /> 连接模型 API</SettingsButton>
      <div className="ml-auto flex items-center gap-2">
        <SettingsButton type="button" onClick={testing ? () => {
          request.current?.abort();
          request.current = null;
          setTesting(false);
        } : onLater}>{testing ? '取消测试' : '稍后配置'}</SettingsButton>
        <SettingsButton type="submit" variant="default" disabled={!runtime || testing || detecting || busy} aria-busy={testing}>
          {testing && <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden />}
          {testing ? '正在测试 Agent…' : '测试并启用'}
        </SettingsButton>
      </div>
    </footer>
  </form>;
}
