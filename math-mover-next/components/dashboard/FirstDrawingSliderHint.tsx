'use client';

import { ArrowUp } from 'lucide-react';
import '@/hooks/first-drawing-tour.css';

const SIZE = 36;
/** lucide 的 ArrowUp 箭尖在 24 格 viewBox 的第 5 格，换算成实际像素后用来对齐圆点。 */
const TIP = (5 / 24) * SIZE;
/** 圆点半径之外再留一点空隙，箭头上下浮动时不会碰到圆点。 */
const GAP = 14;

/** 首次绘图引导第二步：箭头指着滑块圆点，说明这里可以拖动。纯展示，不拦截鼠标。 */
export default function FirstDrawingSliderHint({ x, y }: { x: number; y: number }) {
  return (
    <span aria-hidden="true" className="mm-first-drawing-hint pointer-events-none absolute z-10"
      style={{ left: x - SIZE / 2, top: y + GAP - TIP }}>
      <ArrowUp size={SIZE} strokeWidth={2.5} />
    </span>
  );
}
