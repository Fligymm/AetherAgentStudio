# B4 Run 契约（第一切片）

**状态：** Run/RunEvent、只读查询、本地审批队列、最小模型 Runtime、结构化模型工具循环、审批后模型续跑、pending turn 持久化/重启恢复、零权限工具 Run 与 awaiting_approval 绑定已实现；B4 通用工具执行门禁仍关闭。

**范围：** Agent Run + RunEvent、只读 Run 查询、Run 启动/取消、结构化/Provider 原生工具循环、零权限工具调用/审批绑定、单个 pending model turn 的持久化恢复；不包含生产权限授予、并行多工具或 B4 通用工具门禁开放。

## 1. 目的

为后续 Agent Runtime 提供可恢复、可分页、可审计的运行记录基础：

- 一次运行有稳定 `runId`；
- 状态与终止原因显式；
- 事件序列稳定；
- 不把 prompt/response 原文落库；
- B4 审批以 `awaiting_approval` 状态和事件表示。

## 2. 状态

```text
queued
  -> running
    -> succeeded | failed | cancelled | timed_out
    -> awaiting_approval
      -> running (approved)
      -> failed (approval_denied)
```

终态不可恢复；`failed/cancelled/timed_out` 后不可追加事件。

## 3. 表

迁移 v7：`agent-runs-and-events`

### agent_runs

- `id` UUID
- `agent_id` + `agent_version` + `model_config_id`
- `status`
- `stop_reason` / `error_code`
- `turn_count` / `tool_call_count`
- `created_at` / `updated_at` / `started_at` / `finished_at`

### agent_run_events

- `id`
- `run_id`
- `sequence`（每个 run 从 0 单调递增，唯一）
- `type`：`run_created`、`run_started`、`model_requested`、`model_completed`、`tool_requested`、`tool_completed`、`approval_requested`、`approval_resolved`、`run_finished`、`run_cancelled`、`run_failed`
- `summary` ≤ 240 字符；不存 prompt/response 原文

迁移 v9：`agent-run-pending-turns`

### agent_run_pending_turns（每个 Run 至多一行）

- `run_id`：主键，`REFERENCES agent_runs(id)`；
- `prompt` ≤ 4096（有界基础 prompt，含系统提示与用户输入）；
- `protocol` ≤ 1024（确定性 JSON 协议说明）；
- `tool_id` ≤ 100；
- `tool_input_json` ≤ 16384（模型给出的工具输入，JSON 文本）；
- `turn_count` / `tool_call_count`：0–100；
- `approval_id`：固定 36 字符；
- `updated_at`：ISO 时间戳。

表为 `STRICT`，所有长度/范围均由 CHECK 约束兜底；仓储层先做 Zod 校验。

## 4. 仓储

`RunRepository`（Main-only）：

- `create(agentId)`：绑定当前 Agent version/model，写 `run_created`；
- `start`；
- `awaitApproval` / `resolveApproval`（拒绝即 `failed/approval_denied` + `run_failed`）；
- `appendEvent` / `updateProgress`；
- `finish`（终态 + 终态事件）；
- `get` / `detail` / `list`（按 agent/status/时间游标分页）。

`PendingTurnRepository`（Main-only，迁移 v9）：

- `save(turn)`：严格 Zod 校验 + 有界 JSON 序列化后 upsert（同一 Run 至多一行）；
- `get(runId)`：缺失返回 `undefined`；损坏/超界/类型不符的数据抛 `DATABASE_ERROR`，不会静默当作“无待续跑”；
- `delete(runId)`：返回是否删除，用于终态清理。
- 仅由 Main 组合根注入 `AgentRuntimeService`；没有 IPC、preload 或 renderer 写入入口。

## 5. 安全边界

- 不存模型响应或工具原始输出；pending turn 只保存续跑所必需的有界 prompt/protocol/tool 输入；
- **本地明文风险**：`agent_run_pending_turns.prompt` / `tool_input_json` 是该 Run 系统提示、用户输入和模型工具输入的本地明文副本，位于应用 SQLite 数据库；不加密、不脱敏，仅在 Run 未终结期间存在，终态即删除；
- 事件 summary 有界，仍可能包含敏感信息，调用方必须传摘要而非原文；
- Run 仓储只由 Main 使用；Renderer 只能通过 `run:list`/`run:get` 读取有界投影；
- pending turn 仓储只由 Main 使用，不接受 renderer 提供的上下文或续跑内容；
- B4 审批 UI/IPC 尚未实现，`awaiting_approval` 只表示数据状态，不代表已有可操作审批队列。

## 6. 只读 IPC/UI

- `run:list`：有界分页、agent/status 过滤；
- `run:get`：Run + 最多 1000 个事件；
- `approval:list`：有界 pending/状态查询；
- `approval:resolve`：仅接受 id + approved/denied；Main 动态签发单工具、低/中风险审批能力。
- Runs 页只显示元数据/事件摘要，不显示 prompt/response 原文；
- 已有 Run 创建/启动 IPC；审批队列由 Runtime 工具调用自动产生待办。

## 7. 测试

- 迁移 v7/v9 与既有 v1–v6 兼容；
- create/start/event/progress/finish；
- 非法状态转换/终态不可变；
- 审批批准/拒绝；
- Agent 不存在、非法 finish；
- 分页与过滤；
- pending turn save/get/delete、严格校验、损坏负载 fail-closed；
- DB 重开后恢复 pending turn 并完成审批续跑；
- 持久化失败时 Run fail-closed 且不可续跑；
- success/failure/cancel 终态清理 pending turn；
- 审批绑定：等价稳定 actor capability 可消费、不同 actor/权限集被拒绝、DB 重开后仍可消费。

## 8. 最小 Runtime

- `AgentRuntimeService` 读取 Agent/Model，构造有界系统提示，调用一次 `ModelInvocationService`；
- 写 Run/RunEvent，输出文本只在本次调用返回，不持久化；
- `run:start`/`run:cancel` IPC 与 Runs 页启动表单；
- 取消会中止模型调用并落 `cancelled`；
- 不执行工具、不产生审批待办、不流式。

## 9. 工具调用/审批绑定

- `run:tool`：为 Agent 的 `toolIds` 白名单创建 Run，执行一次零权限工具；
- `run:resume`：审批后使用 approvalId 重试同一 Run；
- ToolExecutor 返回 `awaiting_approval` 时，Run 进入 `awaiting_approval` 并保存 `approval_id`/`tool_request_id`；
- 审批由 `approval:list`/`approval:resolve` 处理；
- 工具原始输出不写 Run/Event，只在本次结果返回；
- 工具必须同时通过 Agent `toolIds` 白名单、Policy、approval 和权限检查；
- approval 的上下文绑定只覆盖稳定 actor 身份：`subjectId`/`actor`/排序后的 `permissions`/`policyVersion`，**不**包含临时 capability token 的 `id`/`expiresAt`。因此新 Main 进程或新 renderer capability 只要稳定 actor 相同即可消费已批准请求；不同 actor 或不同权限集仍被拒绝。工具 id、requestId 和规范化输入哈希绑定不变，未放宽。

## 10. 模型工具循环

- 模型输出 strict JSON：
  - `{"type":"final","text":"..."}`；
  - `{"type":"tool","toolId":"...","input":{...}}`；
- 最多 `min(agent.maxIterations,4)` 个模型轮次；
- 工具受 Agent `toolIds`、`maxToolCalls`、Policy 和 approval 约束；
- 工具结果作为下一次模型输入，不写入 Run/Event；
- 需要审批时 Run 进入 `awaiting_approval`；审批通过后 `run:resume-model` 完成工具并继续模型循环；
- 结构化 JSON 协议仅作为无原生 tool_calls 时的回退；Provider 原生 `toolCalls` 优先。

## 11. pending turn 持久化与重启恢复

- `AgentRuntimeService` 在返回 `awaiting_approval` **之前**通过 `PendingTurnRepository` 写入 pending turn；
- 持久化内容是续跑所需的最小集合：有界基础 prompt、protocol、tool id、tool input、turn/tool-call 计数、approval id；
- 新 Main 进程重新打开数据库后，`run:resume-model` 从仓储加载 pending turn，使用同一 approvalId 重试工具并继续模型循环；
- `resumeModel` 只接受“仓储存在 pending 且 approvalId 匹配 + Run 仍为 `awaiting_approval` 且 `approval_id` 匹配 + Agent version 与 Run 记录一致 + tool 仍在 `toolIds` 白名单”的组合，否则 `CONFLICT`/`FORBIDDEN`，不存在内存回退；
- 持久化失败时 Run 直接以 `PENDING_PERSISTENCE_FAILED` 失败（fail-closed），不会作为可续跑运行返回；
- success/failure/cancel 任一终态都会删除 pending turn；残留行无法续跑，因为 `resumeModel` 同时要求 Run 仍为 `awaiting_approval`；
- 不持久化最终模型输出，也不持久化 provider 原始响应；
- 仍属最小实现：Agent 定义在 Run 等待期间升级会使续跑 fail-closed（需重新发起 Run）；生产 Main 目前未向 `AgentRuntimeService` 注入工具执行器，B4 通用工具门禁保持关闭。

## 12. 下一步

1. Provider 原生 tool_calls；
2. 生产工具权限授予/审批策略；
3. 多轮/超时/恢复细化；
4. pending turn 的加密/清理策略评估。

B4 关闭前不得把上述数据层称为“可运行 Agent”。