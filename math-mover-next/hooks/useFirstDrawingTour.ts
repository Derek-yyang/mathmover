'use client';

import { useCallback, useEffect, useState, type RefObject } from 'react';
import 'driver.js/dist/driver.css';
import './first-drawing-tour.css';
import type { GeoGebraApi } from '@/components/dashboard/types';

export function useFirstDrawingTour({ enabled, workspace, api, readyToSend, running }: {
  enabled: boolean;
  workspace: RefObject<HTMLDivElement | null>;
  api: GeoGebraApi | null;
  readyToSend: boolean;
  running: boolean;
}) {
  const [stage, setStage] = useState<'compose' | 'waiting' | 'completed' | 'closed'>('compose');
  const [sliderHint, setSliderHint] = useState<SliderHint | null>(null);
  const begin = useCallback(() => {
    if (enabled) setStage(current => current === 'compose' ? 'waiting' : current);
  }, [enabled]);

  // 绘图示例进行中：让更新说明之类的弹窗先别插进来，示例完成或关闭后再放行。
  // 只有正在进行示例的工作区才标记；别的（已切走的）工作区卸载时不能把标记抹掉。
  useEffect(() => {
    if (!enabled || (stage !== 'compose' && stage !== 'waiting')) return;
    document.body.classList.add('mm-drawing-tour');
    return () => document.body.classList.remove('mm-drawing-tour');
  }, [enabled, stage]);

  useEffect(() => {
    if (!enabled || stage === 'completed' || stage === 'closed' || running) return;
    const composing = stage === 'compose';
    const target = workspace.current?.querySelector(composing ? '[data-slot="problem-composer"]' : '[data-slot="board-surface"]');
    if (!target || (composing && !readyToSend)) return;

    let initial: number | undefined;
    if (!composing) {
      if (!api || !api.getXML?.('a')?.match(/<slider\b/) || api.getVisible?.('a') === false) return;
      const hasCurve = api.getAllObjectNames().some(name => ['function', 'conic'].includes(api.getObjectType(name)));
      if (!hasCurve) return;
      initial = api.getValue('a');
      if (!Number.isFinite(initial)) return;
    }

    let cancelled = false;
    let destroy: (() => void) | undefined;
    const watchSlider = (name: string) => {
      if (name === 'a' && api && api.getValue('a') !== initial) setStage('completed');
    };
    if (!composing) api?.registerUpdateListener(watchSlider);

    void import('driver.js').then(({ driver }) => {
      if (cancelled || !target.isConnected) return;
      const tour = driver({
        animate: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        overlayOpacity: 0.35,
        stagePadding: 3,
        stageRadius: 12,
        popoverClass: 'mm-first-drawing',
        closeBtnLabel: '关闭绘图提示',
        overlayClickBehavior: 'none',
        scrollIntoView: false,
        focus: 'none',
        allowPageInteraction: !composing,
        onDestroyed: (_element, _step, { reason }) => {
          if (!cancelled && reason !== 'api') setStage('closed');
        },
      });
      destroy = () => tour.destroy();
      tour.highlight({
        element: target,
        popover: composing ? {
          side: 'top', align: 'end', title: '发送示例题目', showButtons: ['close'],
          description: '示例题已填入。发送后，生成的图形会显示在画板上。',
        } : {
          side: 'right', align: 'start', title: '调整图形参数', showButtons: ['close'],
          description: '拖动滑块 a，调整抛物线的开口大小和方向。',
        },
      });
      if (composing) (target.querySelector('textarea') as HTMLTextAreaElement | null)?.focus();
      else if (api) setSliderHint(readSliderHint(api, target));
    }).catch(() => { /* The workspace stays usable if the optional spotlight fails to load. */ });

    return () => {
      cancelled = true;
      destroy?.();
      setSliderHint(null);
      if (!composing) api?.unregisterUpdateListener(watchSlider);
    };
  }, [api, enabled, readyToSend, running, stage, workspace]);

  return { begin, completed: enabled && stage === 'completed', sliderHint };
}

/** 滑块圆点在画板表面坐标系里的位置（CSS 像素），用来摆放指示箭头。 */
type SliderHint = { x: number; y: number };

/**
 * 滑块没有可查询的屏幕包围盒（这个 applet 不暴露 `getBoundingBox`），所以从它的 XML 读位置：
 * 绝对屏幕定位的滑块，`x`、`y` 是画布左上角起算的像素，`width` 是轨道长度。
 * 圆点按当前值在轨道上的比例定位；读不到或不是绝对定位时不显示箭头，免得指错地方。
 */
function readSliderHint(api: GeoGebraApi, surface: Element): SliderHint | null {
  const slider = /<slider\b([^>]*)>/.exec(api.getXML?.('a') ?? '')?.[1];
  if (!slider || !/\babsoluteScreenLocation="true"/.test(slider)) return null;
  const attr = (name: string) => Number(new RegExp(`\\b${name}="([^"]+)"`).exec(slider)?.[1]);
  const min = attr('min');
  const max = attr('max');
  const width = attr('width');
  const left = attr('x');
  const top = attr('y');
  const value = api.getValue('a');
  if (![min, max, width, left, top, value].every(Number.isFinite) || max <= min || width <= 0) return null;
  const surfaceRect = surface.getBoundingClientRect();
  const canvasRect = surface.querySelector('canvas')?.getBoundingClientRect() ?? surfaceRect;
  const ratio = Math.min(1, Math.max(0, (value - min) / (max - min)));
  return {
    x: canvasRect.left - surfaceRect.left - surface.clientLeft + left + width * ratio,
    y: canvasRect.top - surfaceRect.top - surface.clientTop + top,
  };
}
