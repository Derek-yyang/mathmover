# 在线体验部署

本目录是独立的 Next.js 工作台入口。在线版和本地版共用 Pi Agent Core、画板、聊天 UI、构造和自检内核。在线生成在函数进程中运行，通过内存 MCP 连接 MathMover 工具。构建时准备 GeoGebra 静态资源、命令表和技能目录，无需打包 CLI 可执行文件。

Vercel 项目根目录：`math-mover-next/online`。

- 安装：`cd ../.. && npm ci --ignore-scripts && cd math-mover-next && npm ci --ignore-scripts`
- 构建：`cd .. && npm run ggb:install && node online/scripts/prepare.mjs && cd online && npx next build --webpack && cd .. && node online/scripts/prune-trace.mjs`
- 输出目录：Next.js 默认 `.next`
- Node.js：24.x；Fluid Compute；生成连接最长 300 秒。

在 Vercel 设置服务端环境变量（不使用 NEXT_PUBLIC 前缀）：

- `MATHMOVER_ONLINE_API_KEY`
- `MATHMOVER_ONLINE_BASE_URL`（含版本前缀，例如 `https://provider.example/v1`）
- `MATHMOVER_ONLINE_MODEL`
- `MATHMOVER_ONLINE_API_FORMAT`（`openai-chat` / `openai-responses` / `anthropic` / `gemini`）
- `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`（或 `KV_REST_API_URL` / `KV_REST_API_TOKEN`）：默认模型免费体验的每日/每周/每月配额计数（Upstash Redis REST，免费层即可）。未配置时默认模型不开放，自带模型不受影响。
- `MATHMOVER_ONLINE_DAILY_RUNS`（可选，默认 `3`）：每个 IP 每天可用默认模型免费生成的次数。
- `MATHMOVER_ONLINE_WEEKLY_RUNS`（可选，默认 `10`）：每个 IP 每个自然周（北京时间周一 0 点重置）的次数。
- `MATHMOVER_ONLINE_MONTHLY_RUNS`（可选，默认 `30`）：每个 IP 每个自然月（北京时间 1 号 0 点重置）的次数。
- `MATHMOVER_ONLINE_GLOBAL_DAILY_RUNS`（可选，默认 `30`）：全站所有 IP 合计每天的次数上限。
- `MATHMOVER_ONLINE_GLOBAL_MONTHLY_RUNS`（可选，默认 `300`）：全站所有 IP 合计每自然月的次数上限。

服务端环境变量指定体验版的默认模型。体验者也可以在输入框的模型菜单中选择“使用自己的模型”，临时填写 API 格式、API 地址、模型 ID 和 Key。自定义配置只存在 React 页面内存和本轮云端请求内存，刷新或关闭页面后清除。服务端不将凭据写入临时工作稿、课件、对话历史或日志。

模型接收本轮题图、历史对话和工具返回的画板截图。图片以所选协议支持的内联格式传递，部署无需 Vercel Blob。只接受公网图片链接的服务商可能无法使用题图或截图。请在切换前用真实的图片题测试所选端点。

### 在线额度提示

在线默认模型使用配置的单一服务，不自动切换模型或服务商。服务商明确报告额度耗尽时，页面显示“在线额度已用完，请稍后再试。”站内体验次数耗尽时沿用同一标题，并说明具体限额和重置时间。普通限流、配额服务故障及访客自带接口的错误分别提示。

### 从旧部署迁移

默认模型和自带接口使用相同的配置校验。配置通过仅表示字段有效，模型访问权限、图片和工具支持以服务商实际响应为准。`opencode.ai` 的 `*-free` 模型也按此规则处理。无效的默认配置会在扣除免费次数前被拒绝，服务商在请求发出后拒绝仍按一次默认生成计数。两种入口每次模型调用最多 8,192 tokens，默认模型的推理档位为 `low`，自带接口不强制档位。

排查中断时，在 Vercel 中按请求 ID 查看 `online.step` 和 `online.run`。前者记录 Pi 用量事件序号和输入、输出 token 数。后者汇总本轮状态、耗时、工具调用次数、画板应用次数和指令失败数。日志不含题目、工具参数或推理内容。每轮生成最长 280 秒，取消或断线会中止该轮模型和工具调用。

在线版使用基础 Pi 循环，数学绘图指导由共享 SKILL、SOP 和工具提供。每个连接只允许操作本课件的工作稿。工具只接受受管草稿名 `construction.ggb.txt`。服务端检查本轮工作稿是否应用以及画板回执是否有效。

浏览器用 IndexedDB 保存当前浏览器中的课件标题、指令账本、聊天记录和当前页，刷新后会按账本重建画布。记录只属于当前站点和浏览器，清除站点数据会一并删除；自定义模型配置仍只存在页面内存，不写入课件或浏览器存储。读取本地记录失败时页面会停止覆盖原记录。每次生成仍单独建立 WebSocket，Agent 和 MCP 的临时工作稿在生成结束、取消或断线后清理；下一轮从页面提交的账本与对话重建。新连接不依赖上一次命中的函数实例。

工作台只让当前课件和仍有生成任务的课件保持 GeoGebra 实例。空闲课件切走时先保存完整画板快照再卸载，切回时优先恢复快照，快照失败才按 IndexedDB 中的指令账本重建。生成中的课件不会因切换而中断。完整画板快照只用于当前浏览器会话内切换课件，不写入 IndexedDB。刷新后按指令账本重建，手动调整的滑块值、相机和视图状态不要求保留。

`GET /api/run` 提供无密钥的就绪信息。WebSocket `probe` 检验云端与页面画板的双向连接，返回 Pi 版本和绘图知识资源的就绪状态。健康检查不调用模型。

本地 WebSocket 集成验证需使用 Vercel CLI 54.14.2 或更新版本的 `vercel dev`。普通 `next dev` 不提供该升级接口。

## 免费体验配额

使用服务端默认模型（请求不带 `provider`）的生成同时受按 IP 和全站两层限次，均按北京时间：

| 窗口 | 每个 IP | 全站合计 |
| --- | --- | --- |
| 每天（0 点重置） | `MATHMOVER_ONLINE_DAILY_RUNS`，默认 3 | `MATHMOVER_ONLINE_GLOBAL_DAILY_RUNS`，默认 30 |
| 自然周（周一 0 点重置） | `MATHMOVER_ONLINE_WEEKLY_RUNS`，默认 10 | — |
| 自然月（1 号 0 点重置） | `MATHMOVER_ONLINE_MONTHLY_RUNS`，默认 30 | `MATHMOVER_ONLINE_GLOBAL_MONTHLY_RUNS`，默认 300 |

自带模型的生成不占免费次数。IP 依次取自 `X-Vercel-Forwarded-For`、`CF-Connecting-IP`、`X-Real-IP`、`X-Forwarded-For` 的首个地址。五个窗口由一段 Redis Lua 脚本在同一次 `EVAL` 里一起检查。全部还有余量才一起 `INCR` 并设置 TTL，任一窗口已满就整次拒绝，不会扣减任何窗口。计数在 WebSocket `start` 通过输入和配置校验之后、启动 Pi 之前进行，所以开始生成后失败或取消也会计一次，非法请求不计。提示文案会指明是哪个窗口用完（今日 / 本周 / 本月 / 全站）。

计数存在 Upstash Redis REST，键按窗口和周期分桶并带 TTL，按 IP 的键只保存 IP 的 SHA-256 摘要，全站键不含访客身份。未配置存储或访问失败时默认模型会被拒绝（fail closed），不会退化成无限量免费体验。在 Vercel 项目的 Marketplace 中添加 Upstash for Redis（免费层）并连接项目后，环境变量会自动注入，重新部署即可生效。全站默认值可按 Vercel Observability 里每次生成的平均 Active CPU 调整。

## 本地测试

完成根目录和前端依赖安装后，从仓库根目录运行以下命令。测试使用本地模拟模型服务，实际调用 Pi Agent Core 和进程内绘图工具。

```sh
node math-mover-next/online/scripts/prepare.mjs
npx vitest run --config math-mover-next/online/vitest.config.ts
```

在线生产构建完成后，在仓库根目录运行 `node scripts/verify-pi-online-build.mjs`。脚本使用本机 WebSocket 与模拟的 Vercel 请求上下文，检查已构建的路由、工具闭环和 Anthropic 模块的延迟加载。无需真实 API Key。
