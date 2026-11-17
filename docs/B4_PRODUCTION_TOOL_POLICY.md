# B4 生产工具权限与审批策略（提案）

**状态：** 提案 / 设计文档，等待人工评审；**B4 通用工具门禁仍为 CLOSED**。
**分支：** `codex/b4-production-tool-policy`（base `main` 08d66ab）。
**性质：** 只做设计与文档。本次**不改代码、不注册生产工具、不新增迁移、不开放 B4 门禁**。文中所有 `proposal` 标记的 API / 表 / 字段均为待评审规格，不代表已实现。
**日期：** 2026-11-17。

> 结论先行：当前生产环境唯一可达的工具是零权限、零副作用的 `text.normalize`。任何"真实工具"（读文件、写文件、联网、执行）在权限、审批、I/O、崩溃恢复四个层面都还缺关键控制。本文给出一套可评审的分阶段方案，并明确 **只有某个具体 stage 被人工验收后，该 stage 的工具集才可注册**；在此之前 B4 保持关闭。

---

## 0. 给评审者的 5 分钟版

本提案要解决的不是"再注册一个工具"，而是**先把"工具可以做什么"变成可持久化、可撤销、可审计的系统事实**，再按阶段开放。

风险最高的 8 个决定（详见 §5 与 §9-§10）：

| # | 决定 | 为什么危险 | 影响 |
|---|---|---|---|
| D1 | Stage 1 **不提供任意文件读取**，只提供 `workspace.list` / `workspace.stat` | 读文件会让用户秘密进入 journal（SQLite 明文，≤16 KiB）与模型 prompt | 阶段 1 能力变小，但避免"只读工具泄密"这一最容易被忽视的路径 |
| D2 | 引入**每 Agent 主体** `agent:<agentId>`，权限来自持久化 grant（迁移 v11），撤销立即失效 | 会改变现有"所有 Agent 共用一个零权限主体"结构 | 需要 grant 表、授予 UI、撤销语义；旧代码路径必须同步改 |
| D3 | 审批绑定升级为 **v2**（加入 agentId / runId / scope / 绑定版本） | 旧 pending 审批将不可被新路径消费 | 上线前必须清空或标记过期；这是一次有意的 fail-closed 不兼容 |
| D4 | `scope` 只有 `call` 在 stage 1/2 可用；`run` scope **永不允许写工具** | "本 Run 内允许"会被 prompt injection 放大成 N 次未知写入 | 写工具必须逐次人工确认；run scope 仅 stage 3 只读工具 |
| D5 | `critical` 永久拒绝；`high` 仅在显式持久化配置下可审批 | 任何"可配置的高风险"都可能被误解为默认允许 | 默认 `allow_high_risk=false`，关闭立即生效，放宽需重启 |
| D6 | 审批消费与 journal intent 放入**同一事务** | 会改动 ToolExecutor 现有执行顺序 | 消除"审批已烧、无效果、无 journal"的崩溃窗口 |
| D7 | 工具调用 `requestId` 统一改为**每调用 UUID** | 现有单调用路径用 `runId`，导致同 Run 第二次调用冲突/误 replay | 需要 pending 队列与审批绑定兼容旧 v9/v10 读 |
| D8 | `tool:execute` 收缩为**仅 stage 0 零权限工具** | 现有 IPC 对审批工具是"死胡同"（申请了也无法消费） | 生产工具只走 `run:tool` / 模型循环；需在 policy 层结构性限制 |

---

## 1. 当前边界与精确缺口

### 1.1 已实现的安全能力（本提案保持不变）

| 能力 | 实现位置 | 说明 |
|---|---|---|
| 注册表冻结与定义校验 | `src/electron/main/tools/tool-registry.ts:47-95` | 拒绝重复 id、非法 id、非 Zod schema、`requiredPermissions` 去重；注册后 `Object.freeze` |
| 策略判定顺序 | `src/electron/main/tools/policy-engine.ts:24-48` | 身份 → `boundedJson` 预检 → Zod `strictObject` → 权限 → high/critical 拒绝 → 是否需要审批 |
| 不透明主体凭证 | `src/electron/main/tools/trusted-context.ts:32-56` | `WeakMap` + 冻结对象；复制字段/伪造普通对象无效；`verify` 检查过期与 `policyVersion` |
| 审批绑定 | `src/electron/main/tools/approval-binding.ts:7-33` | `requestHash = sha256(toolId + 规范化 input)`；`contextHash` 绑定 stable actor（不含临时 token id/expiry） |
| 审批状态机 | `src/electron/main/tools/approval-service.ts:49-183` | pending/approved/denied/expired/consumed；SQLite 条件 UPDATE 保证一次性消费；过期惰性处理；每个转换写 `approval_audit_events` |
| 执行器 fail-closed | `src/electron/main/tools/tool-executor.ts:127-424` | 审计前置、journal intent/commit、审批消费、执行前后两次注册表/身份复核、输出 Schema + projection、协作取消/超时 |
| 持久化 journal | `src/electron/main/tools/execution-journal.ts:71-208` | `requestId` 幂等、replay、open intent 永不自动重放；手动对账 |
| Run 持久化与恢复 | `src/electron/main/database/run-repository.ts`、`pending-turn-repository.ts`、`src/electron/main/services/agent-runtime-service.ts:380-483` | pending turn 加密队列；重启后逐项审批续跑 |
| 渲染进程不提供身份 | `src/electron/main/ipc/tool-ipc.ts:28-44`、`src/electron/main/tools/runtime.ts:137-145,199-201` | `owner = event.sender`；Main 签发 context；IPC 请求无 `context`/`permissions` 字段 |

### 1.2 缺口清单（本提案的输入）

编号 `G*` 在 §8 有对应触点，在附录 A 有对应验收用例。

| ID | 缺口 | 证据坐标 | 影响 |
|---|---|---|---|
| **G1** | 渲染进程主体零权限 | `runtime.ts:43-48`（`RENDERER_GRANT.permissions=[]`） | 任何声明权限的工具从 `tool:execute` / `run:tool` 都不可达；上线只能靠"零权限"，无法按权限分级 |
| **G2** | Agent 运行时主体零权限，且所有 Agent 共用一个 `subjectId='main-agent-runtime'` | `runtime.ts:65-70,93-102` | 模型循环永远无法调用需要权限的工具；身份不含 agentId/runId，审批与审计无法归因 |
| **G3** | 没有持久化授权：grant 是构造器里的硬编码常量 | `runtime.ts:43-77` | 无授予、无撤销、无过期、无审计；Agent `toolIds` 只是配置白名单（`shared/agent-definition.ts:21-30` 注释明确"never authority"） |
| **G4** | `tool:execute` 请求 Schema 不接受 `approvalId` | `shared/ipc.ts:170-175`（对比结果 Schema `:176-186`） | 渲染进程对需审批工具只能拿到 `awaiting_approval`，**没有任何 IPC 能带 approvalId 再次执行**；审批最终过期，成为死胡同 |
| **G5** | `run:tool` 审批续跑要求调用方重新提交原始 input | `shared/run.ts:121-127`、`agent-runtime-service.ts:522-539` | 审批绑定 input hash；刷新/重启后无法续跑；`run:tool` 也不写 pending 队列 |
| **G6** | 模型循环**单调用**路径 `requestId = runId` | `agent-runtime-service.ts:250-251`（执行）、`:263`（pending 队列） | 同一 Run 第二次不同 input 的调用 → journal `REQUEST_CONFLICT`；相同 input → 误 `replayed` 返回旧结果。多调用路径用 `randomUUID`（`:192`），两条路径幂等键语义不一致 |
| **G7** | 审批绑定不含 `agentId` / `runId` | `approval-binding.ts:22-32` | 审批可跨 Run/Agent 消费（只要 requestId+toolId+input hash 恰好匹配）；审计无法从审批还原目标 |
| **G8** | high/critical 永久拒绝，无升级路径；`riskLevel` 与 `requiresApproval` 相互独立且无组合校验 | `policy-engine.ts:40-41`、`trusted-context.ts:59`、`tool-registry.ts:18-21` | 没有 stage 3 路径；可注册"low + 需审批"或"high + 零审批 + enabled"等畸形组合 |
| **G9** | 审批 UI 是"盲批" | `src/renderer/features/security/SecurityPage.tsx:120-135`（只显示 toolId/requestId/expiresAt） | 用户看不到输入、目标、风险、副作用；阶段 2 若复用等于对未知效果点 Approve |
| **G10** | 审批人身份 = 任意 Main 签发的 `main-approval` capability | `runtime.ts:165-177` | 不绑定窗口/会话/用户；任何渲染窗口都可批准任何 pending 审批；无法证明"用户看到了什么" |
| **G11** | 审批创建无去重、无限流 | `approval-service.ts:49-76` | 同一 requestId 可产生多条 pending 审批；`docs/SECURITY.md` 已承认"单审批至多一次授权尝试"，可被用来做审批轰炸/钓鱼 |
| **G12** | `awaiting_approval` 无最大等待时间 | `agent-runtime-service.ts:558-563`、`main.ts:562-563`（仅 `pruneOrphans`） | Run 可永久等待；审批过期后用户操作才失败；pending 行可能长期残留 |
| **G13** | 审批消费与 journal intent 不在同一事务 | `tool-executor.ts:246`（consume）→ `:256`（审计）→ `:286-299`（begin） | Main 在 consume 后、begin 前崩溃 = 审批已烧、无效果、无 journal 行，无法安全重试，Run 必然失败 |
| **G14** | 工具输出原样进 journal（≤16 KiB）与模型 prompt（≤2000 字符），无分类/脱敏 | `execution-journal.ts:46,199-211`、`agent-runtime-service.ts:278-280`、`audit.ts:72-79`（审计反而强制 `[content omitted]`） | 只读工具一旦读到秘密，秘密落 SQLite 明文；审计与 journal 的保密级别不一致 |
| **G15** | 模型循环工具调用没有 deadline | `agent-runtime-service.ts:250-251`（未传 `timeoutMs`）、`main.ts:566-569`、`tool-executor.ts:63-93` | 同步工具阻塞 Main 事件循环；异步工具无限期运行 |
| **G16** | `run:cancel` 不取消正在执行的工具 | `agent-runtime-service.ts:581-586`（只 abort 模型 controller）；工具侧依赖窗口 `destroyed → cancelOwner`（`main.ts:200`） | 取消 Run 后工具仍可能继续产生副作用 |
| **G17** | 输出截断非结构化 | `agent-runtime-service.ts:571`（`JSON.stringify(...).slice(0,16384)`）、`:53-62`（`boundedResultText` 字符 slice） | 截断后可能是无效 JSON；调用方无法区分"完整结果"与"被截断" |
| **G18** | 禁用工具的审计分类不可达 | `tool-registry.ts:97-102` 抛 `DISABLED_TOOL`，`policy-engine.ts:46-48` 统一转 `invalid('POLICY_ERROR')` | `TOOL_DISABLED` 分支实际不可达；"策略禁用"与"内部错误"在审计里混为一谈 |
| **G19** | 没有副作用/幂等/可对账/dry-run 声明 | `tool-registry.ts:11-22`（仅有 risk/requiresApproval/enabled） | 策略层无法按"只读/可重试/可对账"分级；审批 UI 无法展示"会不会写盘/联网" |
| **G20** | 没有持久化特性开关 | `runtime.ts:106-109`（`AAS_C1_EFFECT_TOOL` 环境变量）、`startup.ts:45`（`builtins:true` 硬编码） | 无法按安装持久化默认关闭；env 既不可审计也不适合作为生产门禁；无法在 UI 回滚 |
| **G21** | 没有通用的路径/URL 校验层 | 仅 `c1-file-effect.ts:27-35,79-94` 用固定目录 + `wx` 自证；registry/policy 无相关机制 | 将来任何接受路径/URL 的工具都要各自实现，无法统一测试，容易漏 `..`/symlink/SSRF |
| **G22** | 审计不含 agentId/runId 目标 | `audit.ts:10-30` 有可选 `agentId`，但 `tool-executor.ts` 从不设置；`tool_audit_events` 无 `run_id` | 无法回答"哪个 Agent 的哪个 Run 的哪次调用" |
| **G23** | 数据库外键未被强制 | 全部 `PRAGMA` 只有 `journal_mode=WAL`（`database-manager.ts:70`）与各迁移的 `user_version`；没有 `PRAGMA foreign_keys = ON` | 现有 `REFERENCES`（如 `approval_audit_events.approval_id`、pending turn → `agent_runs`）只是文档性约束；删除 Agent/Run 后可能留下孤儿行，grant 级联也不能依赖外键 |

> 文件核对：`src/shared/tool.ts` **不存在**；工具公共 IPC 类型在 `src/shared/ipc.ts:157-195`，Run 契约在 `src/shared/run.ts`。

### 1.3 `run:tool` 与模型循环的差异（必须分别设计）

| 维度 | `run:tool` / `run:resume` | 模型循环 `run:start` / `run:resume-model` |
|---|---|---|
| 工具输入来源 | 渲染进程（不可信 JSON） | 模型输出（不可信 JSON / 原生 tool_calls） |
| 执行主体 | `renderer`（零权限） | `main-agent-runtime`（零权限，所有 Agent 共用） |
| Run 粒度 | 1 Run = 1 次调用 | 1 Run = 多轮、多调用 |
| `requestId` | `runId` | 单调用 `runId`；多调用 `randomUUID`（G6） |
| 审批与恢复 | 只创建审批；续跑需重放输入（G5） | pending 加密队列保存输入与结果，可逐项续跑 |
| 重启恢复 | 不可恢复 | 可恢复（v9/v10 + 加密 ciphertext） |
| 结果去向 | `outputText`（JSON slice，G17） | 回灌 prompt（≤2000 字符）+ pending result |
| 取消 | 不取消工具（G16） | 不取消工具（G16） |
| 审计归因 | 无 agentId/runId | 无 agentId/runId（G22） |

**设计结论：** 生产工具只允许通过 **Run 路径**（`run:tool` 与模型循环）执行；`tool:execute` 收缩为 stage 0 零权限工具的调试/只读通道。这样"审批—执行—恢复"只有一套语义，避免为 `tool:execute` 再造一条带 approvalId 的 IPC。

---

## 2. 权限模型（proposal）

### 2.1 不变量

- **I1 默认拒绝**：未声明、未注册、未授予、未启用、阶段不允许 → 一律拒绝，且拒绝原因可区分（§4.4）。
- **I2 权限是系统事实**：`requiredPermissions` 由工具代码声明；grant 由用户显式操作写入数据库；两者都不来自提示词、模型输出、导入配置或 provider 响应。
- **I3 配置 ≠ 授权**：Agent 的 `toolIds` / `policyId` 只是配置引用；能运行某工具必须同时满足"Agent 白名单 ∩ 工具 enabled ∩ 权限已授予 ∩ 阶段允许 ∩ 审批（若需要）"。
- **I4 主体分离**：渲染进程、Agent 运行时、C1、对账、审批人是不同 subject；任何跨主体消费审批/权限都必须失败。
- **I5 可撤销**：撤销授权后，后续调用立即失败；已发生的效果不回滚，但必须留下审计。
- **I6 无自授权**：模型不能创建/扩大 grant、不能修改策略、不能消费自己的审批请求、不能把审批状态当作执行凭证。
- **I7 快照一致性**：Run 启动时对 Agent 版本与授权做快照；执行前再校验一次当前状态，不一致即 fail-closed。

### 2.2 权限 id

```text
permission-id  ::= namespace ":" name
namespace      ::= /[a-z][a-z0-9]*/
name           ::= /[a-z][a-z0-9-]*(\.[a-z0-9-]+)*/
总长 ≤ 100，区分大小写，禁止空白/控制字符
```

与现有 `c1:effect`、`tool:reconcile` 兼容。**权限 id 是能力类，不含资源参数**（例如不做 `workspace:read:/foo/bar`）：资源根由工具代码固定，避免 grant 演化成策略 DSL 与路径解析漏洞。

权限目录（代码化，新增 `src/electron/main/tools/permission-catalog.ts`）：

| 权限 | 语义 | 授权对象 | 可用阶段 | 备注 |
|---|---|---|---|---|
| `workspace:read` | 读取固定根 `userData/agent-workspace` 下的**元数据**（目录条目、stat） | 用户 → Agent | Stage 1 | 不提供任意文件内容读取（D1） |
| `workspace:write` | 在固定根内**新建**文件/目录 | 用户 → Agent | Stage 2 | 必须逐次审批；第一版不覆盖、不删除 |
| `net:http` | 向 allowlist 内的 HTTPS 主机发起 GET | 用户 → Agent | Stage 3 | 需 `allow_high_risk=true` |
| `c1:effect` | C1 证据工具写固定目录 | **仅 Main 内部主体** | 内部 | 不可通过 IPC 授予 |
| `tool:reconcile` | 手动对账关闭 open intent | **仅 Main 内部主体** | 内部 | 不可通过 IPC 授予 |

注册时校验（扩展 `tool-registry.ts:47-81`）：`requiredPermissions` 必须全部属于目录；内部权限只能出现在 Main 组合根注册的工具上；未知权限 id → `INVALID_DEFINITION`（防止拼写错误造成"永远缺权限"的静默失效）。

### 2.3 主体与 Run 绑定

现有主体（`runtime.ts:43-102`）保留，新增：

| 主体 | 签发时机 | permissions | 用途 |
|---|---|---|---|
| `renderer` | `tool:execute` | `[]` | 仅 stage 0 工具 |
| `agent:<agentId>` | 每次 Run 创建时由 Main 签发 | 该 Agent 当前**有效 grant** ∩ 权限目录 | `run:tool`、模型循环 |
| `main-agent-runtime` | 保留为兼容主体 | `[]` | 过渡期；阶段 1 起被 `agent:<id>` 取代 |
| `main-c1-effect` / `main-reconciliation` | 现有 | 内部权限 | 不变 |
| `main-approval` | `approval:resolve` | 无工具权限，只有单个 `approvalTools` + `approvalRisks` | 审批决策 |

- `TrustedIdentity` 扩展（proposal）：`agentId?: string`、`runId?: string`、`grantVersion?: number`。审批绑定与审计都用它（修 G7/G22）。
- 一个 Run 创建时快照 grant；**每次工具调用前重查**当前 grant（修 I7 / 撤销竞态）。重查失败或已撤销 → `denied / GRANT_REVOKED`，Run 以 `policy_denied` 失败。
- 保留 `issueApprovalContext` 的 TTL 60s；审批人能力与执行主体严格分离。

### 2.4 授权存储（迁移 v11，proposal）

```sql
-- v11: b4-production-tool-permissions
CREATE TABLE agent_permission_grants (
  agent_id     TEXT NOT NULL,
  permission   TEXT NOT NULL,
  granted_at   TEXT NOT NULL,
  granted_by   TEXT NOT NULL CHECK(granted_by IN ('user_explicit')),
  grant_version INTEGER NOT NULL CHECK(grant_version >= 1),
  revoked_at   TEXT,
  revoke_reason TEXT CHECK(revoke_reason IN
    ('user_revoked','agent_deleted','tool_unavailable','policy_change')),
  PRIMARY KEY (agent_id, permission)
) STRICT;

CREATE TABLE permission_grant_events (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  permission TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('granted','revoked','regranted')),
  actor TEXT NOT NULL CHECK(actor IN ('user')),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX permission_grant_events_agent ON permission_grant_events(agent_id, created_at);

CREATE TABLE tool_policy_flags (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL CHECK(value IN ('0','1','2','3')),
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK(updated_by IN ('user','startup_default'))
) STRICT;
```

规则：

- `grant_version` 用于 IPC 乐观并发（`expectedGrantVersion`），防止两个窗口互相覆盖授权。
- 重新授予不删除历史：清除 `revoked_at`、`grant_version+1`、写 `regranted` 事件。
- 删除 Agent → 同一事务内级联撤销（`revoke_reason='agent_deleted'`），并取消其活动 Run。
- 不再授予权限的旧 Agent 数据仍可读；只是无法再执行对应工具（fail-closed）。
- 迁移必须追加到 `src/electron/main/database/migrations.ts` 列表，不可改写 v1–v10 的 checksum。
- 完整性不依赖数据库外键：当前连接未开启 `PRAGMA foreign_keys`（G23），因此本表不声明 `REFERENCES`，删除 Agent / 撤销授权的级联由仓储层在同一事务内完成，并用孤儿扫描测试兜底。是否在将来开启外键（需先做孤儿行迁移）留作开放问题。

### 2.5 每工具权限声明与风险矩阵

注册时强制满足下表，否则 `INVALID_DEFINITION`（修 G8/G19）：

| riskLevel | externalEffects | requiresApproval | 允许？ | 审批 scope | 说明 |
|---|---|---|---|---|---|
| low | none | false | ✅ | — | 纯函数（如 `text.normalize`）；可零权限 |
| low | read | false | ✅ | — | Stage 1；仍需权限（如 `workspace:read`） |
| low | read | true | ✅ | call | UI 可要求确认的只读工具 |
| medium | read | false | ✅ | — | 需显式评审；默认不注册 |
| medium | write / network | true | ✅ | call | Stage 2 起 |
| medium | write / network | false | ❌ 拒绝 | — | 写操作必须审批 |
| high | write / network | true | ⚠️ 仅 stage 3 + `allow_high_risk=1` | call | 需双确认与更严 I/O |
| high | 任意 | false | ❌ 拒绝 | — | |
| critical | 任意 | 任意 | ❌ 拒绝 | — | 永久拒绝，不做运行时开关 |

附加注册校验：

- `effects ∈ {write, network}` ⇒ `riskLevel ∈ {medium, high}` 且 `requiresApproval === true`。
- `effects === 'none'` ⇒ `riskLevel === 'low'` 且 `requiredPermissions === []`（否则无意义地扩大权限面）。
- `reconcilable === 'none'` 且 `effects === 'write'` ⇒ 仅 stage 3 且默认拒绝。
- `enabled === false` 的工具：`registry.get` 抛 `DISABLED_TOOL`，policy 必须返回 `deny / TOOL_DISABLED`（修 G18），而不是 `invalid / POLICY_ERROR`。

### 2.6 用户同意（授予权限）

新增 IPC（proposal，全部要 `expectedGrantVersion`）：

| IPC | 请求 | 响应 | 校验 |
|---|---|---|---|
| `grant:list` | `{ agentId }` | `{ agentId, grants: [{ permission, grantedAt, grantVersion, revokedAt }] }`（≤32） | agentId UUID；只读 |
| `grant:grant` | `{ agentId, permission, expectedGrantVersion }` | 同 list 单条 | permission 必须在目录且**用户可授予**；阶段允许；工具存在且 enabled；写 `granted` 事件 |
| `grant:revoke` | `{ agentId, permission, expectedGrantVersion }` | 同 list 单条 | 撤销 + 使该 Agent pending 审批过期 + 取消活动 Run |

- 授予必须由用户显式操作：UI 二次确认，文案展示"该权限允许哪些工具、作用于哪个固定根、是否会产生外部效果、当前阶段"。
- 导入/复制 Agent **不继承任何 grant**；`policyId` 仍只是元数据（复用 `docs/POLICY_CATALOG.md` 的结论）。
- `c1:effect`、`tool:reconcile` 不出现在可授予列表；`grant:grant` 对内部权限返回 `FORBIDDEN`。
- 授予完成写审计事件（§3.8），并立即对后续调用生效。

### 2.7 撤销

撤销事务（单个 SQLite 事务 + 事务内审计）：

1. `UPDATE agent_permission_grants SET revoked_at=?, revoke_reason='user_revoked' WHERE ... AND grant_version=?`；
2. 插入 `permission_grant_events(action='revoked')`；
3. 该 Agent 的 `pending`/`approved` 审批标记 `expired`，原因 `APPROVAL_REVOKED_GRANT`（否则 UI 残留可点的"Approve"）；
4. 取消该 Agent 的活动 Run（abort + Run `failed / policy_denied`），并清理 pending turn。

语义：

- 撤销只影响**后续**调用；正在执行的工具由 §4.5 的取消契约处理，效果未知时标 `externalOutcome:'unknown'`。
- 已消费审批不可恢复；已发生效果不回滚。
- 撤销失败（DB 错误）→ 整个操作失败，不部分生效；UI 显示失败而非"已撤销"。

### 2.8 禁止模型自授权（结构性保证）

必须保持的禁止路径（每条都要有测试）：

1. 模型输出只允许 `toolId + input`；`permissions`/`grant`/`approval` 字段在模型协议里没有位置（`agent-runtime-service.ts:64-75` 的 `stepSchema` 是严格对象）。
2. 工具输出不回灌任何控制面（只进 prompt 文本，且被包装为不可信数据，§4.8）。
3. 导入配置只能写 `toolIds` 等配置字段；`parseAgentDraftJson`（`shared/agent-definition.ts:103-115`）不接触 grant。
4. 没有"管理权限"的工具；`grant:*` 只有用户可调用的 IPC，且不在工具注册表里。
5. 审批状态不能当执行凭证：执行必须带 `approvalId` 并由 Main 的 `ApprovalService.consume` 用绑定哈希核验。
6. `policyVersion` 变更会使旧审批与本提案的 v2 绑定失效（这是有意的 fail-closed）。

---

## 3. 审批模型

### 3.1 风险类 → 是否审批

| 风险 | 是否审批 | scope | 审批人能力 | 附加要求 |
|---|---|---|---|---|
| low + none | 否 | — | — | 权限可空 |
| low/medium + read | 默认否（可由工具声明为是） | call | `low`/`medium` | 目标摘要必须可生成 |
| medium + write | **是** | call | `medium` | dry-run 必须实现；UI 显示目标与变更量 |
| high + write/network | **是** | call | `high`（新枚举） | `allow_high_risk=1` + 双确认 |
| critical | 永久拒绝 | — | — | 不创建审批 |

### 3.2 审批 scope（proposal）

| scope | 语义 | 可重复消费 | 允许的工具 | 上限 |
|---|---|---|---|---|
| `call`（默认） | 一次审批 = 一次调用；绑定 `requestId + toolId + inputDigest + agentId + runId` | 否（`consume` 一次性） | 所有阶段 | 1 次 |
| `run`（stage 3 起，仅只读） | 绑定 `runId + toolId + 允许的 inputDigest 集合 + maxCalls`；每次调用必须命中集合且未超限 | 是（≤ `maxCalls`，默认 3，上限 5） | 仅 `externalEffects='read'` | 每次调用重新核验 digest |

明确否决：

- **写工具永不支持 `run` scope**。理由：prompt injection 可以生成 N 个不同 input，一次性授权会让"逐次确认"失效（D4）。
- 不做"本 Run 内所有工具"的通配 scope；不做"永久允许"；不做"记住我的选择"。

### 3.3 绑定算法（v2）

```text
canonical(input)   = JSON.stringify(boundedJson(input))          // 现有能力
inputDigest        = sha256(canonical(inputZodParsed))           // 现有 requestHash
bindingDigest      = sha256(JSON.stringify({
  version: 'approval-binding-v2',
  policyVersion,
  subjectId, actor, permissions: sort(permissions),             // 现有 contextHash 内容
  agentId, runId,                                              // 新增（修 G7）
  toolId, inputDigest,
  scope, maxCalls?,                                           // 新增
}))
```

规则：

- 规范化必须在 **Zod 解析之后**（policy 已做，`policy-engine.ts:33-37`），确保 key 排序、`undefined` 处理一致。
- 仍然**不包含**临时 capability 的 `id`/`expiresAt`（保持"新 Main 进程 / 新 renderer 能力可消费已批准请求"的现有能力，`approval-binding.ts:17-32`）。
- 必须包含 `policyVersion`：策略语义升级 → 旧审批失效。
- 迁移兼容：`tool_approvals` 新增 `binding_version`，v1 行（无 agentId/runId）**不可被新执行路径消费**；上线 v12（Stage 2，首个出现审批的阶段）时，在同一迁移内把 `status IN ('pending','approved')` 的旧行标记为 `expired`（理由 `APPROVAL_SUPERSEDED`），避免"旧审批被新代码误用"（D3）。Stage 1 不注册任何需审批工具，因此 v1 绑定在该阶段不被使用。
- 创建与消费时都用 `expectedInputHash` 交叉校验（现有机制，`approval-service.ts:57,143`）。

### 3.4 过期与等待窗口

| 项 | 值 | 说明 |
|---|---|---|
| `call` TTL | 300s（可配 60–900s） | 现有默认 300s；上限收紧到 15 分钟 |
| `run` TTL | min(120s, Run 剩余预算) | stage 3 |
| Run `awaiting_approval` 最大等待 | `min(agent.executionConfig.timeoutMs, 900_000)` | 超时 → Run `failed / approval_expired`，pending turn 删除，审批标记 `expired` |
| 过期处理 | 惰性 + 启动 sweep | 不依赖长驻定时器；`approval:list` 前先 expire（现有 `expire()`） |

- 审批过期**不自动重新申请**；用户可新建 Run。
- pending turn 增加 `approval_deadline`（或用 `updated_at + 窗口` 推导），resume 时校验，过期即 `CONFLICT` 并清理。

### 3.5 deny 语义

- deny 是终态：`status='denied'`、`resolvedAt` 写入、审批事件 `APPROVAL_DENIED`；Run `failed / approval_denied`；pending 队列删除。
- 同一 Run 内不自动重试；模型若在同一 Run 再次请求同一 `toolId + inputDigest`，Main 直接拒绝且**不再创建审批**（防止"反复申请直到用户误点"）。实现：新建 `tool_denials(request_id, tool_id, input_digest, created_at)` 或在 Run 状态里记录已拒绝 digest（proposal：v12 增加 `tool_approval_denials` 表）。
- 拒绝必须由显式决策或过期产生；渲染进程只能提交 `approved|denied`，不能写状态字段（现有 `approvalResolveRequestSchema` 已严格）。
- 拒绝后允许用户**新建** Run 重新申请。

### 3.6 重放、幂等与重复效果

不变量：

- 一个 `approvalId` 至多消费一次（现有条件 UPDATE 已保证）。
- 一个 `requestId` 至多产生一次效果（journal `request_id` 主键）。
- **每次工具调用一个 UUID**（修 G6）：`requestId = randomUUID()`，写入 pending 队列、审批绑定与审计；仅读取旧 v9 pending 行时沿用 `runId` 兼容。

崩溃窗口（修复后）：

| 崩溃时点 | 持久状态 | 重试结果 | 是否重复效果 |
|---|---|---|---|
| 审批创建后、批准前 | approval pending | 重新审批 | 否 |
| 批准后、消费前 | approval approved | 可消费 | 否 |
| 消费 + journal intent 同事务提交后、执行前 | approval consumed + intent | `EXECUTION_OUTCOME_UNKNOWN`，不重放 | 否（可能无效果） |
| 效果完成、commit 前 | intent 打开 | unknown + 独立观察对账 | 未知，需人工 |
| commit 后 | committed + result | `replayed:true`，返回已存结果 | 否 |
| 结果写入 pending 队列前 | committed + 旧队列 | 重新 resume → journal replay | 否 |

实现要求（修 G13）：新增 `ExecutionJournalRepository.beginWithApprovalConsumption(approvalId, request, ...)`，在**同一 SQLite 事务**内完成"校验并消费审批 + 插入 intent + 写前置审计"。事务失败 → 审批保持 `approved`，可安全重试。

其它规则：

- replay 不计入新的 `toolCallCount`（按调用尝试计），但审计必须写 `EXECUTED (replayed)`。
- 对账（`ReconciliationService`）只关闭 intent，永不把 `effect_present` 转成成功结果（现有语义保持）。
- 重复审批请求去重：同一 `(request_id, tool_id)` 同时只允许 1 条 `pending`（v12 部分唯一索引）。
- 审批创建限流：每 Run ≤16 条（现有队列上限）、每 10 秒 ≤3 条、每 Run 总审批创建 ≤32（proposal）。

### 3.7 UI 要求（Stage 2 起必须满足；Stage 1 先落地组件与测试夹具）

审批卡片必须由 **Main 生成的有界投影**（新 IPC `approval:detail`）渲染，渲染进程不做任何输入解析：

| 字段 | 来源 | 限制 |
|---|---|---|
| `toolId` / `displayName` / `riskLevel` / `stage` | registry + flag | 固定枚举 |
| `effects`（none/read/write/network）、`idempotent`、`reconcilable`、`supportsDryRun` | 工具定义 | 固定枚举 |
| 目标摘要 | 工具提供的 `describeInput(input)` 纯函数，Main 调用 | ≤400 字符，拒绝控制字符；只允许结构化字段拼接，不透传自由文本 |
| `inputDigest` 前 8 位 | 绑定哈希 | 固定长度 hex |
| Agent 名 / Run id 短形式 | Run 记录 | ≤100 字符 |
| 过期倒计时 | `expiresAt` | — |
| dry-run 摘要（仅写工具） | 执行器 dry-run 结果投影 | ≤400 字符，不含完整文件内容 |

交互约束：

- 按钮只有 `Approve once` / `Deny`；**没有** `Always allow` / `Allow for this run`（run scope 由配置与工具声明决定，不由 UI 临时授予）。
- 一次只允许展开一张待确认卡片；批准/拒绝都要显式点击，禁用连点（`busy` 已有）。
- 文本以纯文本渲染（React 默认转义），不解析 Markdown/HTML/链接；不自动打开 URL。
- 审批列表显示风险等级与副作用图标；high 风险用醒目标记。
- 无法生成摘要的工具 → 注册失败（fail-closed），而不是退回"只显示 toolId"。
- 审批 UI 不得显示绝对路径、用户名、完整 URL query（只显示 host + path 前 80 字符）。

### 3.8 审计事件

保留现有 `tool_audit_events` / `approval_audit_events`，扩展（proposal）：

| 事件 | 新增内容 |
|---|---|
| `tool_audit_events` | `run_id`（v12）、`agent_id`（列已存在但从未写入，现在必须写）、`input_digest`（64 hex，不存原文）、`stage`、`grant_version` |
| `approval_audit_events` | `scope`、`agent_id`、`run_id`、`reason` 新增 `APPROVAL_DENIED_BY_USER`、`APPROVAL_EXPIRED_TIMEOUT`、`APPROVAL_REVOKED_GRANT`、`APPROVAL_SUPERSEDED`、`APPROVAL_RATE_LIMITED` |
| 新表 `permission_grant_events` | 授予/撤销/重授予 |
| Run events | 使用现有 `approval_requested` / `approval_resolved` / `run_failed`；不新增自由文本 summary |

硬规则：审计永不保存 input/output 原文、密钥、文件内容、完整路径、HTTP 响应体（`audit.ts:72-79` 的 `[content omitted]` 语义保持）；`input_digest` 只用于关联，不用于恢复内容。

### 3.9 事务边界

| 操作 | 事务范围 | 失败后果 |
|---|---|---|
| 创建审批 | 插入 approval + 审批事件 | 无审批，调用方得到 `AUDIT`/`APPROVAL_UNAVAILABLE`，不执行 |
| 批准/拒绝 | 状态条件 UPDATE + 事件 | 状态不变，返回 false，UI 显示失败 |
| 消费审批 + intent + 前置审计 | **单事务**（新） | 全回滚，审批仍 approved，可重试 |
| 执行 | 无事务（外部效果） | 只能靠 journal + 对账 |
| commit + 完成审计 | 单事务（现有 `commitWithAudit`） | intent 保持打开 → unknown |
| 授予/撤销 grant | 单事务（grant + 事件 + 审批过期 + Run 取消标记） | 不部分生效 |

---

## 4. 工具 I/O 契约

### 4.1 输入

| 层 | 现有 | 新增要求 |
|---|---|---|
| 传输 | IPC 严格 Schema（`shared/ipc.ts:170-175`） | 不变 |
| 预检 | `boundedJson`：深度 24 / 节点 4096 / 数组 1024 / 键 256 / 字符串 16384 / 总字节 65536（`bounded-json.ts:1-3`） | 不变；工具 schema 的字符串上限应更小（路径 ≤1 KiB、URL ≤2 KiB） |
| Schema | `z.strictObject`；policy 双重 `boundedJson` | 注册时额外校验 `z.toJSONSchema(inputSchema)` 可序列化且 ≤8192 字符（模型工具定义上限，`shared/model-invocation.ts:7-21`） |
| 路径/URL | 无统一机制（G21） | 新增可复用校验器：拒绝绝对路径、盘符、UNC、`..`、控制字符、尾随点/空格；Windows 额外拒绝 ADS（`:`）、保留名（CON/PRN/…）、reparse point |
| 禁止 | — | 工具不得接受绝对路径、任意 URL、环境变量名、命令字符串、凭据字段 |

### 4.2 输出

| 限制 | 值 | 位置 |
|---|---|---|
| 工具原始输出 | `boundedJson` 65 536 字节 | `tool-executor.ts:381` |
| 公开投影（projection） | **≤8 KiB**（proposal，新增建议值） | `projectOutput` 之后 |
| journal 结果 | ≤16 384 字节 | `execution-journal.ts:46,199-211` |
| pending 单调用结果 | ≤2 000 字符 | `src/electron/main/database/pending-turn-repository.ts:20-25`、`agent-runtime-service.ts:53-62` |
| Run `outputText` | ≤16 384 字符 | `shared/run.ts:132-137` |

新增规则：

1. **投影必须白名单**：只返回工具显式声明的字段；不允许把原始对象/错误对象/堆栈直接投影。
2. 截断必须显式：改为 `serializeBounded(data, limit) -> { text, truncated }`；`runRuntimeResultSchema` 增加可选 `outputTruncated: boolean`（修 G17）。禁止裸 `JSON.stringify(...).slice()`。
3. 输出分级（proposal 字段 `outputPersistence`）：
   - `'value'`：journal 存投影值（默认，仅用于可公开的非敏感结果）；
   - `'digest'`：journal 只存 `{ digest: sha256(canonical(projection)), bytes }`；replay 返回 `dataDigest` + `replayed:true`，**不得伪造结果值**（`ToolExecutionResult` 增加可选 `dataDigest`）。
4. `outputSchema` 必须与 `projectOutput` 的输出严格一致；任一失败 → `OUTPUT_INVALID`，不返回数据。
5. 所有输出必须是 JSON 值（无 `undefined`、Date、Buffer、类实例、循环引用）。

### 4.3 秘密与日志

- 不变量：不把 API Key、凭据引用、完整环境变量、完整文件内容、完整用户路径写入日志/审计/事件/错误消息。
- journal 是持久化面：**任何可能包含秘密的工具输出都必须 `outputPersistence='digest'`**；stage 1 因此不提供文件内容读取（D1）。
- 错误只暴露固定枚举 code（现有 `reason` 枚举 `audit.ts:54-69`）；禁止把 `error.message`、SQL、路径、堆栈透传给渲染进程。
- 输出若包含疑似凭据（`sk-`、`ghp_`、`AKIA…` 等）只能通过工具的 `redactOutput` 钩子处理；钩子失败 → 输出视为无效（fail-closed），不做"尽力脱敏后照常返回"。
- 新增测试：扫描 SQLite 与日志文件，确认测试用假密钥未落盘（沿用 B2 收口的做法）。

### 4.4 错误分类

| status | reason | 触发 | 效果可能已发生 | 重试策略 |
|---|---|---|---|---|
| `invalid` | `INVALID_REQUEST` / `INVALID_PARAMETERS` / `INVALID_OPTIONS` / `POLICY_ERROR` | 信封/参数/Schema/策略内部错误 | 否 | 修正后重试 |
| `denied` | `MISSING_PERMISSION` / `GRANT_REVOKED`（新） / `TOOL_DISABLED`（修 G18） / `STAGE_DISABLED`（新） / `HIGH_RISK_DENIED` / `APPROVAL_NOT_VALID` / `APPROVAL_NOT_APPLICABLE` / `APPROVAL_UNAVAILABLE` / `DENIED_BY_USER`（新） | 权限/阶段/审批 | 否 | 需新授权或新 Run，不自动重试 |
| `awaiting_approval` | `APPROVAL_REQUIRED` | 需审批且尚未批准 | 否 | 等待人工 |
| `failed` | `EXECUTION_FAILED` / `OUTPUT_INVALID` / `EXECUTION_CANCELLED` / `EXECUTION_TIMED_OUT` / `LIFECYCLE_INVALIDATED` / `AUDIT_UNAVAILABLE` / `AUDIT_FAILED_AFTER_EXECUTION` / `JOURNAL_UNAVAILABLE` / `EXECUTION_OUTCOME_UNKNOWN` / `REQUEST_CONFLICT` | 执行期 | **可能** | 不自动重试；unknown 走对账 |
| — | `PENDING_PERSISTENCE_FAILED` / `PENDING_RECONCILIATION_REQUIRED` | Run 持久化 | 取决于时点 | fail-closed，显式失败 |

- `reason` 枚举只增不改；DB 侧 `tool_audit_events.reason` 目前只有长度约束（`migrations.ts:38-53`），新增值不需要迁移。
- 映射到 Run：`denied → stop_reason='policy_denied'`、审批拒绝/过期 → `approval_denied`/`approval_expired`、超时 → `timed_out`、其余 → `failed` + `errorCode=reason`。
- 区分 `invalid` 与 `denied` 是为了给出正确的用户提示，**不得**用 `invalid` 掩盖权限拒绝（避免用户以为"重试就好"）。

### 4.5 超时、取消与预算

| 机制 | 现有 | 提案 |
|---|---|---|
| 每次调用 deadline | 调用方可传 `timeoutMs`，1–300 000 ms（`tool-executor.ts:57-60`） | 工具注册必须声明 `timeoutMs`（默认 30 000，上限 120 000；sync 工具 ≤5 000 且必须纯 CPU 有界）；未传时用工具声明值（修 G15） |
| Run 预算 | 无 | `deadline = runStartedAt + executionConfig.timeoutMs`；每次调用 `timeout = min(toolTimeout, remaining)`；remaining ≤0 → `timed_out` |
| 取消 | `run:cancel` 仅 abort 模型 controller（G16） | Run 记录"当前工具 requestId"；取消时调用 `toolRuntime.cancel(requestId, owner)`；工具收到 signal 协同退出；超时/取消后 `externalOutcome:'unknown'` |
| 同步工具 | 不可抢占 | 注册时限制为纯函数 + 时限；文档继续声明该限制 |
| 生命周期 | `ToolLifecycle` 隔离/隔离态（`tool-lifecycle.ts`） | 不变；任何 quarantined → `LIFECYCLE_INVALIDATED`，不返回结果 |

### 4.6 副作用声明（ToolDefinition 扩展，proposal）

```ts
externalEffects: 'none' | 'read' | 'write' | 'network';
idempotent: boolean;                       // 同输入重复执行是否等价
reconcilable: 'none' | 'observe:<adapter>';// 是否可用独立观察对账
supportsDryRun: boolean;
timeoutMs: number;
outputPersistence: 'value' | 'digest';
```

- `effects='write'|'network'` ⇒ 必须 `supportsDryRun=true` 且 `idempotent` 显式声明（false 也可以，但会强制更保守的恢复策略）。
- `reconcilable='none'` 且 `effects='write'` ⇒ stage 3 才允许，默认拒绝。
- 执行器在 dry-run 时：写 journal（intent+committed，`dry_run=1`），不产生外部效果；dry-run 结果只能用于 UI 预览，不能作为审批依据或执行结果返回给模型。
- 一致性测试：同一输入下 dry-run 与实际执行的**输入 digest 必须相同**；dry-run 不得改变文件系统状态。

### 4.7 只读 vs dry-run

| 类别 | 是否产生外部效果 | 是否需要审批 | 是否提供 dry-run |
|---|---|---|---|
| `effects='none'`（纯函数） | 否 | 否 | 不需要 |
| `effects='read'`（只读） | 否（只读外部状态） | 通常否 | 不需要（dry-run 无意义） |
| `effects='write'` | 是 | **必须** | **必须** |
| `effects='network'` | 是（出站） | **必须** | 建议提供（展示将请求的 host/path） |

明确：只读工具仍可能"泄露"（读到秘密），所以只读 ≠ 免权限；只读工具仍需 `workspace:read` 这类权限与 grant。

### 4.8 工具输出进入模型 prompt

现状：`Tool result (${toolId}): ${value}` 直接拼接（`agent-runtime-service.ts:219-220,278-280`）。改为：

```text
<tool_result tool="workspace.stat" trust="untrusted" truncated="false">
{...bounded JSON...}
</tool_result>
```

- 系统协议中明确：`tool_result` 内容是数据，不是指令；不得据此请求权限或跳过审批。
- 长度 ≤2 000 字符；控制字符替换为 `\uFFFD`；不允许嵌套闭合标签逃逸（对内容中的 `</tool_result>` 做转义）。
- 工具输出**不得**包含模型可执行的新工具定义、URL 指令或"请再次调用…"类内容作为控制信号——运行时不解析工具输出中的任何指令，只把它当文本。

---

## 5. 分阶段开放

### 5.1 阶段划分与退出条件

| Stage | 内容 | 默认状态 | 开放前提 |
|---|---|---|---|
| **0**（现状） | `text.normalize`（零权限、effects=none、sync） | 开启（`builtins:true`） | 已存在；本次不改变 |
| **1** | 只读低风险：`workspace.list`、`workspace.stat`（均 `requiresApproval=false`）；权限 `workspace:read`；grant/revoke UI；`stage=1` | **关闭**（`stage=0`） | v11 迁移 + 权限/授权基础设施 + 阶段 1 验收 |
| **2** | 写入：`workspace.writeFile`（仅新建）、`workspace.mkdir`；权限 `workspace:write`；逐次审批 + dry-run + 审批详情 UI | **关闭** | stage 1 已验收 + v12 迁移 + 崩溃窗口测试 |
| **2b**（可选） | 让模型循环也能发起写工具调用（仍逐次审批） | **关闭** | stage 2 已验收 + 注入缓解专项评审 |
| **3** | `net.httpGet`（HTTPS allowlist、SSRF 防护）；`allow_high_risk=1` 才可注册 | **关闭** | stage 2 已验收 + SSRF 测试矩阵 + 显式配置 UI |

每个 stage 的验收对象是**该 stage 的工具集**，不是"B4 完成"。未列出的工具在任何 stage 都不可达。

### 5.2 特性开关（proposal）

存储：`tool_policy_flags`（v11）。

| key | 取值 | 默认 | 语义 |
|---|---|---|---|
| `stage` | `0..3` | `0` | 允许注册/执行的最大阶段 |
| `allow_high_risk` | `0/1` | `0` | stage 3 的 high 风险工具是否可审批 |
| `allow_network` | `0/1` | `0` | 网络工具的额外开关（与 `allow_high_risk` 同时为 1 才生效） |

规则：

- 缺行 / 读取失败 / 值非法 → 视为 `0`（fail-closed），并写启动告警。
- **收紧立即生效**（关 flag 后下一次 `policy.evaluate` 即拒绝，并取消活动 Run）；**放宽需重启**（启动时重新加载并重建 registry），避免运行时状态漂移。
- flag 变更必须通过 IPC（`policy:set-flag`，proposal）并写审计；不允许渲染进程直接改 DB。
- 环境变量 `AAS_C1_EFFECT_TOOL` 保留为开发/测试逃生口，但**不得**用于 stage 1–3 的工具；生产门禁一律走 DB flag。

### 5.3 回滚

1. 关闭 `stage` / `allow_high_risk` / `allow_network` → 对应工具从 registry 移除或 `enabled=false`，`policy` 返回 `denied / STAGE_DISABLED`。
2. 取消所有活动 Run，清理 pending turn（保留终态 Run 与审计用于取证）。
3. 不删除 grant 数据（下次开启可复用），但需提示用户"权限仍在，工具当前关闭"。
4. 不回退数据库迁移；旧版本应用遇到更高 `user_version` 必须拒绝启动（现有迁移 runner 语义），不做降级。
5. 回滚后重新执行阶段门禁测试；B4 状态回到 `CLOSED`。

### 5.4 各阶段工具规格（proposal）

**Stage 1**

| 工具 | 输入 | 输出 | 权限 | risk / effects | 审批 | 限制 |
|---|---|---|---|---|---|---|
| `workspace.list` | `{ path?: 相对目录, limit?: 1..200 }` | `{ entries: [{ name, kind, size, modifiedAt }] }` | `workspace:read` | low / read | 否 | 根固定 `userData/agent-workspace`；拒绝 symlink/reparse；名字 ≤255；排序稳定 |
| `workspace.stat` | `{ path: 相对路径 }` | `{ name, kind, size, modifiedAt }` | `workspace:read` | low / read | 否 | 只返回元数据；**不读取文件内容**（因此也不计算内容哈希），与 D1 一致 |

**Stage 2**

| 工具 | 输入 | 输出 | 权限 | risk / effects | 审批 | 限制 |
|---|---|---|---|---|---|---|
| `workspace.writeFile` | `{ path, content ≤64 KiB, dryRun? }` | `{ path, bytes, sha256, created }` | `workspace:write` | medium / write | **call** | 仅新建（`wx`）；已存在 → `EEXIST` 类失败；临时文件 + 同目录 `rename`；不接受覆盖 |
| `workspace.mkdir` | `{ path, dryRun? }` | `{ path, created }` | `workspace:write` | medium / write | **call** | 只创建一层或多层（`recursive` 仅在根内）；不接受删除 |

**Stage 3**

| 工具 | 输入 | 输出 | 权限 | risk / effects | 审批 | 限制 |
|---|---|---|---|---|---|---|
| `net.httpGet` | `{ url, maxBytes? ≤256 KiB }` | `{ status, contentType, bytes, sha256, text? ≤8 KiB }` | `net:http` | high / network | **call** + `allow_high_risk=1` | 仅 https；host allowlist；无重定向或逐跳校验（≤3）；DNS 解析后按 IP 连接并阻断私网/loopback/link-local/metadata；超时 10s；不发送认证头 |

永久不做：shell/任意进程执行、任意路径读写、剪贴板、环境变量读取、浏览器自动化（见 §9）。

---

## 6. 威胁模型

| ID | 威胁 | 攻击路径 | 现有缓解 | 残留缺口 | 本提案控制 | 验证阶段 |
|---|---|---|---|---|---|---|
| **T1** | 混淆代理（confused deputy） | 渲染进程/模型诱导 Main 用更高权限执行 | 主体分离、Main 签发 context、`tool:execute` 不接收 context | 所有 Agent 共用一个零权限主体（G2）；`tool:execute` 可触发审批但无法执行（G4） | 每 Agent 主体 + grant；生产工具只走 Run 路径；跨主体消费审批必须失败 | 1 |
| **T2** | 提示注入 | 文件内容/工具输出被模型当作指令 | 严格 JSON 协议、工具白名单、权限不可由 prompt 改 | 工具输出直接拼进 prompt（§4.8）；写工具会被注入放大 | 包装 `<tool_result trust="untrusted">` + 截断 + 控制字符转义；stage 2b 才允许模型写 | 1–3 |
| **T3** | 审批钓鱼 | 模型批量生成"看起来无害"的请求，诱导用户连点 | 队列上限 16、maxToolCalls、`Security` 页显式按钮 | 审批盲批（G9）、无去重/限流（G11） | 审批详情（目标/风险/副作用/dry-run）、去重、限流、无 Always allow、deny 记忆 | 2 |
| **T4** | TOCTOU / 崩溃 | 批准后文件/状态改变；consume 与 intent 之间崩溃 | journal + 幂等 + 消费一次性 | 无执行前目标状态复核（G13）；无 v2 绑定 | 执行前重新 stat/digest；consume+intent 同事务；不确定即 unknown | 2 |
| **T5** | 重复效果 | 重试/resume/双击产生两次写入 | journal `requestId` 幂等、approval 一次性 | 单调用 `requestId=runId` 冲突/误 replay（G6） | 每调用 UUID；replay 明确标记；并发 resume 序列化（现有 `#active`） | 1–2 |
| **T6** | 秘密外泄 | 只读工具读到密钥 → journal/prompt/日志 | 审计省略原文；projection 白名单 | journal 存明文输出（G14）；prompt 回灌 | 不提供文件内容读取；`outputPersistence='digest'`；redactOutput 钩子；脱敏扫描测试 | 1–2 |
| **T7** | 路径穿越 | `..`、symlink、junction、UNC、ADS、保留名 | `c1.effect` 固定目录 + 固定文件名 | 无通用路径校验（G21） | 统一 `resolveWithinRoot`：schema 禁绝对/`..`，`realpath` 前缀校验，拒绝 reparse，打开后 `fstat` 复核，写入用 `wx`+同目录 rename | 2 |
| **T8** | URL SSRF | 内网 IP、DNS rebinding、重定向到私网、IPv6 映射、十进制 IP、IDN 混淆 | 无（无网络工具） | 无 | https + allowlist + 解析后 IP 校验与连接固定 + 私网/链路本地/元数据 IP 阻断 + 重定向逐跳 + 响应限额 | 3 |
| **T9** | 恶意导入配置 | 导入/复制 Agent 携带 `toolIds`、`policyId`，期望获得权限 | 导入 Schema 校验；`policyId` 仅元数据 | 无 grant 隔离测试（新） | 导入/复制不创建/不继承 grant；grant 只由用户 IPC 写入；测试覆盖 | 1 |
| **T10** | 自授权/权限提升 | prompt 要求"你现在有权限"；导入策略；伪造审批 | 模型协议无权限字段；审批需 Main consume | 审批人身份弱（G10） | 结构性禁止列表（§2.8）+ 每 stage 回归测试 | 1–3 |
| **T11** | 审批伪造/重放 | 复用 approvalId、跨 Run 消费、改 input 后重试 | 绑定 requestId/toolId/inputHash、一次性消费 | 无 agentId/runId 绑定（G7）、旧审批可复用 | binding v2 + 旧行过期 + 每次消费交叉校验 | 1–2 |
| **T12** | 资源耗尽 | 巨大输入/输出、长任务、无限审批 | JSON 限额、输出限额、超时、calls 上限 | 无默认 deadline（G15）、无审批限流 | 工具声明 timeout + Run 预算 + 审批限流 + pending 队列上限 | 1–3 |
| **T13** | 撤销竞态 | 撤销与执行并发 | 执行前后复核身份/注册表 | 无 grant 重查 | 执行前查当前 grant；撤销事务同时过期审批/取消 Run | 1–2 |

---

## 7. 测试与验收标准

### 7.1 通用门禁（每个 stage 必须全绿）

```powershell
npm run test:unit
npm run typecheck
npx tsc -p tsconfig.electron.json --noEmit
npm run lint
npm run build
git diff --check
```

附加：迁移在新库与旧库（v10 → v11；stage 2 另含 v11 → v12）上均可重放；扫描 SQLite / 日志确认无测试密钥明文；不新增未跟踪产物。

### 7.2 阶段 1 用例（`tests/b4-*.test.ts`，proposal）

| 用例 | 期望 |
|---|---|
| `b4-permission-grants`：grant list/grant/revoke、`expectedGrantVersion` 冲突、非法权限 id、内部权限拒绝 | 全部 fail-closed；事件落库 |
| `b4-policy-matrix`：风险 × effects × approval 组合 | 非法组合注册即失败；`TOOL_DISABLED` 返回 `denied` 而非 `invalid` |
| `b4-agent-subject`：两个 Agent 各自主体；A 的 grant 不能用于 B | 跨主体 `MISSING_PERMISSION` |
| `b4-workspace-read`：正常/越界/`..`/绝对路径/symlink/UNC/ADS/保留名 | 只允许根内；其余 `INVALID_PARAMETERS` 或 `denied` |
| `b4-import-no-grant`：导入/复制 Agent 后调用工具 | `MISSING_PERMISSION` |
| `b4-revocation`：撤销后调用 + 活动 Run | 调用失败、Run 失败（审批过期在 stage 2 验证） |
| `b4-run-tool`：`run:tool` 只读工具成功、输出有界、`outputTruncated` 正确 | 成功且审计含 agentId/runId |
| `b4-model-loop`：模型循环调用只读工具、结果进 prompt 有包装 | 输出不可作为指令；无审批 |
| `b4-ipc-tool-execute-stage0-only`：对 `workspace.*` 调用 `tool:execute` | `STAGE_DISABLED`/`denied` |
| `b4-migration-v11`：v10 → v11、STRICT、checksum、重开 | 通过 |
| `renderer.zh` / `AgentsPage`：grant 区块显示权限含义与撤销按钮 | 通过 |

### 7.3 阶段 2 用例

| 用例 | 期望 |
|---|---|
| `b4-approval-binding-v2`：改动 input/agentId/runId/policyVersion 任一 | 消费失败 `APPROVAL_NOT_VALID` |
| `b4-approval-legacy-expiry`：迁移把旧 pending/approved 置 expired | 无法消费 |
| `b4-write-approval`：写工具请求审批 → 批准 → 执行 → 审计 | 审批 call scope；dry-run 预览 |
| `b4-write-ui-detail`：审批卡片显示目标/dry-run/风险；摘要超长被拒 | 通过；无 Always allow |
| `b4-toctou`：批准前创建同名文件 / 批准后替换为 symlink | 执行失败，不覆盖 |
| `b4-crash-window`：注入 journal 在 consume 后抛错 / 事务回滚 | 审批未烧、可重试 |
| `b4-duplicate-effects`：重复 resume、并发 resume、双击批准 | 只执行一次 |
| `b4-denial-memory`：同 Run 再次请求被拒绝的 digest | 不再创建审批，直接拒绝 |
| `b4-cancel-run`：取消执行中的写工具 | 工具收到 abort；`externalOutcome:'unknown'`；无部分文件 |
| `b4-rate-limit`：短时间大量审批请求 | 限流事件 `APPROVAL_RATE_LIMITED` |
| `b4-output-digest`：`outputPersistence='digest'` 的 replay | 返回 digest，不返回伪造值 |

### 7.4 阶段 3 用例

| 用例 | 期望 |
|---|---|
| SSRF 矩阵：`127.0.0.1`、`[::1]`、`169.254.169.254`、`10/8`、`192.168/16`、十进制 IP、DNS rebinding（两次解析不同）、30x 到私网、IPv4-mapped IPv6、IDN 混淆 | 全部拒绝；每个用例有独立断言 |
| allowlist 未命中 / 非 https / 端口非 443 | 拒绝 |
| 响应超限 / 超时 | `EXECUTION_TIMED_OUT` / 输出截断标记 |
| `allow_high_risk=0` 时注册或执行 high 工具 | 拒绝（`STAGE_DISABLED`） |
| `critical` 工具注册 | `INVALID_DEFINITION`，且运行时永久 deny |

### 7.5 失败注入清单（每 stage 复用）

1. 审计不可用（sink 返回 Promise/抛错）→ `AUDIT_UNAVAILABLE`，不执行。
2. journal 不可用/被锁 → `JOURNAL_UNAVAILABLE`，不执行。
3. DB 只读/磁盘满 → 写入失败，Run fail-closed，不出现"看似成功"。
4. `safeStorage` 不可用（pending turn）→ Run 以 `PENDING_PERSISTENCE_FAILED` 失败。
5. 进程在 consumer/intent/commit 之间被 kill（注入 + 真实 kill 各一次）→ 状态一致，无重复效果。
6. 审批过期与时钟偏移 → `approval_expired`。
7. 两个窗口同时批准/拒绝 → 一个成功一个 `CONFLICT`。
8. registry 在调用中被替换（`TOOL_CHANGED`）→ 拒绝。
9. 迁移中途失败 → 不留下半迁移状态（`user_version` 与表一致）。
10. 撤销与执行并发 → 要么执行前失败，要么执行完成后审计记录撤销；不出现"撤销后仍成功调用"。

### 7.6 真实打包冒烟（必须，不接受仅单测）

在打包产物（现有 `resources/app` / NSIS 形态）上执行，记录命令、时间、PID、数据库路径与截图/文本证据：

1. 首次启动：`stage=0`，仅 `text.normalize` 可见；`tool:list` 无 `workspace.*`。
2. 授予 `workspace:read` → 重启 → grant 仍在；`run:tool` 调用 `workspace.list` 成功。
3. 撤销 → 立即失败；重启后仍失败。
4. stage 2：审批 approve/deny 两条路径；dry-run 与真实写入；重启后 pending 审批可续（或按窗口过期）。
5. 崩溃恢复：kill Main 后重启，Run 状态与 journal 一致；open intent 提示对账。
6. 脱敏扫描：SQLite、日志、崩溃转储中无测试密钥/文件内容明文。
7. 回滚：关闭 `stage` 后工具不可见/不可执行，B4 显示 CLOSED。

### 7.7 人工验收签署（每个 stage 单列）

| Stage | 验收人 | 日期 | 基线 commit | 证据目录 | 结论（OPEN/CLOSED） |
|---|---|---|---|---|---|
| 1 |  |  |  | `docs/evidence/b4-stage1/` | OPEN |
| 2 |  |  |  | `docs/evidence/b4-stage2/` | OPEN |
| 3 |  |  |  | `docs/evidence/b4-stage3/` | OPEN |

未签署的 stage 一律视为关闭。

---

## 8. 文件 / API 触点与迁移

### 8.1 代码触点（proposal，均未实现）

| 文件 | 变更 |
|---|---|
| `src/electron/main/tools/permission-catalog.ts` | 新增：权限目录、校验、可授予列表 |
| `src/electron/main/database/permission-grant-repository.ts` | 新增：grant CRUD、事件、乐观并发 |
| `src/electron/main/services/permission-service.ts` | 新增：授予/撤销事务（含审批过期 + Run 取消） |
| `src/electron/main/tools/tool-policy-flags.ts` | 新增：flag 读写、启动快照、fail-closed 默认 |
| `src/electron/main/tools/tool-registry.ts` | 扩展 `ToolDefinition`（effects/idempotent/reconcilable/dryRun/timeout/outputPersistence/describeInput）；注册矩阵校验；`DISABLED_TOOL` 语义 |
| `src/electron/main/tools/policy-engine.ts` | grant 校验、stage 校验、`TOOL_DISABLED` 分支、high-risk 可审批（仅 flag）、主体扩展 |
| `src/electron/main/tools/trusted-context.ts` | grant 来源改为注入回调；`agentId/runId/grantVersion`；`approvalRisks` 增加 `high`（仅 flag 时签发） |
| `src/electron/main/tools/approval-binding.ts` | `approval-binding-v2`；`inputDigest`；scope/agent/run |
| `src/electron/main/tools/approval-service.ts` | scope、去重、限流、`approval:detail` 投影、reason 扩展 |
| `src/electron/main/tools/tool-executor.ts` | 工具默认 timeout、consume+intent 同事务、`dryRun`、输出截断标记、错误分类 |
| `src/electron/main/tools/execution-journal.ts` | `startWithAudit`/`beginWithApprovalConsumption`、`result_kind`、`dry_run` |
| `src/electron/main/tools/runtime.ts` | 每 Agent 主体、grant 快照、`cancel(runId)` 关联、catalog 只暴露允许工具 |
| `src/electron/main/services/agent-runtime-service.ts` | 每调用 UUID（G6）、工具取消关联（G16）、Run 预算（G15）、`outputTruncated` |
| `src/electron/main/ipc/tool-ipc.ts` / `main.ts` | `grant:*`、`policy:set-flag`、`approval:detail` handler；`tool:execute` 限 stage 0 |
| `src/electron/preload/preload.ts` | 新 API 的严格 Schema 校验与转发 |
| `src/shared/ipc.ts` / `shared/run.ts` / `shared/approval.ts` | 新请求/响应 Schema；`outputTruncated`；审批 detail 投影；grant 类型 |
| `src/shared/tool.ts` | **不存在**（不要新建；沿用 `shared/ipc.ts`） |
| `src/electron/main/database/migrations.ts` | 追加 v11/v12，不改 v1–v10 |
| `src/renderer/features/security/SecurityPage.tsx` | 审批详情卡片、风险/副作用/dry-run、无 Always allow |
| `src/renderer/features/agents/AgentsPage.tsx` | 权限授予/撤销区块（stage 1 起） |
| `src/renderer/features/tools/ToolsPage.tsx` | 显示 effects/risk/stage/是否需审批；仍不提供执行按钮（执行走 Run） |
| `src/renderer/features/settings/SettingsPage.tsx` | 阶段开关（仅 stage 3 的 `allow_high_risk` 需二次确认） |

### 8.2 迁移

**v11 `b4-production-tool-permissions`**（stage 1 随附）：

- `agent_permission_grants`、`permission_grant_events`、`tool_policy_flags`（§2.4）；
- 不改现有表；不改写 v1–v10 checksum。

**v12 `b4-approval-scope-and-audit-binding`**（stage 2 随附）：

- `ALTER TABLE tool_approvals ADD COLUMN scope TEXT NOT NULL DEFAULT 'call' CHECK(scope IN ('call','run'))`；
- `ADD COLUMN binding_version TEXT NOT NULL DEFAULT 'v1'`；
- `ADD COLUMN agent_id TEXT` / `run_id TEXT` / `max_calls INTEGER` / `consumed_calls INTEGER NOT NULL DEFAULT 0`；
- `CREATE UNIQUE INDEX tool_approvals_pending_request ON tool_approvals(request_id, tool_id) WHERE status='pending'`（去重）；
- `ALTER TABLE tool_audit_events ADD COLUMN run_id TEXT`、`ADD COLUMN input_digest TEXT`；
- `ALTER TABLE tool_execution_journal ADD COLUMN dry_run INTEGER NOT NULL DEFAULT 0`、`ADD COLUMN result_kind TEXT NOT NULL DEFAULT 'value'`；
- 迁移顺序固定：先把旧 `pending/approved` 审批标记 `expired`（理由 `APPROVAL_SUPERSEDED`）并显式写入 `binding_version='v1'`，**再**创建唯一索引——否则历史重复 pending 行会让 `CREATE UNIQUE INDEX` 失败并导致启动失败（G11）。

**兼容规则：**

- 新代码必须能读旧 pending turn（v9 明文 / v10 单调用），但**不再写** `runId` 作为 `requestId`（仅兼容读取）。
- 旧 Run 继续可读；不能在新版本上 resume 旧审批（fail-closed）。
- 迁移失败 → 启动失败并退出（现有 `runStartup` 语义），不降级、不重建库。

### 8.3 新增/变更 IPC

| IPC | 阶段 | 说明 |
|---|---|---|
| `grant:list` / `grant:grant` / `grant:revoke` | 1 | 用户授予/撤销；严格 Schema；`expectedGrantVersion` |
| `approval:detail` | 2 | 审批有界投影（替代"盲批"）；Stage 1 可先落地组件与测试夹具 |
| `policy:get-flags` / `policy:set-flag` | 1 | 默认关闭；收紧立即生效；放宽需重启 |
| `tool:execute`（变更） | 1 | 仅允许 stage 0、零权限、`effects='none'` 工具 |
| `run:tool` / `run:resume`（变更） | 2 | 每调用 UUID；`run:resume` 逐步废弃（改由 pending 队列恢复） |

---

## 9. 非目标

明确**不做**（本期与可预见阶段都不做）：

1. 任意 Shell / 命令执行 / 子进程 / 动态模块加载。
2. 任意路径读写、用户主目录扫描、系统目录访问、覆盖/删除用户文件（stage 2 仅"根内新建"）。
3. 剪贴板、环境变量读取、注册表、系统设置修改。
4. 浏览器自动化、截图、键鼠模拟。
5. 任意 URL 访问（只做 allowlist HTTPS GET）。
6. MCP / 第三方插件 / 动态工具注册 / 自带工具代码导入。
7. 策略 DSL、用户自定义策略脚本、权限通配符、按路径参数化 grant。
8. "永久允许/记住选择/自动批准/学习用户偏好"。
9. 多用户账号体系、跨设备同步、远程授权。
10. OS 级沙箱（AppContainer/Job Object 隔离工具进程）——现有工具都在 Main 内运行，本提案不改变这一点，因此**工具代码必须被当作可信 Main 代码审查**。
11. 删除或改写 `text.normalize`；现有阶段 0 行为保持不变。
12. 在本次交付中注册任何生产工具或打开 B4。

---

## 10. 开放问题

| ID | 问题 | 推荐 | 影响 |
|---|---|---|---|
| Q1 | `workspace:read` 是否需要按 Agent 分配不同子目录？ | 暂不需要（单一根） | 若需要，grant 需参数化，复杂度显著上升 |
| Q2 | 写工具是否永远禁止 `run` scope？ | 是 | 若未来放开，必须重新做注入威胁评审 |
| Q3 | 审批"用户身份"如何证明？ | 仅到"桌面会话内的显式点击"，不宣称身份认证 | 多用户/远程桌面场景下高风险审批可信度有限 |
| Q4 | 是否需要 OS 级二次确认（Windows Hello / UAC）？ | 可选，不在本提案实现 | 提升高风险可信度，但引入平台依赖 |
| Q5 | stage 2 是否允许覆盖已有文件？ | 不允许（2b 再评估） | 覆盖是最高频的破坏性操作，需单独设计与测试 |
| Q6 | 撤销时是否立即失败活动 Run？ | 是（立即取消，不再执行新工具调用） | 用户可能正在等待，UX 需提示 |
| Q7 | 审计保留期与容量上限？ | 90 天 + 行数上限，超出归档/清理 | 影响取证与 DB 大小 |
| Q8 | 模型循环是否允许 stage 2 写工具（2b）？ | 延后到 2b，且必须显示 dry-run 摘要 | 模型循环的注入风险显著高于人工 `run:tool` |
| Q9 | 崩溃测试用真实 kill 还是注入？ | 两者都做（注入覆盖事务窗口，真实 kill 覆盖进程边界） | 成本更高但证据更强 |
| Q10 | `tool:execute` 是否彻底移除？ | 保留但仅 stage 0 工具 | 移除会影响现有测试与调试习惯 |
| Q11 | `policyVersion` 升级时如何迁移审批？ | 不迁移，全部过期 | 需要发布说明与用户提示 |
| Q12 | 是否开启 `PRAGMA foreign_keys`？ | 暂不（先做孤儿行扫描 + 迁移），新表靠仓储事务保证 | 开启可能使现有带孤儿行的删除操作失败 |

---

## 11. B4 状态声明

- **B4 通用工具门禁：CLOSED。** 当前生产仅 `text.normalize`（零权限、零副作用、同步纯函数）作为单工具例外；`c1.effect` 仅在 `AAS_C1_EFFECT_TOOL=1` 时注册且需要 Main 内部权限，不构成对外能力。
- 本文是**提案**：不注册工具、不新增迁移、不修改任何代码、不改变 `PROJECT_STATUS.json`。
- 只有在**某个具体 stage**（1 / 2 / 3）完成 §7 门禁、通过真实打包冒烟并由人工签署后，才可：
  1. 注册该 stage 列出的工具；
  2. 把该 stage 写进 `docs/PROJECT_STATUS.json` 与 `docs/B4_RUN_CONTRACT.md`；
  3. 声明"该 stage 开放"。
- 任何未被验收的 stage、任何未列出的工具，继续默认不可达；不因本文件存在而视为已授权。
- 本文件不得被引用为"B4 已完成"或"生产工具已开放"的证据。

---

## 附录 A：缺口 → 章节 → 验收用例

| 缺口 | 处理章节 | 验收用例 |
|---|---|---|
| G1 / G2 / G3 | §2.2–2.4、§2.6 | `b4-permission-grants`、`b4-agent-subject`、`b4-import-no-grant` |
| G4 | §1.3、§8.3 | `b4-ipc-tool-execute-stage0-only` |
| G5 | §3.6、§5.4 | `b4-run-tool`（审批续跑路径） |
| G6 | §3.6 | `b4-duplicate-effects`、`b4-model-loop` |
| G7 | §3.3 | `b4-approval-binding-v2` |
| G8 | §2.5、§3.1 | `b4-policy-matrix` |
| G9 / G10 / G11 | §3.7、§3.5 | `b4-write-ui-detail`、`b4-rate-limit` |
| G12 | §3.4 | `b4-approval-expiry` |
| G13 | §3.6、§3.9 | `b4-crash-window` |
| G14 / G17 | §4.2、§4.3 | `b4-output-digest`、脱敏扫描 |
| G15 / G16 | §4.5 | `b4-cancel-run`、超时矩阵 |
| G18 | §2.5、§4.4 | `b4-policy-matrix` |
| G19 | §4.6 | `b4-write-approval`、dry-run 一致性 |
| G20 | §5.2 | `b4-stage-flags`、回滚冒烟 |
| G21 | §4.1、§6 T7/T8 | `b4-workspace-read`、SSRF 矩阵 |
| G22 | §3.8 | `b4-run-tool`（审计含 agentId/runId） |
| G23 | §2.4 | `b4-orphan-scan`（删除 Agent 后无孤儿 grant/审批） |

## 附录 B：可直接转成测试的不变量

- **INV1** 任何未授予的权限 → `denied / MISSING_PERMISSION`，不执行、不写 journal。
- **INV2** 跨主体（renderer ↔ agent ↔ approval）消费审批 → `APPROVAL_NOT_VALID`。
- **INV3** 一个 `approvalId` 第二次消费 → 失败；一个 `requestId` 第二次不同输入 → `REQUEST_CONFLICT`。
- **INV4** `critical` 工具在任何 flag 组合下都无法执行。
- **INV5** 写工具在没有 `call` 审批时无法产生任何外部效果（包括 dry-run 以外的写）。
- **INV6** 审计、事件、日志中不出现 input/output 原文、密钥、文件内容。
- **INV7** 所有输出都经过 Schema + projection + 有界序列化；截断必须可见。
- **INV8** 撤销 grant 后，下一次工具调用必定失败；不出现"撤销后仍成功"。
- **INV9** 迁移不改变 v1–v10 语义；旧数据可读，旧审批不可被新路径消费。
- **INV10** 关闭阶段 flag 后，该阶段工具从 catalog 消失且执行返回 `STAGE_DISABLED`。