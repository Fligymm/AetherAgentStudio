# P0-3 对账与补偿策略

**状态：** 设计已定稿；Main-only 实现、定向测试与装配级证据已完成，阶段未验收。
**关联：** [W2 任务推进书](W2_TASKBOOK.md) 的 P0-3；[C1 控制面](C1_CONTROL_PLANE.md)。

## 1. 范围

本专项只解决“进程崩溃/强杀后，`tool_execution_journal` 中仍为 `intent` 的调用如何被人工关闭”：

- 明确证据输入、责任人、状态机、幂等/冲突规则；
- 提供 Main-only `reconcileOpenIntent`，只更新本地 journal 并写审计；
- 不自动重放、不自动重试、不自动补偿、不扫描文件系统或外部系统、不做 UI；
- 不把“对账完成”解释为外部 effect 已成功或已回滚。

## 2. 证据来源与责任人

对账证据必须来自**独立于本应用的观察**，由受信任的 Main 操作者提供：

| 字段 | 约束 | 说明 |
|---|---|---|
| `outcome` | `effect_present` / `effect_absent` / `unknown` | `unknown` 不改变 journal，必须继续人工调查 |
| `source` | `manual_os` / `provider_api` / `filesystem_manifest` | 仅记录证据类别，不代表应用已验证其真实性 |
| `reference` | 1–200 字符的不透明标识 | 例如工单号、外部审计行号；禁止放密钥/文件内容；本实现只校验，不写入自由文本审计字段 |
| `observedAt` | ISO 8601 | 独立观察时间 |
| `operator` | 1–100 字符标识 | 对证据负责的人工操作者/值班人；写入审计 `agentId` |

责任人：**发布/运维负责人**（`operator`）对证据真实性和后续人工处置负责；Main composition root 只负责权限与状态机，不替人判断外部世界。Renderer、模型输出和工具结果不得提供对账证据。

## 3. 状态机

```text
intent --effect_absent--> failed / RECONCILED_EFFECT_ABSENT
intent --effect_present-> failed / RECONCILED_EFFECT_PRESENT
intent --unknown--------> intent (unchanged; inconclusive)
intent --invalid/unauthorized--> intent (unchanged; no transition)

committed ---------------> unchanged (not_open)
failed (normal) ---------> unchanged (not_open)
failed (same reconciled reason) --> unchanged (already_reconciled)
failed (other reconciled reason) --> unchanged (conflict)
```

关键决定：**对账不把 `intent` 改成 `committed`**。因为 `committed` 会被执行器当作可 replay 的成功结果，而对账时并没有可信的结果 JSON；把 `present` 写成 `committed` 会把未知静默变成成功。两种已确认结果都关闭为 `failed`，用固定 reason 区分：

- `RECONCILED_EFFECT_ABSENT`：确认外部 effect 未发生；
- `RECONCILED_EFFECT_PRESENT`：确认外部 effect 已发生，但没有可信返回值，禁止同 requestId 重放。

`failed` 在这里表示“该 requestId 不再可执行”，不表示“外部 effect 一定失败”。需要人工补偿时，由操作者按外部系统流程处理，并创建新的 requestId；本服务不自动补偿。

## 4. 幂等与冲突

| 当前状态 | 新证据 | 结果 | journal |
|---|---|---|---|
| `intent` | `effect_absent` | `reconciled` | `failed/RECONCILED_EFFECT_ABSENT` |
| `intent` | `effect_present` | `reconciled` | `failed/RECONCILED_EFFECT_PRESENT` |
| `intent` | `unknown` | `inconclusive` | 不变 |
| 已按同一 outcome 对账 | 同一 outcome | `already_reconciled` | 不变 |
| 已按相反 outcome 对账 | 相反 outcome | `conflict` | 不变 |
| `committed` / 普通 `failed` | 任意 | `not_open` | 不变 |
| 不存在 | 任意 | `not_found` | 不变 |

幂等键是 `(requestId, outcome)`；`source/reference/observedAt` 仅作为人工工单字段，不写入 journal/审计自由文本；任何重复调用都不得产生第二次 effect。

### 4.1 补偿策略

- `effect_present`：不自动回滚、不删除 journal、不撤销审计；同 requestId 永久不可重放。操作者按外部系统 runbook 人工补偿，并另行创建新 requestId（需重新过 Policy/审批）。
- `effect_absent`：同 requestId 仍为 `failed/RECONCILED_EFFECT_ABSENT`，不得复用；重试必须使用新 requestId，并重新获得 Policy/审批。
- `unknown`：不做任何补偿动作，继续人工取证；服务不调用外部 API、不扫描文件系统、不自动重试。

## 5. 权限与调用边界

- `ReconciliationService` 只被 Main 代码导入；**不新增 IPC channel、preload API 或 renderer 可达方法**。
- 调用必须持有 `ContextAuthority` 签发的 Main-only 对账上下文，且包含 `tool:reconcile` 权限；renderer 的零权限上下文被拒绝。
- `ToolRuntime` 提供 Main-only `issueReconciliationContext()` / `reconcileOpenIntent()`；生产 UI 不调用，未来若需要入口必须另行授权并做审批/审计设计。
- 输入必须经过 strict Schema；不接受任意 context、函数、文件路径、URL 或自由文本大字段。

## 6. 审计

每次对账调用写一条 `tool_audit_events`：

| 场景 | decision | reason | executionStatus |
|---|---|---|---|
| 确认 absent | `allow` | `RECONCILED_EFFECT_ABSENT` | `failed` |
| 确认 present | `allow` | `RECONCILED_EFFECT_PRESENT` | `failed` |
| 重复同一 outcome | `allow` | `RECONCILIATION_UNCHANGED` | `failed` |
| 相反 outcome | `invalid` | `RECONCILIATION_CONFLICT` | `failed` |
| 非 open intent | `invalid` | `RECONCILIATION_NOT_OPEN` | `not_started` |
| 不存在 | `invalid` | `RECONCILIATION_NOT_FOUND` | `not_started` |
| 证据 unknown | `allow` | `RECONCILIATION_INCONCLUSIVE` | `failed` |
| journal 损坏 | `invalid` | `RECONCILIATION_CORRUPT` | `not_started` |
| 未授权 | `deny` | `RECONCILIATION_UNAUTHORIZED` | `not_started` |
| 输入非法 | `invalid` | `INVALID_REQUEST` | `not_started` |

状态变更与对应审计插入在同一个 SQLite `BEGIN IMMEDIATE` 事务中；审计失败则回滚状态变更。非变更路径先写审计，审计失败返回 `audit_unavailable`，不静默放行。

## 7. 接口草案

```ts
type ReconciliationOutcome = 'effect_present' | 'effect_absent';

interface ReconciliationEvidence {
  requestId: string;
  outcome: ReconciliationOutcome | 'unknown';
  source: 'manual_os' | 'provider_api' | 'filesystem_manifest';
  reference: string;
  observedAt: string;
  operator: string;
}

reconcileOpenIntent(input: unknown, context: object): ReconciliationResult
```

结果状态固定为：`reconciled` / `already_reconciled` / `inconclusive` / `conflict` / `not_open` / `not_found` / `corrupt` / `unauthorized` / `invalid` / `audit_unavailable`。不返回工具数据，不返回 `succeeded`。

## 8. 限制

- 服务无法验证 `source/reference` 是否真实；证据真实性由 `operator` 和人工流程负责。
- `reference/source/observedAt` 仅作为输入校验与人工流程字段；审计行持久化 outcome、operator 与固定 reason，外部工单/证据本体不由本应用保存。
- 没有自动 OS 对账、崩溃注入、补偿事务、UI 或 renderer 入口。
- 不能证明外部 effect 与本地 journal 原子提交；`present` 只表示“确认发生过”，不表示“可重放成功”。
- 仍不代表 C1 通过；C1 的生产工具、审计/effect 原子性、普通用户/安装包等缺口不变。