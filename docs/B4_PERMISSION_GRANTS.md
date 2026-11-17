# B4 Stage 1：权限授予存储基础

**状态：** Stage 1 **存储基础已实现**，等待人工评审；**B4 通用工具门禁仍为 CLOSED**。
**分支：** `codex/b4-permission-grants`（base `main` `11c4550`）。
**范围：** 仅迁移 v11、权限目录、Main-only `PermissionGrantRepository`、测试与文档。
**未范围：** Runtime、AgentRuntimeService、ToolRegistry、PolicyEngine、IPC、Preload、Renderer、UI、生产工具注册。

> 本文不代表 Stage 1 已验收。它只说明“授权可以成为持久化、可撤销、可审计的系统事实”这一存储前提已经落地；权限尚未被任何运行时消费，因此当前生产可达工具仍只有 `text.normalize`。

---

## 1. 新增内容

| 文件 | 内容 |
|---|---|
| `src/electron/main/database/permission-grant-migration.ts` | 迁移 v11 `b4-production-tool-permissions` |
| `src/electron/main/database/migrations.ts` | 注册 v11；v1–v10 的名称、checksum、迁移体不变 |
| `src/electron/main/tools/permission-catalog.ts` | 代码化权限目录、严格 id 校验、可授予判断 |
| `src/electron/main/database/permission-grant-repository.ts` | Main-only 授予/撤销/事件/乐观并发/策略 flag 存储 |
| `tests/database/permission-grant-repository.test.ts` | v11 schema/约束/回滚 + 仓储行为 |
| `tests/permission-catalog.test.ts` | 目录、语法、内部权限边界 |

没有修改 `ToolRuntime`、`AgentRuntimeService`、`ToolRegistry`、`PolicyEngine`、IPC、Preload、Renderer 或任何 UI 文件；没有注册新工具；没有打开 B4。

---

## 2. 迁移 v11 `b4-production-tool-permissions`

```sql
CREATE TABLE agent_permission_grants (
  agent_id      TEXT NOT NULL,
  permission    TEXT NOT NULL,
  granted_at    TEXT NOT NULL,
  granted_by    TEXT NOT NULL CHECK(granted_by IN ('user_explicit')),
  grant_version INTEGER NOT NULL CHECK(grant_version >= 1),
  revoked_at    TEXT,
  revoke_reason TEXT CHECK(revoke_reason IN
    ('user_revoked','agent_deleted','tool_unavailable','policy_change')),
  PRIMARY KEY (agent_id, permission)
) STRICT;

CREATE TABLE permission_grant_events (
  id         TEXT PRIMARY KEY,
  agent_id   TEXT NOT NULL,
  permission TEXT NOT NULL,
  action     TEXT NOT NULL CHECK(action IN ('granted','revoked','regranted')),
  actor      TEXT NOT NULL CHECK(actor IN ('user')),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX permission_grant_events_agent
  ON permission_grant_events(agent_id, created_at);

CREATE TABLE tool_policy_flags (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL CHECK(value IN ('0','1','2','3')),
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK(updated_by IN ('user','startup_default'))
) STRICT;

PRAGMA user_version = 11;
```

设计要点：

- **STRICT + CHECK 兜底**：时间戳由仓储写 UTC ISO；版本、动作、actor、撤销原因、flag 值/更新者都由数据库再拦一层。
- **不声明外键**：`agent_permission_grants` 不 `REFERENCES agent_definitions`。删除 Agent 时必须先由 Main 的删除钩子在同一事务内 `revokeAllForAgent(..., 'agent_deleted')`，否则会留下孤儿 grant；该钩子属于 Stage 1 剩余接线，本轮未接入。
- **当前连接实际启用了外键检查**：`DatabaseManager` 以 `enableForeignKeyConstraints: true` 打开连接。因此 v11 明确“不加 FK”不是假设外键关闭，而是避免 Agent 删除顺序被数据库级联绑定；若未来要加 FK，必须先做孤儿行迁移。
- **事件是追加日志**：授予、撤销、重授予都追加 `permission_grant_events`，不更新/删除历史事件。
- **flag 存储**：`value` 是 TEXT 的 `'0'..'3'`。`stage` 用 `0..3`；`allow_high_risk`/`allow_network` 的语义应为 `0/1`，逐 key 收紧属于 Stage 2/3 flag 消费接线，本轮仓储只执行存储层 `0..3` 边界。

---

## 3. 权限目录（`permission-catalog.ts`）

权限 id 语法：

```text
namespace ":" name
namespace ::= /[a-z][a-z0-9]*/
name      ::= /[a-z][a-z0-9-]*(\.[a-z0-9-]+)*/
总长 <= 100；区分大小写；禁止空白/控制字符
```

目录是代码所有、冻结的数组；新增权限必须改源码并随声明它的工具一起评审。

| 权限 | stage | internalOnly | userGrantable | 语义 |
|---|---|---|---|---|
| `workspace:read` | 1 | 否 | 是 | 固定 Agent 工作根内的有界元数据读取 |
| `workspace:write` | 2 | 否 | 是 | 固定根内新建文件/目录 |
| `net:http` | 3 | 否 | 是 | allowlist HTTPS GET |
| `c1:effect` | internal | 是 | 否 | Main 内部 C1 effect 写入 |
| `tool:reconcile` | internal | 是 | 否 | Main 内部 open-intent 对账 |

API：

- `permissionIdSchema`：严格语法校验。
- `getPermissionDefinition(value)`：语法合法且已编目才返回目录项。
- `assertPermissionId(value)`：非法 → `INVALID_PERMISSION_ID`；语法合法但未知 → `UNKNOWN_PERMISSION`（不把拼写错误当成“永远缺权限”）。
- `isUserGrantable(value)` / `listUserGrantablePermissions()`：只暴露用户可授予集合；内部权限永不出现在授予列表。
- `PERMISSION_CATALOG` 为冻结只读元数据，不含任何资源路径或 URL 参数。

---

## 4. `PermissionGrantRepository`（Main-only）

构造：`new PermissionGrantRepository(databaseManager)`。不接收 renderer 的 `event.sender`、窗口、request 或任意调用方身份；`granted_by` 只能是 `user_explicit`，事件 actor 只能是 `user`。

### 4.1 输出类型与错误

输出均经严格 Zod 校验：

- `PermissionGrant { agentId, permission, grantedAt, grantedBy:'user_explicit', grantVersion, revokedAt, revokeReason }`
- `EffectivePermissions { agentId, permissions, grantVersion }`
- `RevokeAllResult { agentId, revokedCount, grantVersion }`
- `ToolPolicyFlag { key, value, updatedAt, updatedBy }`

错误只有固定 code，不带 SQL/行/路径/异常原文：

| code | 触发 |
|---|---|
| `VALIDATION_ERROR` | 非法 UUID、权限语法、未知权限 id、非法 reason/flag key/value/updatedBy、非法 expected version |
| `NOT_FOUND` | `grant` 的 Agent 不存在；`revoke` 没有对应 grant 行 |
| `CONFLICT` | `expectedGrantVersion` 不匹配、重复授予活动权限、撤销已撤销权限、行被并发改写 |
| `FORBIDDEN` | `grant` 目标为内部权限或不可由用户授予 |
| `DATABASE_ERROR` | SQLite/事务失败，或库中行无法通过严格解码（fail-closed） |

### 4.2 方法

| 方法 | 行为 |
|---|---|
| `list(agentId)` | 返回该 Agent **全部** grant（含 revoked），按 permission 升序；Agent 不存在返回 `[]` |
| `effective(agentId)` | 只返回 `revoked_at IS NULL` 的权限；`grantVersion` 是**全部行（含已撤销）**的最大版本，无行时为 `0` |
| `grant(agentId, permission, expectedGrantVersion)` | 校验 Agent 存在、权限已编目且用户可授予、版本；无行要求 expected=0；已撤销按当前版本重授予并清空撤销字段；活动行拒绝 |
| `revoke(agentId, permission, reason, expectedGrantVersion)` | 只撤销活动行；写 `revoked_at`/`revoke_reason`，`grant_version + 1`，追加 `revoked` 事件；撤销已撤销行或版本不符 → `CONFLICT` |
| `revokeAllForAgent(agentId, reason)` | 单事务撤销该 Agent 所有活动 grant，返回撤销数量与最新版本；已撤销行不动；重复调用 `revokedCount=0` |
| `listFlags()` / `getFlag(key)` / `getFlagValue(key)` | 读取策略 flag；`getFlagValue` 在缺行时返回 `0`（fail-closed 默认） |
| `setFlag(key, value, updatedBy)` | 严格校验 key/value/updatedBy 后 upsert；重复 set 只保留一行 |

`list`/`effective` 对不存在的 Agent 返回空结果而不是 `NOT_FOUND`：它们是无副作用的读取，空结果不构成授权，也便于删除后清理与 UI 显示。

`revoke` 允许撤销**已编目**的权限（即使它现在是 internal-only 或已不可授予），因为降低权限不应被目录元数据变化阻塞；`grant` 则必须 `userGrantable`。

### 4.3 版本与并发

- `grant_version` 是每 `(agent_id, permission)` 的乐观并发令牌，从 `1` 开始。
- 首次授予 expected 必须为 `0`；重授予/撤销必须传当前版本；成功后版本 `+1`。
- 检查与条件 `UPDATE ... WHERE grant_version = ?` 都在同一个 `BEGIN IMMEDIATE` 事务内，两个窗口不能静默互相覆盖。
- 事件与行变更同一事务：事件插入失败则 grant/revoke 全回滚（测试通过删除事件表注入验证）。

---

## 5. 安全边界

1. **仅 Main**：仓储位于 `src/electron/main/database/`，不进入 `src/shared`、Preload 或 Renderer；没有 `event.sender` 参数。
2. **用户显式操作**：写入 API 只由 Main 组合根在用户显式授予/撤销时调用；模型输出、导入 Agent 配置、provider 响应均无字段可写入 grant。
3. **内部权限不可授予**：`c1:effect`、`tool:reconcile` 的 `grant` 返回 `FORBIDDEN`，也不会出现在 `listUserGrantablePermissions()`。
4. **撤销立即生效（存储层）**：撤销提交后 `effective` 不再返回该权限；真正“下一次工具调用失败”需要 Stage 1 剩余的策略接线。
5. **不留秘密**：表只存 Agent UUID、权限 id、动作、actor、时间和原因枚举；不存 prompt、工具输入/输出、路径、URL、密钥或异常原文。
6. **fail-closed**：非法/未知权限、非法行、非法 flag、缺失 Agent 写入均拒绝；缺失 flag 读为 `0`。
7. **无 IPC 攻击面**：本轮没有新增任何 IPC/Preload 通道，B4 门禁未改变。

---

## 6. Stage 1 剩余接线（未实现）

1. **删除钩子**：`AgentRepository.delete`（或删除 Service）在同一事务内调用 `revokeAllForAgent(id, 'agent_deleted')`，并取消该 Agent 的活动 Run；补孤儿扫描测试。目前直接删除 Agent 会留下 grant 行（测试明确覆盖该现状）。
2. **PermissionService**：把“授予/撤销 + 撤销时过期 pending/approved 审批 + 取消活动 Run”组合成单事务，落实策略文档 §2.7/§3.9；仓储本身不碰审批与 Run。
3. **IPC/Preload/shared 契约**：`grant:list` / `grant:grant` / `grant:revoke`、`policy:get-flags` / `policy:set-flag` 的严格请求/响应 Schema、`expectedGrantVersion` 与二次确认文案。
4. **策略与主体**：`agent:<agentId>` 主体签发、Run 启动快照、每次调用前重查 `effective`、`PolicyEngine` 消费 grant 与 stage flag；撤销竞态 fail-closed。
5. **Registry 目录校验**：工具 `requiredPermissions` 必须是目录成员；内部权限只允许 Main 内部组合根工具。
6. **Flag 消费与启动默认**：`stage`/`allow_high_risk`/`allow_network` 的逐 key 语义、启动快照、`startup_default` 首次写入、收紧立即生效/放宽需重启。
7. **UI**：Agents 页授予/撤销区块、Settings 阶段开关（仅 `allow_high_risk` 二次确认）；不提供 “Always allow”。
8. **阶段验收**：撤销/跨 Agent/导入无授权/迁移重放/打包冒烟测试与人工签署，写入 `docs/evidence/b4-stage1/`。

在此之前，Stage 1 **未完成**，B4 保持 CLOSED。

---

## 7. 验证

本轮实际执行（详见交付说明）：

```powershell
npx vitest run tests/permission-catalog.test.ts tests/database/permission-grant-repository.test.ts
# 2 files / 35 tests passed

npx vitest run tests/permission-catalog.test.ts tests/database/permission-grant-repository.test.ts `
  tests/database/agent-migration.test.ts tests/database/audit-repository.test.ts `
  tests/database/database-manager.test.ts tests/database/pending-turn-repository.test.ts
# 6 files / 101 tests passed

npm run typecheck                            # exit 0
npx tsc -p tsconfig.electron.json --noEmit   # exit 0
npm run lint                                 # exit 0
npm run test:unit                            # 59 files / 1116 tests passed
```

新增测试覆盖：

- v11 注册顺序、名称/checksum、STRICT、列、索引、无外键、v10→v11 升级、重放、DDL 冲突全回滚；
- grant / regrant / revoke / version conflict / 未知权限 / 内部权限 / 缺失 Agent / 非法 reason；
- 事件与行的事务原子性（grant 与 revoke 两侧）、`revokeAllForAgent` 幂等与跨 Agent 隔离；
- 严格行解码（未知目录 id → `DATABASE_ERROR`）、Agent 删除未接钩子的孤儿现状与钩子模拟；
- flag 缺省、0..3 边界、非法 key/value/updatedBy、upsert；
- 权限目录语法、未知 id、内部权限不可授予、冻结元数据。

---

## 8. 已知限制 / 开放项

- 没有 `listEvents` 公共方法；测试直接查询 `permission_grant_events`。若未来审计 UI 需要，应另加只读、分页、严格投影的 API。
- `tool_policy_flags` 仓储层对三个 key 都接受 `0..3`；逐 key 语义约束与启动默认留给后续接线。
- 没有 grant 事件保留期/容量上限。
- 没有外键；全部完整性依赖仓储事务与未来的删除钩子。
- 未执行真实 Electron/数据库 Smoke、打包冒烟或用户库迁移；本轮只跑单元测试与两套类型检查。
- 未提交、未推送、未创建 PR、未合并。
## Agent deletion lifecycle (P0)

- AgentService.delete validates version first, then cancels active Runs, revokes grants with reason `agent_deleted`, deletes pending turns for those Runs, and finally deletes the Agent.
- Order is fail-closed: if a later step fails, the Agent may remain, but it has no active Runs or grants.
- `RunRepository.cancelActiveForAgent` writes terminal cancelled Runs and `run_cancelled` events.
- Tests cover ordering, conflict no-op, run cancellation and event/terminal preservation.

## Permission audit and tool picker (P0)

- `permission:events` returns bounded newest-first grant/regrant/revoke events for an Agent.
- Security shows the latest events for the selected Agent after load and after grant/revoke.
- Agent create/edit offer checkboxes from the registered tool catalog while keeping a free-text fallback for not-yet-registered IDs.
