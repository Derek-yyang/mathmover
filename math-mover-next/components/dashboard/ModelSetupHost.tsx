'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { desktopBridge } from '@/lib/desktop-bridge';
import { OPEN_MODEL_SETUP_EVENT } from '@/lib/model-onboarding';
import ModelSetupDialog from './ModelSetupDialog';

export default function ModelSetupHost() {
  const [request, setRequest] = useState<{ welcome: boolean } | null>(null);
  const router = useRouter();

  useEffect(() => {
    if (!desktopBridge()) return;
    const open = (event: Event) => {
      const { welcome } = (event as CustomEvent<{ welcome?: boolean }>).detail ?? {};
      setRequest(current => current ?? { welcome: Boolean(welcome) });
    };
    window.addEventListener(OPEN_MODEL_SETUP_EVENT, open);
    const url = new URL(window.location.href);
    // Defer consumption so StrictMode can replay this effect before opening the dialog.
    const timer = url.searchParams.get('onboarding') === '1' ? window.setTimeout(() => {
      const current = new URL(window.location.href);
      if (current.searchParams.get('onboarding') !== '1') return;
      current.searchParams.delete('onboarding');
      window.history.replaceState(null, '', current);
      setRequest(previous => previous ?? { welcome: true });
    }, 0) : undefined;
    return () => {
      window.removeEventListener(OPEN_MODEL_SETUP_EVENT, open);
      window.clearTimeout(timer);
    };
  }, []);

  if (!request) return null;
  return <ModelSetupDialog welcome={request.welcome} onClose={() => setRequest(null)} onTryDrawing={() => {
    setRequest(null);
    router.push('/dashboard?action=new&example=first-drawing');
  }} />;
}
