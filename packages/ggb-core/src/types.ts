/**
 * MathMover 领域核心类型 —— 唯一真源。
 *
 * 被 ggb-executor / MCP 工具层 / 评测脚本共同依赖。
 * 前端（math-mover-next）也从这里取，但**只走子路径导出**（`./types` / `./probe`）：
 * 整包 barrel 会把 sop.ts / whitelist.ts 连同 node:fs 拖进浏览器产物。
 * 2026-10-11 已收敛：前端此前的 lib/ggb-audit.ts 与 components/dashboard/types.ts
 * 里的重复定义均已删除。
 *
 * ────────────────────────────────────────────────────────────────────────
 * 三条已裁定的不变量（2026-10-09 作者拍板），改动前请先想清楚：
 *
 *  1. 【真源唯一】`commands: GgbCommand[]` 是唯一权威状态。
 *     objects / sliders / png / audit 全是**派生视图**，随时可从执行器重算，
 *     不持久化（尤其不要塞 localStorage —— 会爆配额也会脏）。
 *     会话崩溃恢复 = 用账本全量重放，不需要快照。
 *
 *  2. 【读写不对称】
 *     写（模型产出）只用一种格式：**全量 GGB 指令清单**。
 *         可机械验证、可回放、可 diff。不做增量 patch 协议。
 *         写**入口**只有一条：编辑工作稿 `construction.ggb.txt`（像改代码）→ `ggb_apply()` 生效。
 *         纯追加时下发走增量（页面不清屏，对象逐个出现），但账本仍是全量。
 *     读（模型感知）用多元通道：结构摘要 + 画布 PNG + 上轮 audit。
 *         光有 commands 文本不足以回答"那条红色虚线是哪条"。
 *
 *  3. 【校验不拦路，也不删行】`ggb_apply` 对工作稿做行级（无效/未知命令）与语义
 *     （动点自洽）自查，**明细回传给 agent，由它自行决定改不改**。
 *     2026-10-15 起不再剔除无效行——剔了 daemon 会把净化后的账本回写工作稿，
 *     agent 刚写的那行就从它自己的文件里消失（apply 是高频动作，等于在它编辑到一半
 *     时抽走它脚下的行）。未知命令在 GeoGebra 里只是执行失败、不生成对象，画布不会脏。
 * ────────────────────────────────────────────────────────────────────────
 */

/** 画板模式。MODE: 指令可覆盖；缺省 2D。 */
export type Mode = '2D' | '3D';

/**
 * 学科类别，决定用哪份专家 prompt（`get_expert_prompt` 的入参）。
 * 2026-10-15 起**不再参与语义检查**——按类别的形状检查已移除。
 * A 函数 / B 平面几何 / C 圆锥曲线 / D 立体几何
 */
export type Category = 'A' | 'B' | 'C' | 'D';

/** 解析后的一条 GGB 指令。 */
export interface GgbCommand {
  /** 原始行文本（保留原样，用于 diff 与回放） */
  raw: string;
  /** 归一化后将送入 evalCommand 的文本（反转义 \" → "，去首尾空白） */
  text: string;
  /** 该行在来源清单中的 0 基序号，用于 stable diff */
  index: number;
  kind: CommandKind;
  /** 定义行的目标对象名；非定义行为 null */
  name: string | null;
}

/**
 * 指令行种类。注意 COLON_DEF 覆盖 `A := (0,0)` 这类冒号定义——
 * 现行 Python 的 DEF_LINE 正则把它误判成 equation，已知缺陷。
 * TS 这边按正确行为实现；原金基线曾锁定过旧错误行为，基线已退役。
 */
export type CommandKind =
  | 'definition'   // E = ... / f(x) = ...
  | 'colon-def'    // A := ...
  | 'property'     // SetColor / SetLineThickness / ShowLabel ...
  | 'mode'         // MODE:2D / MODE:3D
  | 'comment'      // // ...
  | 'blank'
  | 'unknown';

/** 解析整份清单的结果。 */
export interface ParsedCommands {
  commands: GgbCommand[];
  /** 可执行行（已剔除 blank/comment/mode） */
  executable: GgbCommand[];
  /** 会被剔除、不下发的行（含空白/注释/非法） */
  dropped: GgbCommand[];
  mode: Mode;
}

/** 体检发现。前端与 daemon 都消费这个形状，勿再复制第二份。 */
export interface AuditFinding {
  kind: 'missing' | 'undefined';
  name: string;
  line: string;
}

/**
 * 无条件全量体检结果。
 * 为什么必须无条件全量：case-01「假成功」——evalCommand 返回 true 且对象名存在，
 * 但值是 (?,?)（如 `E = (Root(f,2,4), 0)` 把点包成坐标），下游连坐静默失败。
 * 绝不以 evalCommand 返回值当唯一成功判据。
 */
export interface AuditResult {
  findings: AuditFinding[];
  missing: AuditFinding[];
  undefinedObjs: AuditFinding[];
  /** true = getValueString 不可用，未定义检测被跳过 */
  degraded: boolean;
}

/** 滑块/自由数值对象的当前状态。 */
export interface SliderState {
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
  isAnimating?: boolean;
  /**
   * min/max/step 是否为缺省值（-10/10/0.1）而非 applet 实际范围。
   *
   * 2026-10-09 spike 实测：classic applet **没有** `getMin` / `getMax` / `getStep`。
   * 所以范围只能是缺省值，或由模型在生成指令时显式给（如 `slider_t = 2` 的
   * 滑块创建语法带范围）。此标志恒应为 true，留字段以便将来 applet 版本变化时扩展。
   */
  rangeIsDefault?: boolean;
}

/** 画板上一个对象的结构摘要条目——模型感知的核心通道之一。 */
export interface ObjectSummary {
  name: string;
  type: string;               // point / line / function / numeric / text / ...
  /** getValueString 结果；未定义对象会含 ? / undefined 标记 */
  value: string | null;
  /** 是否自由对象（可拖动） */
  independent: boolean;
}

/**
 * PNG 通道来源，用于回归比对与降级诊断。
 *
 * 2026-10-09 spike 实测（headless Chrome + swiftshader）：
 *   - `applet-export`：**不存在**。classic applet 的 api 面没有 `exportPNG`
 *     （计划原文设想的主通道是错的，已证伪）。
 *   - `host-screenshot`：**唯一可用通道，且渲染完全正确**（线/点/标签/曲线颜色
 *     与用户所见同源同帧）。这是主通道，不是兜底。
 *   - `get-base64`：**不是图片通道**。getBase64() 返回 GeoGebra 构造数据
 *     （base64 的 .ggb），用 setBase64() 回灌；解图会失败。
 *
 * 结论：PNG 感知契约守住，但走宿主截屏。适配器抽象（page.screenshot /
 * webContents.capturePage）因此成为**正式通道**而非降级路径。
 */
export type PngSource = 'canvas-to-data-url' | 'host-screenshot' | 'applet-export' | 'get-base64';

export interface PngResult {
  /** dataURL 的 base64 段（不含 `data:image/png;base64,` 前缀） */
  base64: string | null;
  source: PngSource | null;
  width: number | null;
  height: number | null;
  /**
   * 是否非空白。软渲染下 canvas 合成失败会出全白/全黑图，
   * 用采样像素方差判定；false 必须降级，绝不静默给模型一张白图。
   */
  nonBlank: boolean | null;
  degradedReason?: string;
}

/**
 * 页面采集的**原始**状态契约 —— WebSocket 桥的返回形状。
 *
 * 这里刻意是原始形状（objects 是 Record、没有 audit/diff）：页面只负责采集，
 * 结构化与智能由 tools.ts 在此之上完成。前端（ggb-bridge.ts）与 daemon
 * （bridge-client.ts / tools.ts）共用这一份，勿再复制第二份。
 *
 * 注意 `pngSource` 是**页面侧**的窄联合（页面只可能报这两种），与上面
 * `PngSource`（工具层的多元通道）不是同一个概念，不要合并。
 */
export interface RawState {
  /** 真源：当前已提交的全量指令清单（账本原样） */
  commands: string[];
  /** getAllObjectNames 原样 */
  names: string[];
  /** { name: { type, value, independent } } */
  objects: Record<string, { type: string; value: string | null; independent: boolean }>;
  /** 滑块探测（numeric + independent） */
  sliders: Array<{ name: string; value: number }>;
  /** canvas.toDataURL 的 base64 段（不含 dataURL 前缀），失败为 null */
  png: string | null;
  /**
   * PNG 来源，供降级诊断。名字用**工具层那套**（见上面的 `PngSource`）：
   * 页面采集的原始值会直接填进 `PngResult.source`，两边各叫一个名字会在那一处
   * 类型对不上（而且读的人也无从知道「ggb-export」等于「get-base64」）。
   */
  pngSource: 'canvas-to-data-url' | 'get-base64' | 'none';
  generation: number;
}

export interface RawApplyResult {
  applied: string[];
  /** 补漏后仍未成功，或体检确认没有建立对象的行。 */
  failedFirstPass: string[];
  durationMs: number;
  /** 宿主执行器在回放后得到的体检结果；旧宿主可缺省。 */
  audit?: AuditResult;
  /** 重放后立刻回一份状态，省一次往返 */
  state: RawState;
}

/** 宿主执行器一次回放的完整回执。 */
export interface CommandExecutionResult {
  applied: string[];
  /** 补漏后仍未成功，或体检确认没有建立对象的行。 */
  failedFirstPass: string[];
  audit: AuditResult;
}

/** Stored with the revision payload; manual names are never replaced by AI titles. */
export type CoursewareTitleSource = 'placeholder' | 'agent' | 'manual';

/**
 * 跨进程课件库契约 —— daemon 的 SQLite 存储与前端客户端共用。
 *
 * **不是 GGB 领域**，暂寄此处（为它单开一个包为时过早）。
 * 字段与 coursewares 表一一对应。
 * （2026-10-11 移除 category：课件名不绑分类——产品不止题图→GGB 一条链路，
 *   那条只是核心应用场景。类别只留在消息 meta 上展示，不落到课件记录。）
 */
export interface CoursewareSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  revision: number;
  /** 归档时间；未归档为 null。删除会永久移除记录。 */
  archived_at: string | null;
  /** Sidebar organization is independent of content revisions and autosaves. */
  pinned_at?: string | null;
  project_id?: string | null;
}

export interface CoursewareProject {
  id: string;
  name: string;
  created_at: string;
  revision: number;
}

/**
 * 课件库错误。两端各自抛出、各自捕获，**不跨进程传输**
 * （对面收到的是 `{ error }` JSON，不是这个类的实例）。
 * 此前 daemon 叫 LibraryError、前端叫 CoursewareError，两份类体逐字相同。
 */
export class CoursewareError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/**
 * 一次 `ggb_get_state` 的完整返回 —— **多元感知通道**。
 *
 * 用法约定：`commands` 是真源（账本原样 echo，不重跑 parse，保证幂等）；
 * 其余都是从执行器现场重算的派生视图。
 */
export interface BoardState {
  /** 真源：当前已提交的全量指令清单（账本原样） */
  commands: string[];
  /** 派生：对象结构摘要 */
  objects: ObjectSummary[];
  /** 派生：滑块状态 */
  sliders: SliderState[];
  /** 派生：画布截图 */
  png: PngResult;
  /** 派生：对当前账本的体检 */
  audit: AuditResult;
  mode: Mode;
  /** 账本代数，每次全量替换 +1；用于判断状态是否已变 */
  generation: number;
  /** 本次调用是否出现降级；明细见 degradedReasons */
  degraded: boolean;
  degradedReasons: string[];
}

/** 两次账本之间的语义化差异——用于"说清改了什么"，零成本且必对。 */
export interface DiffEntry {
  op: 'added' | 'removed' | 'changed';
  /** 对象名；属性行等无名行归入其所属对象或用行文本作键 */
  name: string | null;
  before: string | null;
  after: string | null;
}

export interface DiffResult {
  entries: DiffEntry[];
  /** 一句话中文摘要，供 agent 直接转述给用户 */
  summary: string;
  unchangedCount: number;
}

/** 执行器回放一条指令的单次尝试结果。 */
export interface ApplyResult {
  applied: string[];
  /** 补漏后仍未成功，或体检确认没有建立对象的行。 */
  failedFirstPass: string[];
  durationMs: number;
  audit: AuditResult;
  degraded: boolean;
  degradedReasons: string[];
}

/**
 * 执行器宿主接缝 —— **这是冻结的边界**。
 * 今天 = Playwright 驱 headless Chromium；明天 = Electron 隐藏 BrowserWindow。
 * 迁移只换实现，工具签名永远看不到传输层。
 */
export interface GgbExecutor {
  readonly id: 'playwright' | 'electron' | 'web';
  init(opts: { mode: Mode }): Promise<void>;
  /** 全量覆盖：清空画板后重放。`commands` 为新的账本内容。 */
  apply(commands: string[], opts?: { mode?: Mode }): Promise<ApplyResult>;
  getState(opts: { png?: boolean; pngMaxEdge?: number }): Promise<BoardState>;
  reset(): Promise<void>;
  /** 健康探针。注意：探针对象用后必须 Delete，否则污染 getAllObjectNames/滑块探测 */
  ping(): Promise<boolean>;
  dispose(): Promise<void>;
}

/** 执行器不可用时的错误码。 */
export const GGB_ERROR = {
  /** 资产不可用：离线且本地 vendoring 未命中。快速失败，不挂 1 分钟。 */
  ASSETS_UNAVAILABLE: 'GGB_ASSETS_UNAVAILABLE',
  /** applet 就绪握手超时 */
  BOOT_TIMEOUT: 'GGB_BOOT_TIMEOUT',
  /** 页面崩溃/关闭 */
  SESSION_DEAD: 'GGB_SESSION_DEAD',
} as const;
