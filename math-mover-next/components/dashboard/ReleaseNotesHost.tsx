'use client';

import { useEffect, useState } from 'react';
import { desktopBridge } from '@/lib/desktop-bridge';
import { useAgentRuntimeState } from './AgentRuntimeState';
import { hasReleaseNotes, ReleaseNotesDialog } from './ReleaseNotesDialog';
import { RELEASE_NOTES_SEEN_EVENT } from '@/lib/release-notes';

/** Mounted once for the dashboard, outside retained courseware workspaces. */
export function ReleaseNotesHost() {
  const [version, setVersion] = useState('');
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);
  const { busy } = useAgentRuntimeState();
  useEffect(() => {
    const acknowledge = (event: Event) => {
      if ((event as CustomEvent<string>).detail === version) setPending(false);
    };
    window.addEventListener(RELEASE_NOTES_SEEN_EVENT, acknowledge);
    return () => window.removeEventListener(RELEASE_NOTES_SEEN_EVENT, acknowledge);
  }, [version]);
  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge?.getReleaseNotesState) return;
    let active = true;
    void bridge.getReleaseNotesState().then(state => {
      if (!active) return;
      if (state.onboarding) {
        // Setup takes priority on a new installation, including after refresh.
        void bridge.acknowledgeReleaseNotes?.(state.version).catch(() => {});
        return;
      }
      if (state.shouldShow && hasReleaseNotes(state.version)) {
        setVersion(state.version);
        setPending(true);
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!pending || busy) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // 别的弹窗开着、使用引导还在准备、或绘图示例进行中时先不弹，避免打断。
    const blocked = () => !!document.querySelector('[data-mm-modal-overlay], [data-mm-guide-pending]')
      || document.body.classList.contains('mm-drawing-tour');
    const schedule = () => {
      if (blocked()) {
        clearTimeout(timer);
        timer = undefined;
        return;
      }
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        // 等待期间又出现了弹窗或示例引导：这次不弹，等页面下一次变化再排。
        if (blocked()) return;
        setPending(false);
        setOpen(true);
      }, 800);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    schedule();
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, [pending, busy]);
  return <ReleaseNotesDialog open={open} version={version} onOpenChange={setOpen} />;
}
