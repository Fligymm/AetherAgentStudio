# B4 Run 契约（第一切片）

**状态：** Run/RunEvent、只读查询、本地审批队列、最小模型 Runtime、结构化/原生工具循环、按 Run 的 toolChoice、并行零权限工具、审批后续跑、pending turn 加密持久化/重启恢复、独立工具 Run 审批续跑、零权限工具 Run 与 awaiting_approval 绑定、单 pending turn 内多条原生工具调用的逐项审批队列（按原始顺序续跑）已实现；B4 通用工具执行门禁仍关闭。

**范围：** Agent Run + RunEvent、只读 Run 查询、Run 启动/取消、结构化/Provider 原生工具循环、按 Run 的 toolChoice、零权限工具调用/审批绑定、pending model turn 的持久化恢复、同一 pending turn 内多条 native tool call 的逐项审批队列；不包含生产权限授予、B4 通用工具门禁开放。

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
- `prompt` ≤ 4096：v9 明文列，v10 起只写固定占位 `'[encrypted]'`；
- `protocol` ≤ 1024：v10 起只写 `''`；
- `tool_id` ≤ 100：队列首个调用的 tool id（有界索引，不含输入）；
- `tool_input_json` ≤ 16384：v10 起只写 `'{}'`；
- `turn_count` / `tool_call_count`：0–100；
- `approval_id`：固定 36 字符；队列首个非空审批 id，没有审批时写 Run id 占位；
- `updated_at`：ISO 时间戳；
- `payload_ciphertext`：`safeStorage` 加密后的有界 JSON payload，≤ 65536；
- `cipher_version`：加密实现版本。

表为 `STRICT`，所有长度/范围均由 CHECK 约束兜底；仓储层先做 Zod 校验。v10 没有新增明文列。

加密 payload（v10）结构：

```json
{
  "prompt": "<有界基础 prompt>",
  "protocol": "<协议说明>",
  "calls": [
    {
      "requestId": "<uuid>",
      "toolId": "<tool id>",
      "toolInput": {},
      "approvalId": "<uuid 或 null>",
      "result": "<可选，最多 2000 字符的 JSON 文本>"
    }
  ],
  "turnCount": 1,
  "toolCallCount": 0
}
```

- `calls` 保留模型原始调用顺序，1–16 条；
- `approvalId` 为 `null` 表示零权限调用，只有全部审批调用完成后才执行；
- `result` 只保存续跑所需的单次工具结果文本，不保存模型最终输出或 provider 原始响应；
- 旧 v9 明文行与旧 v10 单调用加密 payload 在读取时归一化为单元素 `calls`，旧 `requestId` 使用 Run id（兼容既有审批绑定）；
- 单条 `toolInput` ≤ 16384、`result` ≤ 2000、总 ciphertext ≤ 65536；超界或损坏均 fail-closed。

## 4. 仓储

`RunRepository`（Main-only）：

- `create(agentId)`：绑定当前 Agent version/model，写 `run_created`；
- `start`；
- `awaitApproval` / `resolveApproval`（拒绝即 `failed/approval_denied` + `run_failed`）；
- `appendEvent` / `updateProgress`；
- `finish`（终态 + 终态事件）；
- `get` / `detail` / `list`（按 agent/status/时间游标分页）。

`PendingTurnRepository`（Main-only，迁移 v9/v10）：

- `save(turn)`：严格 Zod 校验 + 有界 JSON 序列化后 upsert（同一 Run 至多一行）；新写入统一使用有序 `calls`，同时接受旧单调用输入并归一化；
- `get(runId)`：缺失返回 `undefined`；损坏/超界/类型不符/明文索引与密文不一致抛 `DATABASE_ERROR`，不会静默当作“无待续跑”；v9 明文行在首次读取后重新加密；
- `list(limit)`：有界扫描（≤ 50），仅用于把 approval id 映射回 Run；遇到 v9 明文行会按 `get` 的规则重新加密；不返回工具输入；
- `delete(runId)`：返回是否删除，用于终态清理。
- 仅由 Main 组合根注入 `AgentRuntimeService`；没有 IPC、preload 或 renderer 写入入口。

## 5. 安全边界

- 不存模型最终响应；pending turn 只保存续跑所必需的有界 prompt/protocol、有序调用队列和每调用有界结果；
- **v10 加密**：pending payload 由 `safeStorage` 加密后写入 `payload_ciphertext`；v9 旧明文行在首次读取时重新加密；旧占位列保持占位，不保存 prompt/tool 原文；终态删除；
- 事件 summary 有界，仍可能包含敏感信息，调用方必须传摘要而非原文；
- Run 仓储只由 Main 使用；Renderer 只能通过 `run:list`/`run:get` 读取有界投影；
- pending turn 仓储只由 Main 使用，不接受 renderer 提供的上下文或续跑内容；
- `approval:run` 只返回 `runId` 与审批引用（approvalId/requestId/toolId/completed），不返回工具输入；审批仍由 `approval:list`/`approval:resolve` 处理；
- B4 通用工具门禁仍未开放：只有零权限工具可执行，审批调用本身不产生外部效果。

## 6. 只读 IPC/UI

- `run:list`：有界分页、agent/status 过滤；
- `run:get`：Run + 最多 1000 个事件；
- `approval:list`：有界 pending/状态查询；
- `approval:resolve`：仅接受 id + approved/denied；Main 动态签发单工具、低/中风险审批能力；
- `approval:run`：仅接受 approvalId，返回该 approval 所属的 `runId` 与有界、无输入的审批引用；用于逐项审批时定位并续跑同一 Run。
- Runs 页只显示元数据/事件摘要，不显示 prompt/response 原文；
- 已有 Run 创建/启动 IPC；审批队列由 Runtime 工具调用自动产生待办。

## 7. 测试

- 迁移 v7/v9 与既有 v1–v6 兼容；
- create/start/event/progress/finish；
- 非法状态转换/终态不可变；
- 审批批准/拒绝；
- Agent 不存在、非法 finish；
- 分页与过滤；
- pending turn save/get/delete、有序 calls 队列、严格校验、损坏负载/明文索引不一致 fail-closed；
- v9 明文行与旧 v10 单调用加密 payload 的读取兼容；
- DB 重开后恢复 pending turn 并完成审批续跑；
- 多调用审批队列：初始不执行任何需审批调用、不提前执行零权限调用、按原始顺序持久化；
- 逐项审批：每次 resume 只执行一个已批准调用，其他审批未完成时保持 awaiting；
- 全部审批完成后按原始顺序执行零权限调用并继续模型循环；
- 重复 resume 不重复执行已记录结果的审批调用；journal replay 为崩溃窗口兜底；
- 错误 approval、变更后的 Agent version/tool 白名单被拒绝；
- 持久化失败时 Run fail-closed 且不可续跑；resume 时队列更新失败以 `PENDING_RECONCILIATION_REQUIRED` 显式失败；
- success/failure/cancel 终态清理 pending turn；
- `approval:run` 仅返回有界、无输入引用；
- Security 页逐项批准、仍有审批时显示等待状态而非完成；
- 审批绑定：等价稳定 actor capability 可消费、不同 actor/权限集被拒绝、DB 重开后仍可消费。

## 8. 最小 Runtime

- `AgentRuntimeService` 读取 Agent/Model，构造有界系统提示，调用一次 `ModelInvocationService`；
- 写 Run/RunEvent，输出文本只在本次调用返回，不持久化；
- `run:start`/`run:cancel` IPC 与 Runs 页启动表单；
- 取消会中止模型调用并落 `cancelled`；
- 本切片本身不流式；工具调用/审批在 §9–§11 的独立路径中执行。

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
- 结构化 JSON 协议仅作为无原生 tool_calls 时的回退；Provider 原生 `toolCalls` 优先；
- 单原生调用走单元素队列；多原生调用在**没有任何调用需要审批**时仍并行执行；
- 多原生调用中只要有一条需要审批：不执行任何需审批调用，只调用 ToolExecutor 为每条需审批调用创建 approval（返回 `awaiting_approval`，无副作用），**不执行**零权限调用，持久化完整有序队列并使 Run 进入 `awaiting_approval`；
- `Run.approvalId` 指向队列中的第一个审批；其余审批通过 `approval:run` 的有界引用发现，不暴露工具输入。

## 11. pending turn 持久化与重启恢复

- `AgentRuntimeService` 在返回 `awaiting_approval` **之前**通过 `PendingTurnRepository` 写入 pending turn；
- 持久化内容是续跑所需的最小集合：有界基础 prompt、protocol、有序 calls（requestId、toolId、toolInput、可空 approvalId、可选有界 result）、turn/tool-call 计数；
- 新 Main 进程重新打开数据库后，`run:resume-model` 从仓储加载 pending queue，按 approvalId 找到对应调用并继续；
- `resumeModel` 只接受“仓储存在 pending + approvalId 属于该队列 + Run 仍为 `awaiting_approval` + Agent version 与 Run 记录一致 + 队列所有 tool 仍在 `toolIds` 白名单”的组合，否则 `CONFLICT`/`FORBIDDEN`，不存在内存回退；
- 每次 resume 只执行被批准的单个调用，并把有界结果写回加密队列；其他审批未完成时 Run 保持 `awaiting_approval`，零权限调用继续等待；
- 全部审批调用完成后，按**模型原始顺序**执行剩余零权限调用、按原始顺序拼接工具结果、再进入下一次模型轮次；
- 幂等：队列中已有 `result` 的审批调用不会再次执行；即使 Main 在工具执行后、队列更新前崩溃，重试仍通过 ToolExecutor 的 approval 消费与 execution journal replay 避免重复副作用（前提是注入的执行器带 journal，生产 Main 满足）；
- 拒绝（deny）：Security 页用同一 approvalId 走 fail-closed resume；ToolExecutor 拒绝消费该授权，Run 以 `failed` 结束并清理队列，不会执行工具，也不会永久停在 awaiting；
- 队列更新失败时以 `PENDING_RECONCILIATION_REQUIRED` 显式失败，不把结果当作已保存；ToolExecutor journal 保留已发生的效果供对账；
- 持久化失败时 Run 直接以 `PENDING_PERSISTENCE_FAILED` 失败（fail-closed），不会作为可续跑运行返回；
- success/failure/cancel 任一终态都会删除 pending queue；残留行无法续跑，因为 `resumeModel` 同时要求 Run 仍为 `awaiting_approval`；
- 不持久化最终模型输出，也不持久化 provider 原始响应；
- 仍属最小实现：Agent 定义在 Run 等待期间升级会使续跑 fail-closed（需重新发起 Run）；队列上限 16 条、结果 2000 字符、总密文 65536，超界 fail-closed；`run:tool` 的单工具审批仍需调用方提供原始 input 才能续跑，Security 页只自动续跑模型循环队列；B4 通用工具门禁保持关闭。

## 12. 下一步

1. 生产工具权限授予/审批策略；
2. 多轮/超时/恢复细化；
3. pending queue 的独立对账/清理审计；
4. 非模型 Run（`run:tool`）的可恢复输入策略。

B4 关闭前不得把上述数据层称为“可运行 Agent”。