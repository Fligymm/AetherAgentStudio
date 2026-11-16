# W2 任务推进书（C1/A3 收口与最小工具准入）

**文档版本：** V1.0
**建立日期：** 2026-11-14（Asia/Shanghai）
**执行基线：** 分支 `codex/w2-0-c1-a3`；HEAD `df3bce5161909117a2e34b2487defbe5fb3eee54`；无 upstream；领先 `origin/main` 24 个本地提交
**适用阶段：** W2（C1/A3 收口）→ 最小生产工具准入评审 → Phase 7 之前
**文档性质：** 执行计划与任务状态板。**不构成阶段验收、门禁变更、真实运行授权、提交/推送/合并授权。**

> 本文件只维护“任务执行状态、优先级、证据索引”。阶段与门禁结论仍以[任务推进书](任务推进书.md)、[PROJECT_STATUS.json](PROJECT_STATUS.json)、[实时任务开发记录.md](实时任务开发记录.md)为准；如本文件与上述结论冲突，立即修正本文件，不得反向修改门禁。

---

## 0. 为什么单独开这份推进书

2026-11-14 的只读专项审查确认：控制面代码已基本成型，Main 已装配 `ToolRuntime`，当时生产工具目录为空；C1 仍为 FAIL，A3 仍未通过，B3 Runtime Gate 仍关闭。2026-11-15 P2-1 仅在单工具例外下注册 `text.normalize`。

既有[任务推进书](任务推进书.md)的 Wave 2 主要列的是 B4 的 `W2-1..W2-5`（Run 状态机、工具链、审批投影）。这些任务在 C1/A3 未收口前不能启动，因此不能直接当作“下一阶段执行队列”。

本文件把审查报告中的优先级落成可执行任务卡，并规定：

1. **P0-1/P0-2** 为初始序列；完成后其余任务均明确阻塞条件，必须逐项授权；
2. 任何任务完成后，必须按第 6 节更新本文件；
3. 任务完成 ≠ 门禁通过；只有人工验收才能改阶段/门禁结论。

---

## 1. 当前结论与门禁快照

### 1.1 一句话状态

> **控制面已成型、执行路径已接入首个零副作用工具 `text.normalize`；C1 已人工验收通过（PASSED / ACCEPTED，app-owned 清理 + 进程边界）；A3 已由用户人工验收通过（per-user NSIS 安装形态）；界面默认中文；已发布未签名 v0.1.0；C1 已关闭，B4 未开放。**

### 1.2 门禁快照（2026-11-15，冻结）

| 门禁 | 状态 | 说明 |
|---|---|---|
| C1 控制面 | **PASSED / ACCEPTED（2026-11-16 人工验收）** | 用户核对并接受 app-owned 资源清理 + 进程边界证据；审计/journal 原子性、C1-only `c1.effect`、自动文件对账、真实崩溃/取消/超时、Job Object preassign 1/1 PASS、真实并发 2 2/2 PASS；验收记录：[C1 人工验收记录](C1_ACCEPTANCE.md) |
| A3 真实生命周期验收 | **ACCEPTED（用户人工验收；per-user NSIS）** | 用户 2026-11-15 人工验收通过，接受每用户 NSIS 安装形态；Win11 VM 标准用户完成 74 文件安装、中文 UI、`0.1.0→0.1.1` 升级、卸载、重装、数据保留；**C1 已 PASSED / ACCEPTED** |
| B3 产品配置闭环 | **ACCEPTED（历史结论）** | W1-1..W1-3 已人工验收并合并；不等于 Runtime 开放 |
| B3 Runtime Gate | **CLOSED（默认仅 `text.normalize`；C1-only `c1.effect` 默认关闭）** | 未解除；C1-only effect 仅在显式环境/测试目录下注册，默认不进入正常生产启动 |
| B4 Runtime/工具/审批 | **未开放** | `W2-1..W2-5` 不得启动 |
| Production Tool IPC | **单工具例外** | `tool:list`/`tool:execute`/`tool:cancel` 已对 `text.normalize` 生效；其余工具不存在/默认拒绝；不提供执行 UI |
| 真实副作用工具执行 | **未授权** | 包括文件、网络、模型、Shell、凭据、剪贴板、子进程 |

### 1.3 冻结与 A3 验收（2026-11-15）

### 1.3 C1 解冻与 A3 验收（2026-11-16）

用户已授权 **C1 解冻并补齐**；A3 安装形态已人工验收。因此：

- **C1 = PASSED / ACCEPTED（2026-11-16 人工验收）**；**A3 = ACCEPTED（用户人工验收；per-user NSIS）**；
- **B3 Runtime Gate 默认 CLOSED**（仅 `text.normalize`；C1-only `c1.effect` 默认关闭）；**B4 未开放**；
- C1 补齐工作面打开，但仍不注册第二个生产工具，除非另有 B3 明确决定；
- P2-2 仅便携 ASAR；A3 已用实际未签名 NSIS 完成每用户安装/升级/卸载/重装验证；
- 用户决定暂不购买正式签名证书；默认未签名 + SHA-256 清单，正式签名保留为可选环境变量路径。

### 1.4 已核实的事实

- 分支/HEAD/无 upstream/24 个本地提交与审查报告一致；
- `PAGE_SECURITY.diff`：22,167 bytes，SHA-256 `30A656DCA7A3923E9EA3B3850663061BE6AEAADFCD3BB094A2485F49482F22E5`；
- `tools/dsh-status-badge/**`：5 个未跟踪文件，10,443 bytes；
- 工作区 staged/unstaged 为空；stash 未被触碰；
- 2026-11-14 22:52 复跑：Vitest **43/43 文件、920/920 项通过**；两套 typecheck、lint 退出 0；
- 隔离测试 190/190、Build 本轮未复跑；矩阵证据未绑定最终构建摘要。

### 1.5 证据强度口径

| 等级 | 含义 |
|---|---|
| **S（强）** | 代码 + 本轮复跑通过的自动化测试；或真实运行证据且已核验哈希、与结论直接对应 |
| **M（中）** | 代码 + 针对性测试通过，但未在真实 Main/IPC/Electron 路径验证 |
| **W（弱）** | 仅有隔离脚本、仅有类级测试、或证据与最终提交/生产路径未绑定 |
| **N（无/UNKNOWN）** | 未实现，或没有可核验证据；不得用推测补位 |

---

## 2. 任务状态板

> 状态词：`NEXT` 下一项；`READY` 可启动（授权已具备）；`IN PROGRESS` 执行中；`BLOCKED` 阻塞；`DONE` 已完成（仍需在日志中分别记录四状态）；`DEFERRED` 暂缓。

| 编号 | 优先级 | 任务 | 状态 | 依赖 | 启动授权 | 门禁影响 | 证据 |
|---|---|---|---|---|---|---|---|
| P0-1 | P0 | Main 启动恢复与失败关闭的装配合同 | **DONE（代码/测试/证据完成；未验收、未提交）** | 无 | 已授权（“开始P0-1”） | C1 装配/恢复；门禁未变 | [main-startup.test.ts](../tests/main-startup.test.ts) |
| P0-2 | P0 | 工具取消与超时的 IPC 合同 | **DONE（代码/测试/证据完成；未验收、未提交）** | P0-1 已完成；已授权 | 已授权扩展生产工具 IPC | C1；B3R 解释未变 | [tool-cancellation.test.ts](../tests/tool-cancellation.test.ts) |
| P0-3 | P0 | 对账与补偿策略（设计 + Main-only 接口） | **DONE（代码/测试/证据完成；未验收、未提交）** | P0-1/P0-2 已完成；证据来源已定义 | 已授权（“推进P0-3”） | C1；门禁未变 | [reconciliation-service.test.ts](../tests/reconciliation-service.test.ts) |
| P1-1 | P1 | 非管理员与 ACL 证据 | **DONE（脚本/测试/证据完成；A3 未验收、未提交）** | 用户授权；主机隔离根 | 已授权（“开始P1-1”） | A3；门禁未变 | [标准用户 ACL 证据](evidence/p1-1/p11-standard-user-20261115c/evidence.json) |
| P1-2 | P1 | Electron 内残留注入矩阵 | **DONE（脚本/测试/证据完成；A3 未验收、未提交）** | P1-1 已完成；授权 | 已授权（“P1-2授权”） | A3；门禁未变 | [残留矩阵证据](evidence/p1-2/p12-residue-20261115a/evidence.json) |
| P2-1 | P2 | 首个零副作用工具准入 | **DONE（首个 `text.normalize` 已注册；B3 单工具例外；未验收、未提交）** | P0-3/P1 完成；B3 Runtime Gate 单工具例外 | 已授权（“推进P2-1”） | B3R/B4；仅 `text.normalize` | [P2-1 报告](P2-1_FIRST_TOOL.md) / [tool-text-normalize.test.ts](../tests/tool-text-normalize.test.ts) |
| P2-2 | P2 | Phase 7 安装包/asar | **DONE（便携 ASAR + 数据行为；系统安装器/签名未执行；未验收）** | C1/A3 未通过；用户有限授权 | 已授权（“授权进行P2-2”） | Phase 7 未通过 | [P2-2 报告](P2-2_PHASE7_PACKAGING_REPORT.md) / [ASAR 证据](evidence/p2-2/p22-asar-20261115a/evidence.json) |

**P0-1、P0-2、P0-3、P1-1、P1-2、P2-1、P2-2 已完成代码/测试/证据；阶段均未验收。B3 Runtime Gate 默认关闭（仅 `text.normalize`；C1-only `c1.effect` 默认关闭）；Phase 7 仅便携 ASAR，不是系统安装器/签名。** 当前没有已授权任务；系统安装器/签名/发布需另行授权。

---

## 3. 优先级与依赖

### 3.1 排序理由

1. **P0-1 先行**：范围小、不新增 IPC、不注册工具、不运行 Electron；能把目前完全没有装配测试的启动/恢复路径固定下来。
2. **P0-2/P0-3 是 C1 的核心阻塞**：取消/超时与对账/补偿合同已补（P0-2/P0-3），但真实生产工具取消/超时、真实 OS 对账/补偿仍未闭合，C1 不能仅凭合同通过；两者都扩展接口，已分别授权。
3. **P1-1/P1-2 可与 P0 并行**（授权后）：它们只改隔离夹具/证据，不改生产代码；用于补 A3 的普通用户与残留注入空白。
4. **P2-1 必须在 P0-2/P0-3 之后**：两者合同已完成；首个生产工具一旦注册，就会暴露取消、超时、对账、审批的真实缺口。
5. **P2-2 最后**：安装包会把 ACL、升级、卸载和发布风险一次放大。

### 3.2 依赖图

```mermaid
flowchart TD
  P01["P0-1 启动恢复装配合同"]
  P02["P0-2 取消/超时 IPC 合同"]
  P03["P0-3 对账/补偿策略"]
  P11["P1-1 非管理员/ACL"]
  P12["P1-2 Electron 残留注入"]
  P21["P2-1 首个零副作用工具"]
  P22["P2-2 安装包/asar"]

  P01 --> P02
  P01 --> P03
  P02 --> P21
  P03 --> P21
  P11 --> A3["A3 验收"]
  P12 --> A3
  P21 --> B3R{"B3 Runtime Gate"}
  A3 --> B3R
  B3R --> P22
```

> 注：P1-1/P1-2 与 P0-1/P0-2/P0-3 无硬依赖，可在授权后并行；上图只表达“进入验收/门禁”的汇合关系。

---

## 4. 任务卡

### P0-1 Main 启动恢复与失败关闭的装配合同（已完成）

| 字段 | 内容 |
|---|---|
| 编号/优先级 | P0-1 / P0 |
| 规模 | S–M |
| 状态 | **DONE（代码/测试/证据完成；阶段未验收；未提交）** |
| 门禁 | C1（Main 装配/恢复）；门禁未变 |
| 目标 | 把启动恢复、空注册表、损坏 journal 退出、数据库失败退出提取为可注入依赖的 Main 装配函数，并用测试固定行为 |
| 修改范围 | 新增 `src/electron/main/startup.ts`；`main.ts` 改为薄调用；新增 `tests/main-startup.test.ts` |
| 前置条件 | 用户明确授权；工作区保护基线不变；已读 `main.ts`、`runtime.ts`、`execution-journal.ts` |
| 不包含 | 不新增 IPC；不注册工具；不改 preload；不运行 Electron；不做非管理员/安装包 |
| 测试方式 | 临时 SQLite；构造 open intent；构造损坏 `result_json`；注入 fake `quit`/`log`；断言不重放、退出被调用。窗口创建不在提取边界内，以 `status === 'quit'` + `main.ts` 单分支审查替代，不伪造断言 |
| 验收标准 | 新增 4–6 项测试通过；现有 920 项仍通过（新增后 925）；两套 typecheck、lint 通过；`main.ts` diff 仅为搬移 + 注入；无新构建产物 |
| 风险 | 启动顺序/退出路径变化；缓解：逐段搬移、保持调用顺序、只注入边界依赖 |
| 证据字段 | 命令、退出码、测试统计、diff 摘要、门禁是否变化、工作区前后快照 |
| 结果 | 新增 5 项装配测试；全量 **44 文件 / 925 项**通过；两套 typecheck、lint 退出 0；门禁未变 |

**实际执行步骤（2026-11-14）**

1. 新增 `startup.ts`，导出 `runStartup(manager, hooks)`；hooks 为 `onDatabaseReady`、`quit`、`warn`、`error`。
2. 保持现有顺序：数据库初始化失败 → `quit()`；`onDatabaseReady`（创建 AgentService）；`createToolRuntime` → `recover()`；损坏 → `quit()`；`RECONCILE_REQUIRED` → 有界报告；正常 → 返回 runtime。
3. `main.ts` 只保留调用与赋值，不改变 IPC 注册顺序；窗口创建仍只在 `status === 'ready'` 后执行。
4. 新增 `tests/main-startup.test.ts`，覆盖 5 条合同：空目录、open intent、损坏 journal、数据库失败、1001 open intent 截断。
5. 跑定向 + 全量 + 两套 typecheck + lint；检查 `git diff`、`git diff --check`、工作区快照。

---

### P0-2 工具取消与超时的 IPC 合同（已完成）

| 字段 | 内容 |
|---|---|
| 编号/优先级 | P0-2 / P0 |
| 规模 | M |
| 状态 | **DONE（代码/测试/证据完成；阶段未验收；未提交）** |
| 门禁 | C1；B3 Runtime Gate 解释未变 |
| 目标 | 定义并实现 `tool:cancel`、按 `requestId` 的 in-flight/pending 注册表，把 `AbortSignal`/`timeoutMs` 透传到执行器 |
| 修改范围 | `src/shared/ipc.ts`；preload；`src/electron/main/ipc/tool-ipc.ts`；`ToolRuntime` 与 `ToolInvocationRegistry`；`main.ts` 窗口销毁/退出接线；定向测试 |
| 前置条件 | 用户明确授权；P0-1 已完成；仍不注册任何生产工具 |
| 不包含 | 不强制停止不协作任务；不做 UI；不做重试；不注册工具 |
| 测试方式 | 注册表开始前取消；运行中取消；完成后取消；未知/重复取消；超时；owner 隔离与窗口销毁；late result；IPC schema/preload/handler 校验 |
| 验收标准 | 取消后不得返回 success；journal/audit 记录固定 reason；late result 不改写终态；现有测试全通过（实际 46 文件 / 943 项） |
| 风险 | 扩大生产 IPC 面；跨实例/竞态；门禁解释争议 |
| 证据字段 | IPC schema diff、测试名、审计/Journal 行、门禁说明 |
| 结果 | 新增 18 项测试；全量 **46 文件 / 943 项**通过；两套 typecheck、lint 退出 0；门禁未变 |

**关键约束**

- 取消只按 Main 侧的 `requestId` 定位，不接受 Renderer 提供任意上下文；
- 取消/超时是协作式的，不得声称已强制停止外部 effect；
- 取消路径必须写审计与 journal fail，不得只返回错误码；
- 若窗口销毁或进程退出，必须有明确的“未知/中断”语义，不能默认为成功。

**实际执行步骤（2026-11-14）**

1. `shared/ipc.ts` 增加 `tool:cancel`、`timeoutMs`、cancel 请求/结果 schema 与 `cancelTool` API。
2. preload 增加 `cancelTool`，严格校验请求与固定状态；Main 新增 `tool-ipc.ts`，执行/取消都绑定同一 `event.sender`。
3. `ToolRuntime` 增加按 `requestId` 的 `ToolInvocationRegistry`；同一 requestId 并发执行 fail-closed；取消/超时透传 `AbortSignal`/`timeoutMs`。
4. `main.ts` 在窗口 `webContents` 销毁时取消该 owner 的调用；`before-quit` 先协作取消再关闭数据库。
5. 新增 runtime/registry/IPC/preload/schema 测试；跑定向、全量、两套 typecheck、lint。

---

### P0-3 对账与补偿策略（设计 + Main-only 接口，已完成）

| 字段 | 内容 |
|---|---|
| 编号/优先级 | P0-3 / P0 |
| 规模 | M |
| 状态 | **DONE（代码/测试/证据完成；阶段未验收；未提交）** |
| 门禁 | C1；门禁未变 |
| 目标 | 明确 open intent 的人工对账流程、证据输入、幂等/冲突规则和审计记录；提供 Main-only `reconcileOpenIntent`，不做自动重放 |
| 修改范围 | 设计文档；`execution-journal`/service 层；audit reason；`ToolRuntime` Main-only 授权；定向测试；不改 IPC/UI |
| 前置条件 | P0-1/P0-2 已完成；证据来源与责任人已在设计文档定义；用户授权 |
| 不包含 | 不自动补偿、不自动重试、不扫描文件系统/外部系统、不做 UI |
| 测试方式 | 幂等、相反 outcome 冲突、损坏、未授权 renderer 调用、审计事件、unknown 保持、journal 事务回滚、同 requestId 拒绝重放 |
| 验收标准 | 只能由可信 Main 调用；重复调用不改变终态；不触发 effect；unknown 不被静默改为 success（实际 **48 文件 / 957 项**通过） |
| 风险 | 错误对账可能掩盖未知副作用；必须保留 unknown 语义并留痕 |
| 证据字段 | 状态机图、测试名、审计行、门禁说明 |
| 结果 | 新增 14 项测试；全量 **48 文件 / 957 项**通过；两套 typecheck、lint 退出 0；门禁未变 |

**设计文档：** [P0-3 对账与补偿策略](W2_P0-3_RECONCILIATION.md)。

**实际执行步骤（2026-11-14）**

1. 定义证据字段（`outcome/source/reference/observedAt/operator`）与责任人，明确不做自动扫描。
2. `ExecutionJournalRepository.reconcileOpenIntent` 只允许 `effect_present` / `effect_absent`；两者都关闭为 `failed` 并写固定 reason，禁止把未知改成可 replay 的成功。
3. 新增 Main-only `ReconciliationService`：校验 `tool:reconcile` 能力、状态机幂等/冲突、审计；journal 更新与审计插入在同一 SQLite 事务。
4. `ToolRuntime` 增加 Main-only `issueReconciliationContext()` / `reconcileOpenIntent()`，不新增 IPC/preload。
5. 新增 service/runtime 测试并跑定向、全量、两套 typecheck、lint。

---

### P1-1 非管理员与 ACL 证据（已完成探针）

| 字段 | 内容 |
|---|---|
| 编号/优先级 | P1-1 / P1 |
| 规模 | M |
| 状态 | **DONE（脚本/测试/证据完成；A3 未验收；未提交）** |
| 门禁 | A3；门禁未变 |
| 目标 | 在普通 Windows 用户上下文运行预构建应用，检查 userData/安装目录 ACL、日志/凭据权限 |
| 修改范围 | 隔离夹具脚本、辅助测试、证据文档；不改生产代码 |
| 前置条件 | 用户明确授权；独立输出根；不构建安装包 |
| 不包含 | 不修改系统 ACL；不安装/升级/卸载；不触碰用户真实数据 |
| 测试方式 | 临时标准用户启动；数据库可写/完整性；app/electron/userData/sessionData/DB ACL；页面/退出；凭据/日志存在性；失败注入未执行 |
| 验收标准 | 标准用户启动结果有明确证据（本次 **PASS**）；数据库/ACL 行为可解释；失败有明确证据（本次未注入失败） |
| 结果 | **PASS（探针级）**：非管理员 Medium/Users；app/electron RX；userData/sessionData M；DB 94,208 字节/integrity ok/可写；无 Everyone F/M；pageSeen/cleanExit；凭据与文件日志未创建。全量隔离 **194 项**、单元 **48 文件/957 项**；两套 typecheck、lint 退出 0 |
| 风险 | 主机账户/数据暴露；必须使用隔离根并可回滚 |
| 证据字段 | 账户上下文、ACL 输出、启动/失败日志、限制 |
| 证据 | [报告](P1-1_STANDARD_USER_ACL_REPORT.md) / [evidence.json](evidence/p1-1/p11-standard-user-20261115c/evidence.json) |

**实际执行步骤（2026-11-15）**

1. 以管理员运行一次性包装脚本，创建临时标准用户（Users、Medium），密码随机且不落盘。
2. 复制预构建应用与 Electron 到 `C:\Users\Public\aether-p11-<id>`；仅对隔离根设置 ACL：app/electron RX、userData/sessionData/evidence M。
3. 以标准用户启动 `electron.exe --no-sandbox`，通过 `AAS_ELECTRON_ISOLATION` 固定 profile；观察 file 页面目标并正常关闭。
4. 检查 DB 存在/大小/integrity/可写、目录与 DB ACL、无 Everyone F/M、凭据/日志缺失。
5. 清理临时用户、profile 与隔离根；保留 JSON/README/报告。
6. 顺带修复 `electron-main-paths.test.mjs` 对 P0-2 新增 `tool-ipc`/`startup`/`webContents.once` 的 mock 缺口；全量隔离 194 项通过。

---

### P1-2 Electron 内残留注入矩阵（已完成探针）

| 字段 | 内容 |
|---|---|
| 编号/优先级 | P1-2 / P1 |
| 规模 | M |
| 状态 | **DONE（脚本/测试/证据完成；A3 未验收；未提交）** |
| 门禁 | A3；门禁未变 |
| 目标 | 注入已知 timer/listener/promise/任务，验证 Main 的清理/隔离/退出行为 |
| 修改范围 | 隔离脚本、探针、辅助测试、证据文档；不改生产代码 |
| 前置条件 | 用户明确授权；独立输出根 |
| 不包含 | 不做生产清理改造；不做真实副作用工具 |
| 测试方式 | control + timer/listener/promise/task + blocker；观测 before-quit/will-quit/exit；正常路径对照；阻塞退出保留现场 |
| 验收标准 | 已知残留可被检测；正常路径无残留；失败保留现场 |
| 结果 | **PASS_WITH_OBSERVED_CLEANUP_GAP**：control 无残留/退出 0；四类残留均在 before-quit 被探针检测到，进程均退出 0 但 `cleanedByApp=false`；blocker 阻止 before-quit，超时强制终止并保留现场。隔离 **198/198**、单元 **48 文件/957 项**；两套 typecheck、lint 退出 0 |
| 风险 | 真实进程/桌面副作用；使用隔离根，失败现场保留 |
| 证据字段 | 注入类型、观测方法、退出码、限制 |
| 证据 | [报告](P1-2_ELECTRON_RESIDUE_REPORT.md) / [evidence.json](evidence/p1-2/p12-residue-20261115a/evidence.json) |

**实际执行步骤（2026-11-15）**

1. 复制编译后的 Main/Preload/Renderer/`zod` 到 `%TEMP%\aas-p1-2-*`，在复制的 Main 末尾动态 import 测试探针；生产源码不变。
2. 探针在 `app.whenReady()` 后注入单一变体；在 before-quit/will-quit/exit 写快照；control 不注入。
3. 每个变体以 `--no-sandbox --remote-debugging-port=0` 启动，等待 file 页面与 armed 快照，DevTools 关闭；15 秒未退出则 taskkill。
4. 记录 timer/listener/promise/task 的活跃状态、退出码、`cleanedByApp`；blocker 记录 `blockerPrevented` 并保留隔离根。
5. 运行辅助测试、全量隔离、单元、两套 typecheck、lint；证据写入 `docs/evidence/p1-2/`。

---

### P2-1 首个零副作用工具准入（已完成首个工具）

| 字段 | 内容 |
|---|---|
| 编号/优先级 | P2-1 / P2 |
| 规模 | M |
| 状态 | **DONE（首个 `text.normalize` 已注册；B3 单工具例外；未验收、未提交）** |
| 门禁 | B3 Runtime Gate 单工具例外 / B4 |
| 目标 | 设计并注册一个零权限、零副作用纯函数工具，打通真实 IPC→Policy→Audit→Journal |
| 修改范围 | `builtin/text-normalize.ts`、`startup.ts` 注册点、`ToolRuntimeOptions.builtins`、Tools 页只读目录、P2-1 测试、文档 |
| 前置条件 | P0-2/P0-3 已完成；B3 Runtime Gate 单工具例外已由用户“推进P2-1”授权；`projectOutput` 有界投影；稳定 requestId |
| 不包含 | 文件/网络/模型/Shell/凭据/数据库写入/剪贴板/子进程；不提供执行 UI；不注册第二个工具 |
| 测试方式 | 真实 IPC handler + 真实 runtime；成功、未知工具、缺权限、重复 requestId/冲突/重放、审计、journal、输入/输出边界、取消/超时 |
| 验收标准 | 工具可调用但权限不扩大；审计/Journal 完整；门禁记录明确；人工验收 |
| 结果 | **代码/测试/证据完成**：catalog 仅 `text.normalize`；零权限/零审批/low；真实 IPC handler 成功；audit `ALLOWED`→`EXECUTED`；journal `committed`；重复 requestId 冲突/重放；未知/缺权限/非法输入 fail-closed；Tools 页只读展示。单元 **49 文件/964 项**；两套 typecheck、lint 退出 0 |
| 风险 | 首次开放生产工具面；仅一个同步纯函数，不接执行 UI |
| 证据字段 | 工具定义、注册 diff、IPC 测试、审计/Journal 证据、人工验收记录 |
| 证据 | [P2-1 报告](P2-1_FIRST_TOOL.md) / [tool-text-normalize.test.ts](../tests/tool-text-normalize.test.ts) |

**首工具最低风险画像（已采用）**

- `kind: 'sync'`，确定性纯函数 `text.normalize`；
- `requiredPermissions: []`；
- `riskLevel: 'low'`；
- `requiresApproval: false`；
- 无 I/O、无网络、无模型、无文件、无进程、无凭据；
- `projectOutput` 只返回 `{ text }`；输入 ≤4 KiB、输出 ≤8 KiB；拒绝 C0 控制字符；
- 同步工具不可抢占；取消/超时合同由 P0-2 的异步夹具覆盖，本工具只接受 `timeoutMs` 选项。

**实际执行步骤（2026-11-15）**

1. 用户选择 A（`text.normalize`）；仅将 P2-1 视为 B3 Runtime Gate 的单工具例外，不解除门禁、不注册其他工具。
2. 新增 `src/electron/main/tools/builtin/text-normalize.ts`：strict 输入/输出 Schema、控制字符拒绝、确定性规范化、`projectOutput`、lifecycle review。
3. 在 `startup.ts` 以 `createToolRuntime(manager, { builtins: true })` 注册；默认 `createToolRuntime` 仍为空，避免测试/其他装配意外获得工具。
4. Tools 页只读展示 catalog（`listTools`），不提供执行按钮；执行仍只能由 Main 的 tool IPC 路径发起。
5. 新增 6 项 P2-1 测试，并更新 startup/renderer 测试；跑定向、全量单元、typecheck、lint。

---

### P2-2 Phase 7 安装包/asar（便携 ASAR）

| 字段 | 内容 |
|---|---|
| 编号/优先级 | P2-2 / P2 |
| 规模 | L |
| 状态 | **DONE（便携 ASAR/数据行为完成；系统安装器/签名未执行；Phase 7 未验收）** |
| 门禁 | Phase 7；**未通过** |
| 目标 | installer/asar/签名（如需）/升级/卸载数据行为 |
| 修改范围 | `@electron/asar` dev dependency、打包/验证脚本、package script、证据文档；未改生产运行逻辑 |
| 前置条件 | C1/A3 结论（未通过）；用户明确授权 P2-2；发布/签名未授权 |
| 不包含 | 不发布、不上传、不修改仓库设置；不写 Program Files/注册表/开始菜单；不签名 |
| 测试方式 | 独立临时根：干净 profile 启动、ASAR 内容检查、同 profile 升级、删除应用根、重装、全新 profile；无系统安装 |
| 验收标准 | 干净环境可复现；无密钥泄漏；数据行为符合契约 |
| 结果 | **PASS_PORTABLE_ASAR_DATA_BEHAVIOUR**：v1/v2 ASAR hash；干净启动版本 0.1.0；升级 0.1.0-upgrade 使用同 profile；DB 标记保留；删除应用根后 profile/DB 保留；重装恢复；全新 profile 重新初始化。**不是系统安装器/签名/Phase 7 验收** |
| 风险 | 高；涉及系统与用户数据。本次限定在临时便携根/临时 profile，不触碰系统安装 |
| 证据字段 | ASAR 哈希、环境、步骤、结果、限制 |
| 证据 | [P2-2 报告](P2-2_PHASE7_PACKAGING_REPORT.md) / [evidence.json](evidence/p2-2/p22-asar-20261115a/evidence.json) |

**实际执行步骤（2026-11-15）**

1. 用户授权 P2-2；明确只做便携 ASAR 与数据行为，不构建/运行系统安装器，不签名、不发布。
2. 新增 `@electron/asar@4.3.2` 与 `scripts/electron-p2-2-packaging.mjs`；`package.json` 增加 `test:electron-p2-2`。
3. 构建最小 app 目录（`dist`、`dist-electron`、`zod` 运行时、最小 `package.json`），生成 v1/v2 ASAR；扫描禁止路径。
4. 复制 Electron 发行目录、重命名可执行文件、放入 `resources/app.asar`；删除 `default_app.asar`。
5. 用独立 profile 执行干净启动、同 profile 升级、删除应用根、重装、全新 profile；用 `app:get-info` 验证版本，用 SQLite 标记验证数据保留。
6. 记录 ASAR/环境/步骤/限制；未执行系统安装、签名、发布。

---

## 5. 验收与证据登记规范

### 5.1 四种状态必须分开记录

| 状态 | 记录方式 | 不得混淆 |
|---|---|---|
| 代码已实现 | 文件 + 行号/diff | ≠ 测试通过 |
| 测试已通过 | 命令 + 日期 + 统计 | ≠ 真实运行证据 |
| 证据已形成 | 证据路径 + 哈希 + 限制 | ≠ 阶段验收 |
| 阶段已验收 | 确认人 + 日期 + 范围 | 只有这一项能改门禁 |

### 5.2 门禁变更规则

- 任何任务完成，默认写 **“门禁未变”**；
- 只有用户明确说“验收通过/解除 C1/开放 B3”，才能更新 `PROJECT_STATUS.json`、[任务推进书](任务推进书.md) 与台账中的门禁结论；
- 不得用“测试 920/920”“证据 10/10”自动推导门禁通过；
- 不得删除历史 FAIL 记录。

### 5.3 每个任务的必填证据

1. 分支、HEAD、开始/结束 `git status`；
2. 修改文件清单与 diff 摘要；
3. 验证命令、环境、退出码、测试统计；
4. 证据路径与 SHA-256（如产生运行证据）；
5. 未执行项及原因；
6. 风险、权限与副作用边界；
7. 四状态结论；
8. 门禁影响（默认“未变”）；
9. 保护文件哈希；
10. 下一步与所需授权。

---

## 6. 每次推进后的更新流程

> 本节是“后续每次推进新任务后进行更新”的执行约定。每完成一个任务，必须按顺序更新，不得只改代码不改本文件。

### 6.1 任务开始时

1. `git status`、`git rev-parse HEAD`、`git rev-list --count origin/main..HEAD`；
2. 核对 `PAGE_SECURITY.diff` 哈希与 `tools/` 状态；
3. 在本文件状态板把对应任务改为 `IN PROGRESS`；
4. 在变更日志追加一条 `TB-xxx`，写入开始日期、基线、目标、授权依据。

### 6.2 任务结束时

1. 跑该任务要求的定向 + 全量验证；
2. 审查 `git diff`、`git diff --check`、意外文件、敏感信息；
3. 更新状态板：`DONE` 或 `BLOCKED`（附原因）；
4. 在变更日志追加完成记录，必须包含第 5.3 节十项；
5. 如产生证据，写入证据目录并在本文件登记路径；
6. 如门禁未变，明确写“门禁未变”；如用户验收，才更新门禁文档；
7. 更新[实时任务开发记录.md](实时任务开发记录.md) 的 TRACK 条目；
8. 如涉及阶段/下一步变化，同步 `PROJECT_STATUS.json` 与[任务推进书](任务推进书.md)；
9. 文档改动跑本地链接检查与 `git diff --check`。

### 6.3 变更日志模板

```markdown
### 2026-MM-DD / TB-00N：<任务名>

- 任务：P0-x
- 授权：<用户原话/范围>
- 分支/HEAD：<branch> / <sha>
- 修改：<文件清单>
- 验证：<命令 + 统计 + 退出码>
- 证据：<路径 + 哈希>
- 未执行：<项 + 原因>
- 四状态：代码<是/否>；测试<是/否>；证据<是/否>；验收<是/否>
- 门禁：未变 / <变更依据>
- 工作区：<前后快照>
- 下一步：<任务 + 所需授权>
```

### 6.4 状态板更新规则

- 同一时间只允许一个 `IN PROGRESS`（除明确并行且互不改同一文件的 P1 任务）；
- `DONE` 必须附证据链接；
- `BLOCKED` 必须写阻塞条件与解除条件；
- 不允许把 `DONE` 直接写成“阶段通过”。

---

## 7. 变更日志

### 2026-11-14 / TB-001：建立 W2 执行版任务推进书

- 任务：文档建立（非代码任务）
- 授权：用户要求“按照上述优先级以及建议任务更新或开设一个新的任务推进书，并再后续每次推进新任务后进行更新”
- 分支/HEAD：`codex/w2-0-c1-a3` / `df3bce5`
- 修改：新增本文件；在[任务推进书](任务推进书.md)与 README 增加入口；同步 `PROJECT_STATUS.json` 的 `next`；更新 `CHANGELOG.md`；修正一处 Job Object 证据链接；追加台账 TRACK-039
- 依据：2026-11-14 只读审查（C1 FAIL、A3 未通过、B3 Runtime Gate 关闭）
- 验证：Vitest 43/43、920/920；两套 typecheck、lint 退出 0；`git diff --check` 退出 0；本地 Markdown 链接检查通过
- 证据：审查报告为本轮会话输出；本轮未产生新的运行证据
- 未执行：真实 Electron、隔离矩阵、数据库 Smoke、进程终止/清理、构建、安装包
- 四状态：代码**未改**；测试**已复跑通过**（920/920）；证据**未新增**；验收**未进行**
- 门禁：**未变**（C1 FAIL、A3 NOT PASSED、B3 Runtime Gate CLOSED）
- 工作区：仅文档改动；保护文件哈希不变
- 下一步：等待用户明确授权“开始 P0-1”；未授权前不启动任何任务

### 2026-11-14 / TB-002：P0-1 Main 启动恢复装配合同

- 任务：P0-1
- 授权：用户“开始P0-1”
- 分支/HEAD：`codex/w2-0-c1-a3` / `df3bce5`（工作树）
- 修改：新增 `src/electron/main/startup.ts`、`tests/main-startup.test.ts`；`main.ts` 提取启动块并删除未使用的 `DatabaseError` 导入；`任务推进书` V1.7→V1.8（Wave 2 标注 P0-1 完成）
- 验证：定向 `tests/main-startup.test.ts` **8/8**；全量 **44 文件 / 925 项**；两套 typecheck、lint 退出 0；`git diff --check` 退出 0
- 证据：`tests/main-startup.test.ts`（5 项）；`src/electron/main/startup.ts`；本条目
- 未执行：真实 Electron、隔离矩阵、构建、安装包、非管理员/ACL
- 四状态：代码**是**；测试**是**；证据**是**（单元/装配级）；验收**否**
- 门禁：**未变**（C1 FAIL、A3 NOT PASSED、B3 Runtime Gate CLOSED）
- 工作区：新增 2 文件 + 修改 `main.ts` 与相关文档；保护文件哈希不变；未提交/推送
- 下一步：等待用户选择 P0-2 / P0-3 / P1-1 / P1-2 并授权

### 2026-11-14 / TB-003：P0-2 工具取消与超时 IPC 合同

- 任务：P0-2
- 授权：用户“可以，进入P0-2”
- 分支/HEAD：`codex/w2-0-c1-a3` / `df3bce5`（工作树）
- 修改：`shared/ipc.ts`（`TOOL_CANCEL`、`timeoutMs`、cancel schema、`AetherAPI.cancelTool`）；preload；`ipc/tool-ipc.ts`；`tools/tool-invocations.ts`；`tools/runtime.ts`；`main.ts`（窗口销毁/退出取消）；`ipc/handle-request.ts`（向 execute 透传 event）；更新 `ipc-main.test.ts` 断言；新增 `tool-cancellation.test.ts`、`tool-ipc.test.ts`；补充 schema/preload 测试
- 验证：定向 **157/157**（5 文件）；全量 **46 文件 / 943 项**；两套 typecheck、lint 退出 0；`git diff --check` 退出 0
- 证据：8 项 registry/runtime 取消测试、6 项 handler 测试；取消 journal 为 `failed/EXECUTION_CANCELLED`，超时为 `failed/EXECUTION_TIMED_OUT`；审计含 `ALLOWED` → `EXECUTION_CANCELLED`；late result 不改写 failed
- 未执行：真实 Electron 窗口销毁/进程退出、真实外部 effect、构建、安装包、非管理员/ACL
- 四状态：代码**是**；测试**是**；证据**是**（单元/装配级）；验收**否**
- 门禁：**C1 仍 FAIL**、A3/B3 Runtime Gate 不变；取消为协作式，不声称强制停止 effect；未注册任何工具
- 工作区：新增 3 文件 + 修改代码/测试 8 文件及文档；保护文件哈希不变；未提交/推送
- 下一步：等待用户选择 P0-3 / P1-1 / P1-2 并授权

### 2026-11-14 / TB-004：P0-3 对账与补偿策略

- 任务：P0-3
- 授权：用户“推进P0-3”
- 分支/HEAD：`codex/w2-0-c1-a3` / `df3bce5`（工作树）
- 新增：`docs/W2_P0-3_RECONCILIATION.md`（证据契约、状态机、责任人、限制）；`src/electron/main/tools/reconciliation-service.ts`；`tests/reconciliation-service.test.ts` 11 项；`tests/tool-runtime-reconciliation.test.ts` 2 项
- 修改：`execution-journal.ts`（`reconcileOpenIntent`、固定 reason、禁止 committed 对账）；`audit.ts`（对账 reason）；`runtime.ts`（Main-only 对账授权与入口）；`execution-journal`/`tool-executor-durable` 测试适配；任务书/台账/状态/CHANGELOG/C1 文档
- 验证：定向 **37/37**（5 文件）；全量 **48 文件 / 957 项**；两套 typecheck、lint 退出 0；`git diff --check` 退出 0
- 证据：`effect_present`/`effect_absent` 均关闭为 `failed` 且固定 reason；`unknown` 保持 `intent`；同 outcome 重复为 `already_reconciled`，相反 outcome 为 `conflict`；renderer 上下文为 `unauthorized`；损坏行不改变；审计失败回滚 journal；同 requestId 重试不触发工具且返回 failed
- 未执行：真实 OS/文件系统对账、崩溃注入、生产工具、IPC/UI、构建、安装包、非管理员/ACL
- 四状态：代码**是**；测试**是**；证据**是**（单元/装配级）；验收**否**
- 门禁：**C1 仍 FAIL**、A3/B3 Runtime Gate 不变；对账证据真实性由人工负责；未注册任何工具；未改 IPC/preload
- 工作区：新增 4 文件（设计文档 + 实现 + 2 测试）；另有 P0-1/P0-2 既有未提交文件；保护文件哈希不变；未提交/推送
- 下一步：等待用户选择 P1-1 / P1-2 并授权

### 2026-11-15 / TB-005：P1-1 非管理员与 ACL 证据

- 任务：P1-1
- 授权：用户“开始P1-1”
- 分支/HEAD：`codex/w2-0-c1-a3` / `df3bce5`（工作树）
- 新增：`scripts/isolation/standard-user-acl.ps1`（临时标准用户/隔离根/ACL/清理）；`scripts/isolation/electron-standard-user-acl.mjs`（标准用户内启动与观测）；`scripts/isolation/electron-standard-user-acl.test.mjs` 4 项；`docs/P1-1_STANDARD_USER_ACL_REPORT.md`；`docs/evidence/p1-1/p11-standard-user-20261115c/{README.md,evidence.json}`
- 修改：`scripts/isolation/electron-main-paths.test.mjs`（补齐 P0-2 的 `tool-ipc`/`startup` mock 与 `webContents.once`）；任务书/台账/状态/CHANGELOG/C1/任务推进书/README
- 验证：隔离 **194/194**；单元 **48 文件 / 957 项**；两套 typecheck、lint 退出 0；`git diff --check` 退出 0
- 证据：**PASS（探针级）**；临时标准用户 Medium/Users、非管理员；app/electron RX；userData/sessionData M；DB 94,208 字节、`integrity_check=ok`、标准用户可写；无 Everyone F/M；DevTools file 页面出现、`DEVTOOLS_CLOSE_200`、退出码 0；credentials/log 目录未创建
- 未执行：ACL/DB 失败注入、安装包/asar/Program Files、真实用户 profile、凭据保存/登录、崩溃/重启/多账户矩阵、人工验收
- 四状态：代码/脚本**是**；测试**是**；证据**是**（单次标准用户启动 + ACL/DB）；验收**否**
- 门禁：**A3 仍 NOT PASSED、C1 仍 FAIL、B3 Runtime Gate 不变**；单次临时用户成功不能替代 A3；未改生产代码/IPC/preload/工具
- 工作区：新增 6 文件（2 脚本 + 1 测试 + 报告 + 2 证据）；`electron-main-paths.test.mjs` 为隔离测试适配；另有 P0-1/P0-2/P0-3 未提交文件；保护文件哈希不变；未提交/推送
- 清理：临时用户、profile、隔离根已删除；未修改系统 ACL；下一步需用户明确授权 P1-2

### 2026-11-15 / TB-006：P1-2 Electron 内残留注入矩阵

- 任务：P1-2
- 授权：用户“P1-2授权”
- 分支/HEAD：`codex/w2-0-c1-a3` / `df3bce5`（工作树）
- 新增：`scripts/isolation/electron-residue-probe.mjs`（测试探针）；`scripts/isolation/electron-residue-matrix.mjs`（6 变体矩阵）；`scripts/isolation/electron-residue-matrix.test.mjs` 4 项；`docs/P1-2_ELECTRON_RESIDUE_REPORT.md`；`docs/evidence/p1-2/p12-residue-20261115a/{README.md,evidence.json}`
- 修改：任务书/台账/状态/CHANGELOG/C1/任务推进书/README/W2-0 报告
- 验证：隔离 **198/198**；单元 **48 文件 / 957 项**；两套 typecheck、lint 退出 0；`git diff --check` 退出 0
- 证据：**PASS_WITH_OBSERVED_CLEANUP_GAP**；control 无残留/退出 0；timer/listener/promise/task 均在 before-quit 被探针检测到，进程退出 0 但 `cleanedByApp=false`；blocker 阻止 before-quit，超时 taskkill，现场保留
- 未执行：生产显式清理改造、崩溃/重启/长时间矩阵、真实副作用工具、非管理员/安装包、人工验收
- 四状态：代码/脚本**是**；测试**是**；证据**是**（单次/变体矩阵）；验收**否**
- 门禁：**A3 仍 NOT PASSED、C1 仍 FAIL、B3 Runtime Gate 不变**；探针检测≠生产清理；未改生产代码/IPC/preload/工具
- 工作区：新增 6 文件（2 脚本 + 1 测试 + 报告 + 2 证据）；失败现场 `C:\Users\Administrator\AppData\Local\Temp\aas-p1-2-ruUKFs` 保留；保护文件哈希不变；未提交/推送
- 下一步：P1 无未执行项；需显式授权 P2-1（B3 Runtime Gate 例外）或 P2-2

### 2026-11-15 / TB-007：P2-1 首个零副作用工具

- 任务：P2-1
- 授权：用户“推进P2-1”并选择 A（`text.normalize`）；仅作为 B3 Runtime Gate 单工具例外
- 分支/HEAD：`codex/w2-0-c1-a3` / `df3bce5`（工作树）
- 新增：`src/electron/main/tools/builtin/text-normalize.ts`；`tests/tool-text-normalize.test.ts` 6 项；`docs/P2-1_FIRST_TOOL.md`
- 修改：`runtime.ts`（`builtins` 选项）；`startup.ts`（生产注册）；`main-startup`/`renderer` 测试；Tools 页只读 catalog 与 CSS；任务书/台账/状态/CHANGELOG/C1/任务推进书/README/W2-0 报告
- 验证：单元 **49 文件 / 964 项**；两套 typecheck、lint 退出 0；隔离套件保持 **198/198**（回归）
- 证据：catalog 仅 `text.normalize`；零权限/零审批/low；真实 IPC handler 成功；audit `ALLOWED`→`EXECUTED`；journal `committed`；不同输入同 requestId `REQUEST_CONFLICT`、相同输入重放；未知工具/缺权限/非法输入 fail-closed；Tools 页只读、无执行按钮
- 未执行：真实 Electron renderer→preload→IPC 传输、该同步工具的取消/超时抢占、人工验收、第二个工具
- 四状态：代码**是**；测试**是**；证据**是**（单元/装配级）；验收**否**
- 门禁：**B3 Runtime Gate 仍 CLOSED，仅此单工具例外**；C1 仍 FAIL、A3 未通过；未改 preload/IPC 权限模型；未注册第二个工具
- 工作区：新增 3 文件（工具、测试、报告），修改运行时/启动/UI/测试/文档；保护文件哈希不变；未提交/推送
- 下一步：P2-2 需用户显式授权；不得注册/放行其他工具

### 2026-11-15 / TB-008：P2-2 便携 ASAR 与数据行为

- 任务：P2-2
- 授权：用户“授权进行P2-2”；明确只做便携 ASAR/数据行为，不构建/运行系统安装器、不签名、不发布
- 分支/HEAD：`codex/w2-0-c1-a3` / `df3bce5`（工作树）
- 新增：`scripts/electron-p2-2-packaging.mjs`；`scripts/electron-p2-2-packaging.test.mjs` 3 项；`docs/P2-2_PHASE7_PACKAGING_REPORT.md`；`docs/evidence/p2-2/p22-asar-20261115a/{README.md,evidence.json}`；dev dependency `@electron/asar@4.3.2`；package script `test:electron-p2-2`
- 修改：`package.json`/`package-lock.json`；任务书/台账/状态/CHANGELOG/C1/任务推进书/README/W2-0 报告
- 验证：`npm run test:electron-p2-2` → `PASS_PORTABLE_ASAR_DATA_BEHAVIOUR`；v1/v2 ASAR 哈希；P2-2 helper **3/3**；隔离 **198/198**；单元 **49 文件/964 项**；两套 typecheck、lint 退出 0
- 证据：干净 profile 启动 `0.1.0`；升级 `0.1.0-upgrade` 同 profile、DB marker 保留；删除应用根后 profile/DB 保留；重装恢复；全新 profile 重新初始化；ASAR 禁止路径 0（不含 tests/docs/scripts/PAGE_SECURITY/.env/凭据/非 zod 依赖）
- 未执行：NSIS/MSI 系统安装器、Program Files/注册表/开始菜单/服务、签名、发布/上传、真实用户 profile、schema migration 升级、多用户/异常/回滚矩阵
- 四状态：代码/脚本**是**；测试**是**；证据**是**（便携 ASAR/单次数据行为）；验收**否**
- 门禁：**Phase 7 未通过**；C1 仍 FAIL、A3 未通过、B3 Runtime Gate 仍 CLOSED（仅 `text.normalize` 例外）；未改生产运行逻辑
- 工作区：新增 5 文件 + 依赖/脚本/文档；ASAR 临时根成功验证后删除；保护文件哈希不变；未提交/推送
- 下一步：完整系统安装器/签名/发布需另行授权；当前无已授权任务

### 2026-11-15 / TB-009：冻结决定、中文显示与 A3/Phase 7 尝试

- 用户决定：**接受当前 C1/A3 失败并冻结**；在明确解冻前不再推进 C1/A3 功能、不注册第二工具、不进入 B4。
- 中文显示：新增 [中文显示说明](I18N_ZH.md) 与 `src/renderer/i18n-zh.ts`（生产默认 zh-CN 显示适配；测试环境英文）及 `index.html lang="zh-CN"`；新增 5 项适配测试 + 1 项渲染测试（导航/概览/工具中文）；单元 **51 文件/970 项**；`npm run build` 退出 0。
- A3/Phase 7 尝试：新增 `electron-builder` 配置与 `build:installer`（NSIS、x64、不签名、非 per-machine）；通过 npmmirror 的 NSIS 工具缓存完成本地编译，生成未签名 NSIS：
  - `0.1.0`：123,735,648 B，SHA-256 `1E0FE3873729D1DD3DD49082D0E552B491F5FADF4E72BE5149298810851666DE`；
  - `0.1.1`：123,735,543 B，SHA-256 `7B9058744EAD4F6BA8F1A8967193FF1FD6303E85A5B5A7D4D25BAE8C938E2744`。
  VM 为 VirtualBox 7.2.22 / Win11 `AAS` / 标准用户 `aas\fligymm`；以自定每用户目录完成全新安装（74 文件）、中文 UI、`0.1.0→0.1.1` 升级、卸载、重装与数据保留验证。见 [A3/Phase 7 记录](A3_PHASE7_INSTALLER_PLAN.md) 与 [VM 证据](evidence/a3-phase7/README.md)。
- 未执行：Program Files/per-machine、桌面/开始菜单快捷方式、注册表卸载项、安装目录 ACL、真实多用户、签名/发布、失败注入。
- 四状态：中文显示代码/测试**是**；NSIS 安装/升级/卸载/重装/中文 UI 证据**是**；人工验收**是**（2026-11-15，per-user NSIS）；签名/发布**否**。
- 门禁：**C1 = FAIL（冻结）**、**A3 = ACCEPTED（用户人工验收；per-user NSIS）**、B3 Runtime Gate CLOSED（仅 `text.normalize`）、Phase 7 签名/发布待执行。
- 工作区：新增 i18n/测试/安装器记录；`electron-builder` dev dependency；保护文件哈希不变；未提交/推送。
- 下一步：签名/发布准备（见 TB-010）；C1 仍冻结。

### 2026-11-15 / TB-010：A3 验收、签名/发布批准与下一任务

> **后续：** 用户因正式证书成本决定暂不签名；本卡的签名路线由 **TB-011** 取代，A3 验收结论不变。

- 用户：**人工验收通过**，接受 **per-user NSIS** 安装形态；**签名/发布批准**。
- A3：**ACCEPTED**（安装形态范围）；C1 仍 **FAIL（冻结）**。
- 当前签名阻断：Azure Artifact Signing Public Trust 不覆盖中国大陆，用户主体不符合；改为国内代码签名方案。优先询问 **TrustAsia DigiCert 代码签名/VSign 远程签名**；备选 WoSign（须先验证 Windows 信任）或其他 CA。尚无可用签名身份。
- 发布就绪：remote `Fligymm/AetherAgentStudio` 存在，`gh` 已登录（repo scope）。
- 下一任务（推荐）：**国内代码签名方案选型 → 签名/发布 RC**（见 [签名/发布计划](RELEASE_SIGNING_PUBLISH_PLAN.md)）：
  1. 确定发布版本/标签（建议 `v0.1.0`，以当前源码版本为准）；
  2. 向 TrustAsia/WoSign 确认价格、身份材料、硬件令牌/远程签名、`signtool`/Authenticode 与时间戳支持；
  3. 完成证书/远程签名接入并签安装器，验证签名/时间戳；
  4. 生成 SHA-256、release notes、checksums；
  5. 在 GitHub Releases 发布（或用户指定目标）；
  6. 发布后在 VM 重新验证已签名安装器。
- 不允许：未签名包直接冒充已签名；C1 未解冻前进入 B4/第二工具。

### 2026-11-15 / TB-011：Windows 构建签名策略调整为默认未签名

- 用户决定：正式代码签名证书成本过高，**暂不购买/不签名**；默认未签名发布，SHA-256 校验完整性。
- 代码：`scripts/electron-build-installer.mjs` 默认 unsigned，`AAS_CODE_SIGNING=1` + `CSC_LINK`/`WIN_CSC_LINK`/`CSC_NAME` 才启用 `signAndEditExecutable=true`；请求签名但无身份时 fail-closed。
- 清单：新增 `scripts/generate-sha256.mjs`、`scripts/verify-sha256.mjs`；`build:installer` 自动生成并校验 `release/SHA256SUMS.txt`。
- CI：`.github/workflows/ci.yml` 显式 `AAS_CODE_SIGNING=0`、`CSC_IDENTITY_AUTO_DISCOVERY=false`；CI 不构建安装器。
- 未签名构建：`0.1.0`，123,735,648 B，SHA-256 `a887f4a66082189f7dffd1268be1ce8255782d4e66d861ffee3e3c693ab76565`。
- 签名状态：安装器/应用均 `NotSigned`；未使用自签名。
- 清单验证：`SHA256SUMS OK (4 files)`；独立哈希一致；篡改检测 true。
- VM：Win11 标准用户安装 74 文件，启动成功（截图 `docs/evidence/signing-policy/vm-unsigned-app.png`）。
- 可选正式签名：保留环境变量路径；未实际签名。
- 人工验收：**2026-11-15 通过**（默认未签名 + SHA-256 策略）。
- 未提交/推送/发布；未改变 C1/B3/B4 或 Runtime/IPC。
- 证据：[签名策略证据](evidence/signing-policy/README.md) 与 [Windows 签名策略](WINDOWS_SIGNING_POLICY.md)。

### 2026-11-15 / TB-012：v0.1.0 未签名发布准备

- 建立 `release/v0.1.0/` 暂存目录，只包含 0.1.0：
  - `AetherAgentStudio-Setup-0.1.0.exe`（123,735,648 B，SHA-256 `a887f4a66082189f7dffd1268be1ce8255782d4e66d861ffee3e3c693ab76565`）；
  - `.exe.blockmap`；
  - `SHA256SUMS.txt`（2 项，验证 OK）；
  - `RELEASE_NOTES.md`；
  - `release.json`。
- 发布说明：[v0.1.0 release notes](releases/v0.1.0.md)。
- 签名：安装器 `NotSigned`；未使用自签名。
- 已执行：PR #15 合并（`cbda4d8`）、tag `v0.1.0`、GitHub Release 创建与 5 个资产上传。
- 发布地址：https://github.com/Fligymm/AetherAgentStudio/releases/tag/v0.1.0
- 门禁：C1 IN PROGRESS（已解冻），A3 ACCEPTED，B4 未开放。

### 2026-11-16 / TB-013：C1 解冻与首轮原子/真实 effect 补齐

- 用户授权 **C1 解冻并补齐**；C1 改为 **IN PROGRESS**，仍未通过。
- 代码：
  - `ExecutionJournalRepository` 新增 `commitWithAudit` / `failWithAudit`，完成/失败审计与 journal 同事务；
  - `ToolExecutor` 新增 `atomicAudit` 模式，完成审计失败时回滚 journal；`ToolRuntime` 启用；
  - 新增 `tests/c1-effect-closure.test.ts`：真实文件 effect 的成功、取消、超时、崩溃恢复/文件证据对账、审计失败回滚。
- 验证：C1 生产 effect **6/6**、夹具 **8/8**；真实并发 2 矩阵 `w20m-mwitnw76-2ksq` **2/2 PASS**（共享快照双根）；全量单元 **53 文件 / 985 项**；typecheck/Lint 通过。
- 仍未完成：生产显式清理、独立复核与人工验收。
- 门禁：C1 IN PROGRESS；B3 Runtime Gate 仍 CLOSED（仅 `text.normalize`）；B4 未开放。
- 证据：[C1 补齐进展](C1_CLOSURE_REPORT.md)。

---

## 8. 禁止事项（在门禁解除前始终有效）

- 除已授权的 `text.normalize` 外，不注册/放行其他生产工具（含零副作用 echo）；
- 不开放 Tools 页调用/审批 UI；
- 不实现 W2-1 Run 状态机、W2-2 工具链；
- 不接文件/网络/模型/Shell/凭据/剪贴板/子进程工具；
- 不做生产 Job Object 集成/启动参数变更；
- 不在未授权时运行非管理员/ACL/安装包/进程终止实验；
- 不自动重放/自动对账 open intent；
- 不用测试通过替代阶段验收；
- 不修改 `PAGE_SECURITY.diff`、`tools/`、`dist/`、`dist-electron/`；
- 不 commit/push/PR/merge，除非用户明确批准。

---

## 9. 参考文档

- [任务推进书（总览）](任务推进书.md)
- [C1 控制面](C1_CONTROL_PLANE.md)
- [C1 人工验收记录](C1_ACCEPTANCE.md)
- [C1 人工复核清单](C1_ACCEPTANCE_CHECKLIST.md)
- [W2-0 C1/A3 专项报告](W2-0_C1_A3_REPORT.md)
- [W2-0 C1/A3 计划](W2-0_C1_A3_PLAN.md)
- [PROJECT_STATUS.json](PROJECT_STATUS.json)
- [实时任务开发记录](实时任务开发记录.md)
- [后续开发规划](DEVELOPMENT_PLAN.md)
- [测试计划](TEST_PLAN.md)
- [测试入口说明](TEST_RUNNERS.md)
- [W2-0 证据目录](evidence/w2-0/)

---

**P0-1、P0-2、P0-3、P1-1、P1-2、P2-1、P2-2 已完成（代码/测试/证据）。A3 已由用户人工验收通过（per-user NSIS）；界面默认中文；B3 Runtime Gate 仍关闭（仅 `text.normalize` 例外）；C1 仍 FAIL（冻结）。默认未签名构建 + SHA-256 清单；正式签名暂缓，保留 `AAS_CODE_SIGNING` 可选路径。**