/**
 * 页面侧 GGB 桥 —— 把活画布的原始能力暴露给外部工具。
 *
 * 设计原则（刻意薄）：这里**只做原始访问**，不做体检/解析/diff 等智能。
 * 智能留在 daemon（packages/daemon），由它调 @mathmover/ggb-core 组装结构。
 * 好处：math-mover-next 不必跨包依赖 workspace，页面保持可独立运行的 web 形态。
 *
 * 两个通道：
 *   ① window.__mmGgb  —— 同进程/无头浏览器可直接调（Playwright、Electron 隐藏窗口）
 *   ② WebSocket      —— 本地 daemon 反向调用（agent 那一侧）
 *
 * 只绑 127.0.0.1 的 daemon；工作台通过同源接口获取一次性窗口绑定票据。
 */

import type { GeoGebraApi } from '@/components/dashboard/types';
import { connectGgbDaemon, type GgbConnectionStatus } from './ggb-connection';
import { noteRenderTrouble } from './render-trouble';
import { auditConstruction } from '@mathmover/ggb-core/probe';
import { commandAcceptsFalse, commandMustNotRetry, reconcileCommandResults } from '@mathmover/ggb-core/execution';
// 页面侧与 daemon 共用同一份原始状态契约。只走 /types 子路径，不从整包引
// （barrel 会把 sop/whitelist 连同 node:fs 拖进浏览器产物）。
import type { AuditResult, CommandExecutionResult, RawState, RawApplyResult } from '@mathmover/ggb-core/types';

/** 页面持有的账本：真源。派生视图由 daemon 现场重算。 */

interface Bridge {
  version: 1;
  ping(): boolean;
  getState(): Promise<RawState>;
  /**
   * @param commands 要执行的行。增量模式下只是**新增行**（页面不清屏）
   * @param incremental true = 不清空画布，把新行叠加上去（对象逐个出现）
   * @param ledger 增量时的**完整**账本（唯一真源）；缺省 = commands
   */
  apply(payload: { commands: string[]; incremental?: boolean; ledger?: string[] }): Promise<RawApplyResult>;
  reset(): void;
  setLedger(commands: string[]): void;
}

const BRIDGE_KEY = '__mmGgb';

/**
 * 等画布真正画完再取图。
 *
 * 为什么要等：GeoGebra 的 `evalCommand` 是同步的，但**绘制是异步的**。
 * 命令刚执行完就 `toDataURL()`，拿到的可能是还没画上对象的空白坐标系——
 * 实测中 agent 就收到过这样的空图，误以为"几何对象没被画进导出图"。
 *
 * ⚠ 但**绝不能只等 rAF**：后台标签页/无头浏览器里 requestAnimationFrame
 * 可能永不触发，"等绘制"会变成"等死"（实测把 apply 拖到 60s 超时）。
 * 所以 rAF 与硬超时**竞速**：先到者取胜，等待时间有上界。
 */
async function settlePaint(): Promise<void> {
  const RACE_LIMIT_MS = 300;

  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      requestAnimationFrame(() => requestAnimationFrame(done));
    } catch {
      done();
    }
    // 硬上界：无论 rAF 是否触发，最多等 RACE_LIMIT_MS
    setTimeout(done, RACE_LIMIT_MS);
  });

  // 再补一个短延时，兜住软渲染下更慢的合成
  await new Promise<void>((r) => setTimeout(r, 120));
}

/** 画布取图：优先用 GeoGebra 原生导出，回退到 canvas 像素。 */
function capturePng(api: GeoGebraApi, root: ParentNode): { png: string | null; source: RawState['pngSource'] } {
  // GeoGebra 原生导出：不依赖 canvas 缓冲区，3D 视图也能拿到正确图像。
  if (typeof api?.getPNGBase64 === 'function') {
    try {
      const b64 = api.getPNGBase64(1, false);
      if (b64 && b64.length > 100) return { png: b64, source: 'get-base64' };
    } catch { /* fallthrough */ }
  }
  try {
    // Only inspect this applet: a background task must never capture the
    // selected courseware's canvas when native PNG export is unavailable.
    const candidates = [
      root.querySelector('#ggb canvas'),
      root.querySelector('#ggb-element canvas'),
      root.querySelector('.GeoGebraFrame canvas'),
      root.querySelector('.appletParameters canvas'),
    ].filter(Boolean) as HTMLCanvasElement[];

    if (candidates.length === 0) {
      const all = [...root.querySelectorAll('canvas')] as HTMLCanvasElement[];
      all.sort((a, b) => b.width * b.height - a.width * a.height);
      if (all[0]) candidates.push(all[0]);
    }

    for (const canvas of candidates) {
      if (typeof canvas.toDataURL !== 'function') continue;
      const url = canvas.toDataURL('image/png');
      // 空 canvas 会给出极短的 dataURL；极小的 canvas 也不该当画布
      if (url && url.length > 100 && canvas.width > 100 && canvas.height > 100) {
        return { png: url.slice(url.indexOf(',') + 1), source: 'canvas-to-data-url' };
      }
    }
  } catch {
    // fallthrough
  }
  // 备胎：整页截屏由宿主提供（Electron webContents.capturePage / Playwright screenshot）。
  // 页面内拿不到，这里只能如实报 none，由 daemon 决定是否降级。
  return { png: null, source: 'none' };
}

/**
 * 盯住画布的 WebGL 上下文。
 *
 * 3D 视图整块变白、而 kernel 里对象都在（`ggb_get_state` 有对象、`getPNGBase64` 却全白）时，
 * 头号嫌疑就是**上下文丢失**：浏览器在显存紧张或驱动重启时回收 WebGL 上下文，画面就没了，
 * GeoGebra 的 kernel 不受影响；再 apply 一次（重绘）往往就回来——实测现场正是这个形状。
 *
 * `preventDefault()` 是声明「我要这个上下文回来」，不调它浏览器可能不给恢复；
 * 恢复后顺手让 GeoGebra 重绘一帧（不调也无妨，下一次绘制会自己来）。
 */
function watchCanvasContext(api: GeoGebraApi, root: ParentNode): void {
  const attach = () => {
    for (const canvas of root.querySelectorAll('canvas')) {
      const tagged = canvas as HTMLCanvasElement & { __mmContextWatched?: boolean };
      if (tagged.__mmContextWatched) continue;
      tagged.__mmContextWatched = true;
      canvas.addEventListener('webglcontextlost', (event) => {
        event.preventDefault();   // 声明想要恢复
        noteRenderTrouble('webgl-context-lost', { canvas: [canvas.width, canvas.height] });
      }, false);
      canvas.addEventListener('webglcontextrestored', () => {
        noteRenderTrouble('webgl-context-restored');
        try { api.refreshViews?.(); } catch { /* 下一次绘制会自己来 */ }
      }, false);
    }
  };

  attach();
  // 画布可能在 applet 就绪之后才挂上（各视图是懒创建的），隔几拍再补挂
  setTimeout(attach, 2000);
  setTimeout(attach, 6000);
}

/**
 * 采集派生视图。**取图前必须等画布绘制完成**——否则会拍到空白坐标系。
 */
async function collectState(
  api: GeoGebraApi,
  ledger: string[],
  generation: number,
  root: ParentNode,
): Promise<RawState> {
  const names = (() => {
    try {
      return (api.getAllObjectNames?.() as string[]) || [];
    } catch {
      return [];
    }
  })();

  const objects: RawState['objects'] = {};
  const sliders: RawState['sliders'] = [];
  for (const name of names) {
    let type = '?';
    let value: string | null = null;
    let independent = false;
    try { type = api.getObjectType?.(name) ?? '?'; } catch {}
    try { value = api.getValueString?.(name) ?? null; } catch {}
    try { independent = api.isIndependent?.(name) ?? false; } catch {}
    objects[name] = { type, value, independent };
    if (type === 'point' && api.isMoveable) {
      try { objects[name].movable = api.isMoveable(name); } catch { /* Older applets may not expose this. */ }
    }
    if (type === 'numeric' && independent) {
      let v = Number.NaN;
      try { v = api.getValue?.(name) ?? Number.NaN; } catch {}
      sliders.push({ name, value: v });
    }
  }

  await settlePaint();

  const { png, source } = capturePng(api, root);
  return { commands: [...ledger], names, objects, sliders, png, pngSource: source, generation };
}

/**
 * 挂载桥。在 appletOnLoad 之后调用一次。
 *
 * @param api    GeoGebra api 实例
 * @param opts.getLedger       当前账本的读取函数（通常接 useGgbSession 的 lastExecutedCommands）
 * @param opts.onLedgerChange  账本变更通知
 * @param opts.applyCommands   **执行器委托**。传入后回放走它，而不是桥自带的实现。
 *   为什么要这个：宿主（如 dashboard）的业务状态挂在 useGgbSession 里（滑块、账本、体检），
 *   若桥自己直接 evalCommand，两条执行路径会打架、状态不同步。
 *   把执行委托给宿主既有路径，状态才保持单一来源。
 * @param opts.wsUrl           可选，daemon 的 WebSocket 地址（默认 ws://127.0.0.1:8787）
 */
export function attachGgbBridge(
  api: GeoGebraApi,
  opts: {
    getLedger: () => string[];
    onLedgerChange?: (commands: string[]) => void;
    applyCommands?: (payload: { commands: string[]; incremental?: boolean; ledger?: string[] }) => Promise<CommandExecutionResult>;
    wsUrl?: string;
    windowId?: string;
    onConnectionChange?: (status: GgbConnectionStatus) => void;
    active?: () => boolean;
    canvasRoot?: HTMLElement;
    /** Alternative host transport; the same executor and state collector stay authoritative. */
    transport?: (request: (op: string, args?: unknown) => Promise<unknown>) => { close: () => void; reconnect: () => void };
  },
) {
  let generation = 0;
  const canvasRoot = opts.canvasRoot ?? document;

  const bridge: Bridge = {
    version: 1,
    ping: () => true,
    getState: () => collectState(api, opts.getLedger(), generation, canvasRoot),
    apply: async (payload) => {
      const commands = payload.commands ?? [];
      const incremental = payload.incremental === true;
      // 账本永远是完整清单：增量时页面只执行新行，但真源必须是全量
      const ledger = payload.ledger ?? commands;
      const t0 = performance.now();
      let applied: string[] = [];
      let failedFirstPass: string[] = [];
      let audit: AuditResult;

      if (opts.applyCommands) {
        // 委托给宿主既有的执行路径（保持业务状态单一来源）
        const r = await opts.applyCommands({ commands, incremental, ledger });
        applied = r.applied;
        failedFirstPass = r.failedFirstPass;
        audit = r.audit;
      } else {
        // 桥自带的最小实现（无宿主时兜底）
        // 增量模式**不清屏**——新对象直接叠在现有图上，这是「一点点长出来」的关键
        if (!incremental) {
          try { api.newConstruction(); } catch {}
          try {
            if (typeof api.setPerspective === 'function') api.setPerspective('G');
            if (typeof api.setAxesVisible === 'function') api.setAxesVisible(true, true);
            if (typeof api.setGridVisible === 'function') api.setGridVisible(true);
          } catch {}
        }

        const executable = commands.filter((raw) => {
          const line = raw.trim();
          return line && !line.startsWith('//') && !line.startsWith('MODE:');
        });
        const objectNames = (): string[] | null => {
          try {
            return api.getAllObjectNames?.() ?? [];
          } catch {
            return null;
          }
        };
        const failedAfterRetry: string[] = [];

        // 属性与取景命令成功时也可能返回 false；共享判据会核对属性目标是否存在。
        for (const raw of executable) {
          const line = raw.trim();
          const clean = line.replace(/\\"/g, '"');
          try {
            const ok = api.evalCommand(clean);
            if (ok === false && !commandAcceptsFalse(line, objectNames())) failedAfterRetry.push(raw);
          } catch {
            failedAfterRetry.push(raw);
          }
        }

        if (failedAfterRetry.length > 0) {
          await new Promise((r) => setTimeout(r, 300));
          const retryable = failedAfterRetry.filter((line) => !commandMustNotRetry(line));
          const notRetryable = failedAfterRetry.filter((line) => commandMustNotRetry(line));
          failedAfterRetry.length = 0;
          failedAfterRetry.push(...notRetryable);
          for (const raw of retryable) {
            const line = raw.trim();
            try {
              const ok = api.evalCommand(line.replace(/\\"/g, '"'));
              if (ok === false && !commandAcceptsFalse(line, objectNames())) failedAfterRetry.push(raw);
            } catch {
              failedAfterRetry.push(raw);
            }
          }
        }

        try {
          api.refreshViews?.();
          api.recalcDisplay?.();
        } catch {}

        audit = auditConstruction(api, ledger);
        ({ applied, failedFirstPass } = reconcileCommandResults(executable, failedAfterRetry, audit));
      }

      generation += 1;
      opts.onLedgerChange?.(ledger);

      return {
        applied,
        failedFirstPass,
        durationMs: Math.round(performance.now() - t0),
        audit,
        state: await collectState(api, ledger, generation, canvasRoot),
      };
    },
    reset: () => {
      try { api.newConstruction(); } catch {}
      generation += 1;
      opts.onLedgerChange?.([]);
    },
    setLedger: (commands) => {
      generation += 1;
      opts.onLedgerChange?.(commands);
    },
  };

  const activate = () => { (window as unknown as Record<string, unknown>)[BRIDGE_KEY] = bridge; };
  if (opts.active?.() !== false) activate();
  watchCanvasContext(api, canvasRoot);

  // —— WebSocket 通道：daemon 反向调用 ——
  const request = async (op: string, args?: unknown): Promise<unknown> => {
    switch (op) {
      case 'ping': return true;
      case 'getState': return bridge.getState();
      case 'apply': {
        const a = (args ?? {}) as { commands?: string[]; incremental?: boolean; ledger?: string[] };
        return bridge.apply({ commands: a.commands ?? [], incremental: a.incremental, ledger: a.ledger });
      }
      case 'reset': bridge.reset(); return true;
      default: throw new Error(`未知操作: ${op}`);
    }
  };
  const connection = opts.transport ? opts.transport(request) : connectGgbDaemon({
    windowId: opts.windowId,
    wsUrl: opts.wsUrl ?? 'ws://127.0.0.1:8787',
    onStatus: opts.onConnectionChange,
    onMessage: async (ev, socket) => {
      let msg: { id?: string; op?: string; args?: unknown } = {};
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (!msg?.id || !msg.op) return;

      const reply = (payload: unknown) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: msg.id, payload })); };
      const fail = (error: string) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: msg.id, error })); };

      try {
        reply(await request(msg.op, msg.args));
      } catch (e) {
        fail(String(e instanceof Error ? e.message : e));
      }
    },
  });

  return Object.assign(() => {
    connection.close();
    const globals = window as unknown as Record<string, unknown>;
    if (globals[BRIDGE_KEY] === bridge) delete globals[BRIDGE_KEY];
  }, { reconnect: connection.reconnect, activate });
}
