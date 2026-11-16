# B4 Run 契约（第一切片）

**状态：** Run/RunEvent、只读查询、本地审批队列、最小模型 Runtime、结构化模型工具循环、审批后模型续跑、零权限工具 Run 与 awaiting_approval 绑定已实现；B4 通用工具执行门禁仍关闭。  
**范围：** Agent Run + RunEvent、只读 Run 查询、Run 启动/取消、结构化模型工具循环、零权限工具调用/审批绑定；不包含 Provider 原生 tool_calls、生产权限授予或 B4 通用工具门禁开放。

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

## 4. 仓储

`RunRepository`（Main-only）：

- `create(agentId)`：绑定当前 Agent version/model，写 `run_created`；
- `start`；
- `awaitApproval` / `resolveApproval`（拒绝即 `failed/approval_denied` + `run_failed`）；
- `appendEvent` / `updateProgress`；
- `finish`（终态 + 终态事件）；
- `get` / `detail` / `list`（按 agent/status/时间游标分页）。

## 5. 安全边界

- 不存 prompt、模型响应或工具原始输出；
- 事件 summary 有界，仍可能包含敏感信息，调用方必须传摘要而非原文；
- Run 仓储只由 Main 使用；Renderer 只能通过 `run:list`/`run:get` 读取有界投影；
- B4 审批 UI/IPC 尚未实现，`awaiting_approval` 只表示数据状态，不代表已有可操作审批队列。

## 6. 只读 IPC/UI

- `run:list`：有界分页、agent/status 过滤；
- `run:get`：Run + 最多 1000 个事件；
- `approval:list`：有界 pending/状态查询；
- `approval:resolve`：仅接受 id + approved/denied；Main 动态签发单工具、低/中风险审批能力。
- Runs 页只显示元数据/事件摘要，不显示 prompt/response 原文；
- 无创建 Run 的 IPC，Runtime 尚未接入；审批队列目前不会由生产 Runtime 自动产生待办。

## 7. 测试

- 迁移 v7 与既有 v1–v6 兼容；
- create/start/event/progress/finish；
- 非法状态转换/终态不可变；
- 审批批准/拒绝；
- Agent 不存在、非法 finish；
- 分页与过滤。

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
- 工具必须同时通过 Agent `toolIds` 白名单、Policy、approval 和权限检查。

## 10. 模型工具循环

- 模型输出 strict JSON：
  - `{"type":"final","text":"..."}`；
  - `{"type":"tool","toolId":"...","input":{...}}`；
- 最多 `min(agent.maxIterations,4)` 个模型轮次；
- 工具受 Agent `toolIds`、`maxToolCalls`、Policy 和 approval 约束；
- 工具结果作为下一次模型输入，不写入 Run/Event；
- 需要审批时 Run 进入 `awaiting_approval`；审批通过后 `run:resume-model` 完成工具并继续模型循环；
- pending prompt/tool-input 仅保存在内存，进程重启后无法续跑；
- 这是结构化最小协议，不是 Provider 原生 tool_calls。

## 11. 下一步

1. Provider 原生 tool_calls；
2. pending turn 的持久化/恢复策略；
3. 生产工具权限授予/审批策略；
4. 多轮/超时/恢复细化。

B4 关闭前不得把上述数据层称为“可运行 Agent”。