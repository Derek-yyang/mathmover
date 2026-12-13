# MathMover 当前路线图

> 本文档只记录当前仍有效的架构基线、待办和待拍板事项。
> 已完成的迁移、旧评测体系、SaaS/Supabase、一次性生成管线和早期开源决策
> 已移入 [`docs/history/pipeline-decisions.md`](docs/history/pipeline-decisions.md)。
> 历史文档保留原因和实测数字，但其中的勾选状态不代表当前计划。

## 当前架构基线

MathMover 仍采用「Agent 生成构造指令，GeoGebra 确定性执行」的主线：

1. 用户在桌面端、在线体验版或移动端提出绘图或修改请求。
2. Agent 通过 MCP 工具读取画布、应用构造并读取执行回执。
3. `commands` 是构造真源，对象、滑块、截图和体检结果都是现场派生视图。
4. `ggb-core` 提供命令目录、签名校验、动点语义检查和执行结果归并。
5. 桌面端由本机 daemon 管理课件、版本和 Agent 工具；在线版把课件与聊天保存在浏览器 IndexedDB；移动端使用自己的模型调用链，但复用共享构造规则，并在构建时内置四类完整专家 SKILL、全部 SOP 卡和命令目录。

当前生产链路使用 `inspectLedger`、`semanticCheck` 和执行体检回传问题，不自动发起整轮重试。质量改进回到 SKILL、SOP 和工具说明的源头。

## 当前目标

### P1：把可由引擎完成的计算交还给 GeoGebra

现有写法卡已经覆盖 `Intersect`、`Root`、`Extremum`、`Focus`、`Directrix` 等引擎能力，但流程正文仍要求模型先求可确定的系数、参数或坐标：

- `skills/function-expert/SKILL.md`
- `skills/conic-expert/SKILL.md`
- `skills/solid-geometry-expert/SKILL.md`
- `skills/shared/generation-rules.md`

目标是让模型优先建立结构关系，由 GeoGebra 计算派生对象。只有题目明确要求标注数值，或对象必须作为独立定点时，才保留手算结果。

验收标准：

- 抽样题不再因模型手算产生隐性坐标错误。
- 交点、焦点、极值等派生对象引用上游关系，不复制当前坐标。
- 改完后按 `docs/tuning-surfaces.md` 重跑对应回归。

### P3：建立可信的回归基准集

目标是形成 50 至 200 道代表题及与构造方式无关的数学性质断言，用于比较 Agent、模型和提示词改动。

约束：

- 新建判分，不复原旧 L1/L2/L3 工具。
- 断言描述数学性质，不写某家模型偏好的构造步骤。
- fixtures 同时记录 Agent CLI、模型和运行库版本。
- 批跑输出逐题 pass/fail 和失败归因。

可参考现有链路脚本 `math-mover-next/scripts/smoke-agent-route.mjs` 和 `scripts/e2e-chat-panel.mjs`。动手前先读 `docs/tuning-surfaces.md`。

### P4：增加本地质量遥测

目标是记录每次生成的类别、命令校验问题、语义问题、执行失败和用户后续手动修改行为，用真实数据驱动 SKILL、SOP 和工具说明调整。

数据落在本机课件库的 SQLite 中，由 `packages/daemon/src/courseware-store.ts` 管理。不得重新引入 Supabase、账号、积分或会员体系。

需要明确：

- 遥测只保存质量信号，不保存模型密钥、原始思维过程或无关工具载荷。
- 用户手动修改通过课件版本差异派生，不另存画布副本。
- 导出和备份规则跟随现有课件库，不单独上传。

## 已明确的产品边界

### 在线版不持久化手动画板状态

在线版把课件标题、指令账本、聊天记录和当前页写入 IndexedDB。课件切换时使用内存中的完整 GeoGebra 快照保持当前会话的现场，刷新后按指令账本重建。

手动修改后的滑块值、相机和视图状态不要求跨刷新保留，也不写入 IndexedDB 课件记录。完整画板快照仅作为同一浏览器会话内的临时运行状态。

## 已明确退役

- Supabase、账号、积分、会员码和微信登录。
- Python 一次性生成管线及独立分类路由。
- 旧 L1 金标准、L2 性质判分和 L3 视觉判官工具。
- 把自动重试当作主要质量兜底的方案。

## 维护约定

- 当前路线图只保留未完成目标、明确待拍板事项和仍然有效的架构约束。
- 目标完成后，把完成原因、实测数字和退役理由移入历史决策记录，不在当前文档堆积过程。
- 每个当前目标都应写明改动位置、验收标准和验证方式。
- 历史文档不得作为当前实现状态的唯一依据，使用前先核对代码和测试。
