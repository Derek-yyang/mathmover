# 在线体验部署

本目录是独立的 Next.js 工作台入口，共用现有画板、聊天 UI、OpenCode 运行时、构造和自检内核。不会替换 Cloudflare 首页，也不改变本机 Web、Desktop、MCP 的入口。

Vercel 项目根目录：`math-mover-next/online`。

- 安装：`cd ../.. && npm ci --ignore-scripts && cd math-mover-next && npm ci --ignore-scripts`
- 构建：`cd .. && npm run ggb:install && node online/scripts/prepare.mjs && cd online && npx next build --webpack && cd .. && node online/scripts/prune-trace.mjs`
- 输出目录：Next.js 默认 `.next`
- Node.js：24.x；Fluid Compute；生成连接最长 300 秒。

运行时固定为 `@opencode/cli@2.6.7`。构建时只保留当前平台的一个 gzip 二进制及其校验清单。实例首次调用时解压到私有临时目录，校验大小和 SHA-256 后设置执行权限。并发请求共享程序文件，每轮独立启动 `--standalone` 进程。冷启动需要额外的解压时间和约 271 MB 临时空间（Linux x64）。

v2 在模型返回空内容或长度截断时可能在同一进程内再请求两次。此过程沿用当前连接的配额与 280 秒时限，第三次仍失败时分别报告空内容和输出过长。`online.step` 会记录每次模型调用，核算消耗时需要计入续接步骤。

在 Vercel 设置服务端环境变量（不使用 NEXT_PUBLIC 前缀）：

- `MATHMOVER_ONLINE_API_KEY`
- `MATHMOVER_ONLINE_BASE_URL`（含版本前缀，例如 `https://provider.example/v1`）
- `MATHMOVER_ONLINE_MODEL`
- `MATHMOVER_ONLINE_API_FORMAT`（`openai-chat` / `openai-responses` / `anthropic` / `gemini`）
- `BLOB_READ_WRITE_TOKEN`（仅用于一次生成期间的题图和画板截图）
- `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`（或 `KV_REST_API_URL` / `KV_REST_API_TOKEN`）：默认模型免费体验的每日/每周/每月配额计数（Upstash Redis REST，免费层即可）。未配置时默认模型不开放，自带模型不受影响。
- `MATHMOVER_ONLINE_DAILY_RUNS`（可选，默认 `3`）：每个 IP 每天可用默认模型免费生成的次数。
- `MATHMOVER_ONLINE_WEEKLY_RUNS`（可选，默认 `10`）：每个 IP 每个自然周（北京时间周一 0 点重置）的次数。
- `MATHMOVER_ONLINE_MONTHLY_RUNS`（可选，默认 `30`）：每个 IP 每个自然月（北京时间 1 号 0 点重置）的次数。
- `MATHMOVER_ONLINE_GLOBAL_DAILY_RUNS`（可选，默认 `30`）：全站所有 IP 合计每天的次数上限。
- `MATHMOVER_ONLINE_GLOBAL_MONTHLY_RUNS`（可选，默认 `300`）：全站所有 IP 合计每自然月的次数上限。

服务端环境变量是体验版的默认模型。体验者也可以在输入框的模型菜单中选择“使用自己的模型”，临时填写 API 格式、API 地址、模型 ID 和 Key。自定义配置只存在 React 页面内存，不写 localStorage、课件、对话历史或服务端存储；刷新或关闭页面后清除。发送时自定义 Key 只随本次 WebSocket 请求进入对应函数进程，并在运行结束后随临时目录释放。

包含题图的请求会先经过本轮 loopback 模型代理：代理把题图和 Agent 截图临时上传到 Vercel Blob 的随机公网 URL，再转发给支持 `image_url` 的模型。运行结束、失败或取消时立即删除这些 Blob；另设置一天 TTL 作为异常退出的清理兜底。

OpenCode Console 的 `*-free` 模型是例外：免费层要求请求由 OpenCode 本身发出，因此当接口地址为 `opencode.ai` 时，在线版会跳过 loopback 图片代理，让 OpenCode 直接携带图片请求模型。其他供应商仍使用临时公网图片 URL 的代理路径。

内置 DeepSeek V4.1 Flash Free 固定使用 `low` 思考强度。仅当默认模型为 `opencode.ai` 的 `deepseek-v4.1-flash-free` 且使用 `openai-chat` 时，单次模型调用的输出上限为 32,000 tokens。其他模型和用户自带接口保留 8,192 的上限。自带接口使用供应商默认的思考强度。

排查中断时，在 Vercel 中按请求 ID 查看 `online.step` 和 `online.run`。前者记录每个 OpenCode `step_finish` 的序号、结束原因及输入、输出、推理、缓存读取的 token 数，后者汇总本轮状态并保留最后一步。`length` 表示模型报告长度限制，`stop` 表示正常停止，`tool-calls` 表示进入工具调用。各计数沿用 CLI 的统计口径，缺失时为 `null`，不记录题目、工具参数或推理内容。没有收到结束帧时无法推断该步的结束原因。

在线版的题图输入保持与本机一致：题图随首轮请求直接交给内置 Agent，由同一个 Agent 完成读题、计算并通过原有 MathMover MCP 执行构造。`online/` 的模型代理只负责把内联图片转成供应商可读取的临时公网 URL，不额外拆出题目预分析或构造规划步骤。

浏览器用 IndexedDB 保存当前浏览器中的课件标题、指令账本、聊天记录和当前页，刷新后会按账本重建画布。记录只属于当前站点和浏览器，清除站点数据会一并删除；自定义模型配置仍只存在页面内存，不写入课件或浏览器存储。读取本地记录失败时页面会停止覆盖原记录。每次生成仍单独建立 WebSocket，Agent 和 MCP 的临时工作稿在生成结束、取消或断线后清理；下一轮从页面提交的账本与对话重建。新连接不依赖上一次命中的函数实例。

工作台只让当前课件和仍有生成任务的课件保持 GeoGebra 实例。空闲课件切走时先保存完整画板快照再卸载，切回时优先恢复快照，快照失败才按 IndexedDB 中的指令账本重建。生成中的课件不会因切换而中断。完整画板快照只用于当前浏览器会话内切换课件，不写入 IndexedDB。刷新后按指令账本重建，手动调整的滑块值、相机和视图状态不要求保留。

`GET /api/run` 提供无密钥的就绪信息；WebSocket `probe` 只检验云端与页面画板的双向连接。生成必须有模型配置。不可将健康检查通过描述为真实模型生成通过。

本地 WebSocket 集成验证需使用 Vercel CLI 54.14.2 或更新版本的 `vercel dev`。普通 `next dev` 不提供该升级接口。

## 免费体验配额

Vercel Preview 的五档计数使用独立的 `mathmover:preview:` 前缀。生产继续使用 `mathmover:online:`，升级时保留已有用量。两个环境仍共享 Vercel 团队的 CPU 预算。

使用服务端默认模型（请求不带 `provider`）的生成同时受按 IP 和全站两层限次，均按北京时间：

| 窗口 | 每个 IP | 全站合计 |
| --- | --- | --- |
| 每天（0 点重置） | `MATHMOVER_ONLINE_DAILY_RUNS`，默认 3 | `MATHMOVER_ONLINE_GLOBAL_DAILY_RUNS`，默认 30 |
| 自然周（周一 0 点重置） | `MATHMOVER_ONLINE_WEEKLY_RUNS`，默认 10 | — |
| 自然月（1 号 0 点重置） | `MATHMOVER_ONLINE_MONTHLY_RUNS`，默认 30 | `MATHMOVER_ONLINE_GLOBAL_MONTHLY_RUNS`，默认 300 |

自带模型的生成不占免费次数。IP 依次取自 `X-Vercel-Forwarded-For`、`CF-Connecting-IP`、`X-Real-IP`、`X-Forwarded-For` 的首个地址。五个窗口由一段 Redis Lua 脚本在同一次 `EVAL` 里一起检查：全部还有余量才一起 `INCR` 并设置 TTL；任一窗口已满就整次拒绝，不会扣减任何窗口。计数在 WebSocket `start` 通过输入校验之后、启动 OpenCode 之前进行，所以开始生成后失败或取消也会计一次，非法请求不计。提示文案会指明是哪个窗口用完（今日 / 本周 / 本月 / 全站）。

计数存在 Upstash Redis REST，键按窗口和周期分桶并带 TTL，按 IP 的键只保存 IP 的 SHA-256 摘要，全站键不含访客身份。未配置存储或访问失败时默认模型会被拒绝（fail closed），不会退化成无限量免费体验。在 Vercel 项目的 Marketplace 中添加 Upstash for Redis（免费层）并连接项目后，环境变量会自动注入，重新部署即可生效。全站默认值可按 Vercel Observability 里每次生成的平均 Active CPU 调整。

## 本地测试

完成根目录和前端依赖安装后，从仓库根目录运行以下命令。测试使用本地模拟模型服务和模拟图片存储，实际启动 OpenCode 与 MCP 子进程。

```sh
node math-mover-next/online/scripts/prepare.mjs
npx vitest run --config math-mover-next/online/vitest.config.ts
```
