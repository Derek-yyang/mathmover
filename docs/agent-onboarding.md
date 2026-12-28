# Agent 接入门槛：Pi、外部 CLI 与 BYOK

MathMover 现在有两条本地 Agent 通路和一条在线通路。内置 Agent 使用 Pi Agent Core，
外部 Agent 继续兼容 Claude Code、Codex 与 dsh。三条通路共用 Agent 事件契约、画板工具
和数学领域知识，但它们的传输方式与凭据边界不同。

## 内置 Pi Agent

内置入口位于 `math-mover-next/lib/server/pi-agent.ts`，Provider 适配位于
`math-mover-next/lib/server/pi-provider.ts`。Pi 在本地和在线版都直接调用共享的
进程内工具，不需要安装 CLI。

- 本地接口由 `math-mover-next/app/api/agent/route.ts` 提供 NDJSON 事件流。
- 在线接口由 `math-mover-next/online/app/api/run/route.ts` 提供 WebSocket。
- 图片以模型协议支持的内联格式传入。
- 工具调用最多运行 24 个 Pi turn，达到上限时保留已经产生的安全事件。
- 工具只能访问受管的课件工作稿和当前画板，不能执行任意命令或读写任意文件。

BYOK 配置保存在应用数据目录的 `byok.json`。界面只回显是否配置和密钥尾部，完整密钥
不会回传到浏览器、课件备份或日志。在线版的自带密钥只保存在当前页面内存和本轮请求中。

## 外部 CLI

`packages/agent-runtime/src/resolve.ts` 负责检测 Claude Code、Codex 和 dsh。检测顺序是
`*_BIN` 显式路径、PATH 和平台专用候选路径。显式路径无效时不会静默回退到其他二进制。

外部 CLI 通过 MCP stdio 使用 daemon 工具。它们仍然使用 `packages/agent-runtime` 中的
事件、图片递送、会话恢复和取消逻辑。没有安装的 CLI 只会在选择器中显示为不可用。

## 在线通路

在线版在函数进程中运行 Pi，并通过内存 MCP 连接 MathMover 工具。浏览器只保存当前课件
的标题、指令账本和对话记录。默认模型受在线免费体验配额限制，自带模型不占用该配额。

## 验证入口

- Agent Core、Provider 和本地路由回归位于 `math-mover-next/tests/`。
- 在线 Pi 回归使用 `node scripts/verify-pi-online-build.mjs`。
- 桌面包回归使用 `desktop/scripts/verify.mjs` 和 `desktop/scripts/verify-agent.mjs`。
- 外部 CLI 的探测、事件解析和图片递送回归位于 `packages/agent-runtime/test/`。
