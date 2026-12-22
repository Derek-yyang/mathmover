'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { desktopBridge } from '@/lib/desktop-bridge';
import { OPEN_MODEL_SETUP_EVENT } from '@/lib/model-onboarding';
import ModelSetupDialog from './ModelSetupDialog';

export default function ModelSetupHost() {
  const [request, setRequest] = useState<{ welcome: boolean } | null>(null);
  const [launching, setLaunching] = useState(false);
  const router = useRouter();
  const handleReady = useCallback(() => setLaunching(false), []);

  useEffect(() => {
    if (!desktopBridge()) return;
    const open = (event: Event) => {
      const { welcome } = (event as CustomEvent<{ welcome?: boolean }>).detail ?? {};
      setRequest(current => current ?? { welcome: Boolean(welcome) });
    };
    window.addEventListener(OPEN_MODEL_SETUP_EVENT, open);
    const url = new URL(window.location.href);
    const launched = url.searchParams.get('onboarding') === '1';
    if (launched) setLaunching(true);
    // Defer consumption so StrictMode can replay this effect before opening the dialog.
    const timer = launched ? window.setTimeout(() => {
      const current = new URL(window.location.href);
      if (current.searchParams.get('onboarding') !== '1') { setLaunching(false); return; }
      current.searchParams.delete('onboarding');
      window.history.replaceState(null, '', current);
      setRequest(previous => previous ?? { welcome: true });
    }, 0) : undefined;
    return () => {
      window.removeEventListener(OPEN_MODEL_SETUP_EVENT, open);
      window.clearTimeout(timer);
    };
  }, []);

  // 启动引导从发现参数到弹窗出现之间要读一次本机配置。这段时间先占住，别让更新说明抢先弹出。
  useEffect(() => {
    if (!launching) return;
    document.body.setAttribute('data-mm-guide-pending', '');
    return () => document.body.removeAttribute('data-mm-guide-pending');
  }, [launching]);

  if (!request) return null;
  return <ModelSetupDialog welcome={request.welcome} onReady={handleReady} onClose={() => setRequest(null)} onTryDrawing={() => {
    setRequest(null);
    router.push('/dashboard?action=new&example=first-drawing');
  }} />;
}
