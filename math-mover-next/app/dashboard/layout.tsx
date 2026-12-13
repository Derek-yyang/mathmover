import { Suspense } from 'react';
import DashboardSidebar from '../../components/DashboardSidebar';
import { SidebarStateProvider } from '@/components/dashboard/SidebarState';
import { AgentRuntimeProvider } from '@/components/dashboard/AgentRuntimeState';
import { ReleaseNotesHost } from '@/components/dashboard/ReleaseNotesHost';
import ModelSetupHost from '@/components/dashboard/ModelSetupHost';

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <SidebarStateProvider>
      <AgentRuntimeProvider>
      <ReleaseNotesHost />
      <ModelSetupHost />
      <div className="flex h-[calc(100dvh-var(--desktop-titlebar-height,0px))] min-h-0 w-full bg-[var(--mm-canvas-shell)] overflow-hidden">
        {/* 左侧固定宽度侧栏，可收起，不拖动宽度。 */}
        <Suspense fallback={null}>
          <DashboardSidebar />
        </Suspense>
        {/* 右侧动态内容区 */}
        <div className="flex-1 relative h-full min-w-0 overflow-hidden">
          <Suspense fallback={null}>
            {/* 交互画布不能在缩放动画中初始化，否则引擎会缓存错误的像素比例。 */}
            {children}
          </Suspense>
        </div>
      </div>
      </AgentRuntimeProvider>
    </SidebarStateProvider>
  );
}
