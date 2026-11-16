# C1 控制面补齐记录

**日期：** 2026-11-14（Asia/Shanghai；16:00 后补充）
**范围：** 隔离实验控制面、`ToolExecutor` 类级 durable 路径，以及刚接入的 Main/IPC 默认拒绝 composition root；不是生产 Runtime、不是生产工具目录、不是 C1 验收、不是 A3 通过。
**结论：** C1 六项仍为 **部分实现**，`C1 = FAIL` 不变。后续把 `ExecutionJournalRepository` 可选注入 `ToolExecutor`，加入 requestId+身份上下文（subject/actor/permissions/policyVersion，不含临时 context id/expiresAt）幂等、intent/commit/fail、open-intent 启动检查、协作 signal/deadline 与调用者取消；新增数据库损坏 fail-closed 测试与 10 次数据库层矩阵；矩阵上限扩到 10 次、并发 2。修复 helper 启动超时后，10 次/并发 2 矩阵取得 **10/10 PASS**（8 正常 + 2 强制），Job Object 子进程残留注入矩阵取得 **10/10 PASS**，数据库损坏矩阵取得 **10/10 PASS**；另以预构建产物副本完成 10 对双实例重叠探针 **10/10 PASS**，两个 Electron 根在同一进程快照中同时存活。Main 现已实例化 `ToolRuntime`（默认空注册表、零权限 renderer 身份、`tool:list`/`tool:execute` 默认拒绝、启动 open-intent 只报告不重放），生产 Startup 仅在 P2-1 单工具例外下注册 `text.normalize`（零权限/零副作用纯函数）；并新增 1 对完整隔离生命周期双实例重叠（`w20m-overlap-lifecycle-mwghfijt`，构建串行、无 Job Object，同一快照双 PID、两端 `STOPPED`/`MATCHED`/journal `COMPLETE`）；但生产工具面仍只有一个同步纯函数，审计/effect 仍非原子，故仍不构成 C1 关闭。

> **解冻（2026-11-16）：** 用户授权 **C1 解冻并补齐**，并授权默认关闭的 C1-only `c1.effect` 生产工具。当前为 **IN PROGRESS**，不是 PASSED。已完成 effect 前 ALLOWED、完成/失败审计与 journal 同事务，真实文件 effect 的取消/超时/恢复/对账测试，以及 Main-only C1 生产 effect（默认关闭、固定 userData 目录、`c1:effect` 权限）。仍缺完整 Electron lifecycle `launch()` 接入、真实并发 2、生产显式清理和独立复核。详见 [C1 补齐进展](C1_CLOSURE_REPORT.md)。

---

## 1. 为什么不是“C1 已补齐”

C1 的关闭标准要求真实 Main 生命周期、生产工具执行路径、独立 OS 证据和人工验收同时成立。本次工作只完成：

- 隔离实验可复用的 write-ahead journal、幂等 effect、崩溃恢复读取/对账、deadline/cancellation、注册式异步工作；
- 工具执行器异常 thenable 的额外单元用例；
- W2-0 运行器在真实启动/关闭动作前后的 journal 证据；
- 第二次真实 W2-0 单次运行（`w20-mwg01w1q-dob3`），journal `COMPLETE`；
- Job Object 单次运行（`w20-mwg18lbb-8ylr`）与 3 次矩阵（`w20m-mwg23zan-b5ao`），活动进程归零。

未完成：生产 `ToolExecutor` 的审计/外部效果原子提交、真实 Runtime 中已注册生产工具的取消/超时验证、任意未注册 timer/promise 的强制检测、生产显式残留清理、系统安装器/真实用户验证、人工验收，以及至少一个经评审的生产工具注册。P0-2 已补 `tool:cancel`/`timeoutMs` 与 requestId 注册表，但注册表仍为空，不能据此关闭 C1；P0-3 已补 Main-only 人工对账接口（证据/幂等/冲突/审计），但仍无真实 OS 证据与生产工具，不能据此关闭 C1；P1-1 已补单次临时标准用户/ACL 证据（非管理员启动、DB 可写、app/electron RX、userData/session M、无 Everyone），但未覆盖系统安装器/真实用户/失败注入，不能据此关闭 A3；P1-2 已补 timer/listener/promise/task/blocker 的测试探针矩阵，检测到四类残留但 `cleanedByApp=false`，只证明进程边界退出与阻塞现场保留，不证明生产清理；P2-2 仅补便携 ASAR 与数据行为，不是系统安装器/签名。Main/IPC composition root 已接入但默认空目录/零权限；Job Object、3 次矩阵、10 次/并发 2 矩阵、Job Object 残留注入、数据库层 10 次矩阵、Electron 启动数据库损坏矩阵、10 对双实例重叠探针与 1 对完整生命周期双实例已补；但 10 次矩阵并发只到 worker 级，Job Object 仍是 spawn 后分配，数据库矩阵不是完整构建/Job/journal 生命周期，预构建重叠探针无 Job/journal，完整生命周期双实例仅 1 对且构建串行/无 Job；不能证明 breakaway、Electron 内恢复或生产停止。因此不得用本文件关闭 C1。

---

## 2. 新增模块

`scripts/isolation/lifecycle-journal.mjs`：

| 能力 | 实现 | 证据/测试 |
|---|---|---|
| durable 事件日志 | 每个事件写 fsynced `.pending`，再用 no-replace hard link 发布 `.json`；两者都保留 | `journal publishes chained pairs...` |
| 链式完整性 | `sequence`、`previous` SHA-256、schema、runId、key、时间、数据上限校验 | 同上；篡改/半发布/意外文件拒绝 |
| effect 原子性边界 | `effect-intent` 先落盘，再执行 effect，再写 `effect-committed`/`effect-failed` | `idempotent effect...`、`timeout...` |
| 崩溃恢复 | `recoverJournal` 返回 `RECONCILE_REQUIRED` 与未关闭 intent；不自动重试 | `a crash between intent and commit...` |
| 幂等 | `runEffectOnce` 按 key 返回 `replayed`/`reconciled`/`failed-before`；未知结果返回 `outcome-unknown` | 同上 |
| 对账 | `reconcileOpenEffect` 只接受 `absent`/`present`/`unknown`，关闭 open intent | 同上 |
| 超时/取消 | `withDeadline` 返回固定 `timed-out`/`cancelled`/`rejected`，清理 timer/listener，不泄露原始错误 | `cancellation...` |
| 注册式异步工作 | `AsyncWorkRegistry` 在 `seal()` 后拒绝新注册；`drain()` 区分 `drained`/`timed-out` | `registry...` 两项 |
| thenable 分类 | `settleThenable` 区分 getter throw、then call throw、异步拒绝、永不 settle | `thenable faults...` |

新增 `scripts/isolation/electron-windows-job-object.mjs`：

- 长驻 PowerShell helper 在目标启动前创建 Job Object，设置 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`；
- 按 PID 分配目标，提供 `assign`/`query`/`terminate`/`close`；
- 通过 `QueryInformationJobObject` 返回 `ActiveProcesses`，并固定错误码；
- 失败清理可按 job 终止整组进程；helper 退出时 job 关闭。

限制：分配发生在 spawn 之后；不能排除分配前后代逃逸或 breakaway；`ActiveProcesses=0` 不是逐 handle 证明。

**明确限制（模块常量 `C1_LIMITATIONS`）：**

- journal 是 durable evidence，不是与外部效果/审计的原子提交；
- 恢复必须由调用者用独立 OS/文件系统证据对账；
- registry 看不到绕过 `register` 的 timer、promise 或事件监听器；
- 读取 thenable 会调用其 `then`，这是协议行为，不是沙箱；
- Job Object 已补，但分配在 spawn 后，不能证明分配前无逃逸或 breakaway。

---

## 3. W2-0 集成、Job Object 与矩阵

`scripts/isolation/electron-lifecycle-run.mjs` 在真实动作前后写入 journal：

| 事件 | 触发点 |
|---|---|
| `created` | 构建/绑定完成后、spawn 前 |
| `effect-intent/spawn` | `spawn()` 前 |
| `effect-committed/spawn` | 取得根 PID 后 |
| `effect-intent/job-assign` | Job Object 分配前 |
| `effect-committed/job-assign` | 分配成功并取得活动进程数后 |
| `effect-intent/stop` | DevTools target close 前 |
| `effect-committed/stop` | HTTP 关闭结果返回后 |
| `completed` | 汇总证据写完后 |

### 3.1 单次 Job Object 运行

| 项 | 值 |
|---|---|
| runId | `w20-mwg18lbb-8ylr` |
| 根进程 | PID `17644`，创建时间 `2026-11-14T06:41:15.8370340Z` |
| 后代 | `7616` / `18760` / `18836`，均为 `electron.exe` |
| Job Object | 分配后 `active=1`；停止后 `active=0`；`EMPTY_AFTER_STOP` |
| 关闭 | DevTools `/json/close/<page>` HTTP 200 |
| 退出 | code `0`，signal `null` |
| 停止 | `STOPPED`，`remaining=[]`；未强制终止 |
| 数据库 | 81920 字节，SHA-256 `f508893f...e902` |
| 工作区 | `MATCHED` |
| journal | 8 个 chained 事件，`COMPLETE` |
| 证据 | [w20-mwg18lbb-8ylr](evidence/w2-0/w20-mwg18lbb-8ylr/README.md) |

### 3.2 三次矩阵（2 正常 + 1 强制）

| run | 模式 | 停止 | Job Object | journal | 数据库 |
|---|---|---|---|---|---|
| `w20m-mwg23zan-b5ao-r1` | normal | `STOPPED` | `EMPTY_AFTER_STOP` | `COMPLETE` | 81920 B |
| `w20m-mwg23zan-b5ao-r2` | normal | `STOPPED` | `EMPTY_AFTER_STOP` | `COMPLETE` | 81920 B |
| `w20m-mwg23zan-b5ao-r3` | force | `TERMINATED_ABSENT` | `EMPTY_AFTER_STOP` | `COMPLETE` | 4096 B |

矩阵首次聚合把强制运行的退出码 `1` 误判为失败；修正“强制运行只要求整数退出码”后，用同一批实际证据重评估为 `PASS`，原 `FAIL` 保留在 `.previous.json`。这不是重跑，也不是新证据。r3 的 `close.reason=EARLY_EXIT` 是修复前标签，实际 `terminationRequested=true`；后续运行改为 `FORCED_TERMINATION`。

证据：[矩阵目录](evidence/w2-0/w20m-job-20261114b/README.md)。

上述运行仍是管理员账户、Low Mandatory Level 测试根、`--no-sandbox`、DevTools/Job Object 关闭、复制 `zod`；不能替代 A3。

---

## 4. 工具执行器 thenable 用例

`tests/tool-executor.test.ts` 的审计确认矩阵新增：

- `thenable-never`：返回永不 settle 的 thenable，执行器必须立即判定审计不可用，不能等待；
- `thenable-getter`：读取 `then` 抛错；
- `thenable-call-throw`：调用 `then` 抛错；
- 既有 `thenable-reject`：异步拒绝必须被观察，不产生 `unhandledRejection`。

三个审计阶段（`ALLOWED`、`EXECUTED`、`LIFECYCLE_INVALIDATED`）均覆盖；执行器不把 thenable 当作成功确认。

---

## 5. C1 逐项状态

| C1 条目 | 本次新增 | 仍缺 | 状态 |
|---|---|---|---|
| 异常 thenable | 控制面分类测试；执行器 4 类 thenable × 3 阶段 | 真实 Electron Main 内异常 thenable 矩阵 | **部分实现** |
| 持久审计与副作用原子性 | `ToolExecutor` 可选 `ExecutionJournalRepository`：effect 前 intent、返回后 commit/fail；审计失败保留已提交结果；Main `ToolRuntime` 已装配真实 journal/audit/approval；P2-1 `text.normalize` 已产生 `ALLOWED`→`EXECUTED` 与 committed journal | 审计写入与外部 effect 仍非原子；无补偿事务；生产仅一个无副作用 sync 工具 | **部分实现** |
| 崩溃恢复与对账 | `recover()` 返回 `RECONCILE_REQUIRED` 与最多 1000 个 open intent；不自动重放；Main 启动时报告 open intents 并拒绝在损坏时继续；P0-3 新增 Main-only `reconcileOpenIntent`（人工证据、固定 reason、幂等/冲突、事务内审计） | 无真实 OS 证据/崩溃注入/生产工具；无自动补偿或对账 UI；证据真实性由人工负责 | **部分实现** |
| 幂等 | `requestId + toolId + input + identity context` 持久键（subject/actor/permissions/policyVersion，不含临时 id/expiresAt）；已提交结果在审批消费前 replay；open/conflict fail-closed；Main IPC 可传 requestId；P2-1 已验证同 requestId 冲突/重放 | 并发竞态下仍可能先消费审批再发现 `unknown`；仅一个 sync 纯函数可验证 | **部分实现** |
| 未注册异步工作 | `AsyncWorkRegistry` 封口/拒绝/超时；`ToolExecutor` 仍只跟踪注册任务 | 生产执行路径无法检测绕过 registry 的工作 | **部分实现** |
| 超时/取消 | `ToolExecutor` 接受 `AbortSignal`/`timeoutMs`；协作式传递；P0-2 新增 `tool:cancel`、`timeoutMs`、requestId 注册表与 sender 绑定；P2-1 `text.normalize` 接受 `timeoutMs` 但同步不可抢占 | 除一个同步纯函数外无生产工具；真实 Runtime 取消/超时效果未验证；同步工具不可抢占；无强制副作用停止 | **部分实现** |
| 停止确认 | 2 次单次快照 + Job Object 活动进程归零 + 3 次矩阵 + 10 次/并发 2 矩阵 10/10 PASS + Job Object 子进程残留注入 10/10 PASS + 数据库层损坏矩阵 10/10 PASS + 10 对双实例重叠探针 10/10 PASS（预构建）+ Electron 启动数据库损坏矩阵 10/10 PASS + 完整生命周期双实例 1/1 对 PASS（串行构建、无 Job） | 并发矩阵仅 worker 级；完整生命周期双实例仅 1 对且构建串行/无 Job；breakaway/分配前逃逸、逐 handle 证明、安装包/失败注入；P1-2 仅测试探针检测/退出，无生产显式清理；P1-1 仅单次临时标准用户/ACL | **部分实现** |

`C1 = IN PROGRESS`（2026-11-16 解冻；C1-only `c1.effect` 默认关闭）；`A3 = ACCEPTED`（per-user NSIS，用户人工验收）。

---

## 6. 验证

| 检查 | 结果 |
|---|---|
| `node --test scripts/isolation/lifecycle-journal.test.mjs` | **9/9 通过** |
| `node --test scripts/isolation/electron-windows-job-object.test.mjs` | **3/3 通过**（协议 + 真实子进程分配/终止 + 分配后派生的孙进程） |
| `node --test scripts/isolation/job-object-straggler-matrix.test.mjs` | **1/1 通过**（2 次注入矩阵） |
| `node scripts/isolation/electron-overlap-probe.mjs --repeats=10` | **10/10 对 PASS**（预构建副本；同一快照双 PID；非隔离生命周期） |
| `node --test scripts/isolation/electron-windows-process-observer.test.mjs` | **9/9 通过**（含 PID 复用过滤） |
| `node --test scripts/isolation/electron-lifecycle-matrix.test.mjs` | **6/6 通过**（判定、10 次上限/并发字段、失败保留、复制、重评估） |
| `npx vitest run tests/tool-runtime.test.ts` | **4/4 通过**（空目录默认拒绝、低风险执行、缺权限拒绝、启动 open intent 只报告） |
| `npx vitest run tests/preload.test.ts` | **44/44 通过**（tool API 参数校验/无 renderer context） |
| `npx vitest run tests/tool-executor.test.ts` | **79/79 通过** |
| `npx vitest run tests/tool-executor-durable.test.ts` | **11/11 通过**（重放/冲突/open intent/审计失败/超时/取消/身份轮换/审批前 replay） |
| `npx vitest run tests/execution-journal.test.ts` | **8/8 通过**（commit/replay/恢复检查/损坏拒绝） |
| `npx vitest run tests/database/database-corruption.test.ts` | **2/2 通过**（单例 + 10 变体；损坏数据库拒绝初始化且不改写文件/目录） |
| `npm run test:unit` | **43 文件 / 920 项通过** |
| `npm run test:isolation` | **190/190 通过**，0 失败/跳过（本轮复跑，约 330 s） |
| `npm run typecheck` | 退出 0 |
| `npm run lint` | 退出 0 |
| `npm run build` | 退出 0（Vite 原生 config 加载提示为既有非阻断告警） |
| 真实 W2-0 | 2 次单次（`w20-mwg01w1q-dob3`、`w20m-mwg18lbb-8ylr`）+ 3 次矩阵 + 10 次/并发 2 矩阵 `w20m-mwg9v0f0-jmxj` **10/10 PASS**（8 正常 + 2 强制；worker 级并发，窗口未稳定重叠）；Job Object 子进程残留注入矩阵 `w20m-straggler-mwgc5z8h` **10/10 PASS**；数据库层损坏矩阵 `w20m-db-mwgcur95` **10/10 PASS**（非 Electron）；Electron 启动数据库损坏矩阵 `w20m-db-lifecycle-mwger63v` **10/10 PASS**（预构建副本）；完整生命周期双实例 `w20m-overlap-lifecycle-mwghfijt` **1/1 对 PASS**（串行构建、无 Job Object，同一快照双 PID） |

> 隔离套件运行期间未编辑工作区；`PAGE_SECURITY.diff`、`tools/` 保持未跟踪。

---

## 7. 关闭 C1 前必须完成

1. 把 `ToolExecutor` 的 durable journal/幂等/取消接入 Main 的真实工具 composition root，并证明审计、外部效果、返回终态的非原子窗口有明确补偿/对账策略；当前 Main `ToolRuntime` 已装配，P2-1 已有一个零权限纯函数 `text.normalize` 的 handler/audit/journal 证据，但尚无真实副作用工具；P0-3 已提供 Main-only 人工对账接口，仍无真实 OS 证据或自动补偿。
2. 为生产 Runtime 提供可信取消与 deadline；验证取消后迟到结果不能产生成功返回或重复副作用。P0-2 已把取消/超时接到 IPC 与 requestId 注册表，但当前只覆盖协作式 async 工具；生产仅 `text.normalize` 一个同步纯函数，真实 Runtime 取消效果尚未验证；同步工具与不协作 work 不能被强制停止。
3. 把现有 Job Object 计数升级为分配前无逃逸/无 breakaway 的证明，覆盖正常关闭、超时、强杀、子进程残留注入。
4. 重复 ≥10 次、真正并发 2 实例、异常/崩溃/数据库损坏矩阵；10 次/并发 2 矩阵已 10/10 PASS，但并发只到 worker 级、run 窗口未稳定重叠；双实例重叠探针已 10/10 对 PASS，但使用预构建副本、无 Job/journal/停止分类；完整生命周期双实例 1/1 对 PASS，但仅 1 对、构建串行、无 Job；Job Object 子进程残留注入已 10/10 PASS，但不在 Electron 生命周期内；数据库层损坏矩阵 10/10 PASS、Electron 启动数据库损坏矩阵 10/10 PASS，但都不是完整构建/Job/journal 生命周期。
5. 原始证据 + 独立复核 + 人工验收；脚本返回值不得自行放行。

在此之前不进入 W2-1/B4/Runtime/工具。

---

## 8. 2026-11-14 后续：ToolExecutor durable 路径与 10 次矩阵

### 8.1 新增生产类路径（后续接入 Main）

新增 `src/electron/main/tools/execution-journal.ts` 与迁移 v6 `tool_execution_journal`：

- `begin` 在 effect 前写 `intent`；`commit`/`fail` 只更新同一 requestId；
- 同一 requestId 的 tool/input/identity context 不一致返回 `conflict`；已提交返回 `replayed`，open `intent` 返回 `unknown`，不自动重试；
- `recover()` 只报告 `RECONCILE_REQUIRED` 与 open intents；
- 结果有 16 KiB 上限，损坏 JSON 以固定错误拒绝；当前 `result_json` 保存的是工具投影输出，尚未做敏感数据分类/加密，接入 Main 前必须决定脱敏或加密策略。

`ToolExecutor` 可选注入该 journal，新增 `AbortSignal`/`timeoutMs`：

- 取消/超时在开始前检查；async 工具收到同一 signal；
- 超时/调用者取消后，不协作的 lifecycle 标记 `CALLER_CANCELLED` 并让 `waitForQuiescence` 返回，但不会声称已停止；
- 审计仍在 effect 后写；journal commit 先于完成审计，因此审计失败后可 replay 已提交结果，但**不是**审计/effect 原子提交。

新增测试：`tool-executor-durable.test.ts` 11 项、`execution-journal.test.ts` 8 项、`database-corruption.test.ts` 2 项（含 10 变体）；`tool-lifecycle.test.ts` 新增取消/信号 3 项。

### 8.2 10 次/并发 2 矩阵：先失败，修复后 10/10 PASS

第一次命令：

```text
node scripts/isolation/electron-lifecycle-matrix.mjs --repeats=10 --concurrency=2 --force-runs=2 --output=docs/evidence/w2-0/w20m-ten-20261114c
```

- matrixId `w20m-mwg4kg7y-4f9h`；10 次、并发 2、2 次强制；
- r4 在 Job Object helper 启动阶段超时，固定失败码 `JOB_OBJECT_HELPER_TIMEOUT`；其余 run 目录与临时根保留，但矩阵未形成全绿 PASS；
- 第二次把上限从 15 s 提高到 30 s 仍失败（`w20m-ten-20261114d`，r2 超时）；
- 根因是并发 Vite 构建占满 CPU 时 PowerShell `Add-Type` 启动 helper 被拖死。修复为串行化 helper 启动、串行化隔离构建（Electron 生命周期仍由 2 个 worker 调度），helper 上限 60 s。

最终重跑：

```text
node scripts/isolation/electron-lifecycle-matrix.mjs --repeats=10 --concurrency=2 --force-runs=2 --output=docs/evidence/w2-0/w20m-ten-20261114e
```

- matrixId `w20m-mwg9v0f0-jmxj`；10/10 PASS；
- r1–r8 `STOPPED`，r9–r10 强制 `TERMINATED_ABSENT`；10 次 Job Object 均 `EMPTY_AFTER_STOP` 且 `active=0`；journal 均 `COMPLETE`；workspace 均 `MATCHED`；
- 8 次正常数据库 94208 字节；2 次强制 4096 字节，强制终止不能当作完整初始化；
- **限制：** `concurrency=2` 是 worker 池并发；构建串行化后各 run 的 journal 时间窗基本串行，没有证明两个 Electron 根实例同时存活。该限制在 [证据 README](evidence/w2-0/w20m-ten-20261114e/README.md) 记录；后续矩阵代码会写入 limitations（本目录 summary 生成于文案加入前，只含 `concurrent-runs-share-one-host`）。

另有一次 `w20m-ten-20261115a` 尝试因运行期间编辑工作区被 `WORKSPACE_CHANGED` 拒绝；该失败保留，不作为证据。

证据：[最终 10 次 PASS](evidence/w2-0/w20m-ten-20261114e/README.md)；历史失败 [第一次](evidence/w2-0/w20m-ten-20261114c/README.md)、[第二次](evidence/w2-0/w20m-ten-20261114d/README.md)。

### 8.3 子进程残留注入矩阵：Job Object 10/10 PASS（非 Electron）

新增 `scripts/isolation/job-object-straggler-matrix.mjs`：父进程先分配 Job Object，再派生一个长期运行的孙进程；等待 `ActiveProcesses=2` 后关闭 job，要求 `active=0`。新增 `job-object-straggler-matrix.test.mjs` 与 `electron-windows-job-object.test.mjs` 派生子进程用例。

- 10 次运行 `w20m-straggler-mwgc5z8h` 全部 PASS；每次 `activeBefore=2`、`activeAfter=0`；
- 证据：[子进程残留注入矩阵](evidence/w2-0/w20m-straggler-20261114a/README.md)；
- **限制：** 只是 Job Object 隔离级，不是 Electron 生命周期；孙进程在分配后派生，不能证明分配前已存在/逃逸的后代；活动计数不是逐 handle 证明，不能证明 breakaway。

### 8.4 数据库损坏矩阵：DatabaseManager 层 10/10 PASS（非 Electron 启动）

新增 `scripts/isolation/database-corruption-matrix.mjs`：编译后的生产 `DatabaseManager` 在独立子进程中初始化 10 个损坏数据库（6 种模式：文本、全零、仅文件头、确定性伪随机各 2 次，截断有效库、目录各 1 次），要求 `DatabaseError / OPEN_FAILED`、`state=failed`、文件/目录不变。

- matrixId `w20m-db-mwgcur95`，10/10 PASS；
- `database-corruption.test.ts` 同步扩到 10 变体（2 项）；
- 证据：[数据库损坏矩阵](evidence/w2-0/w20m-db-20261114a/README.md)；
- **限制：** 依赖 `dist-electron` 编译产物；不启动 Electron，不覆盖启动时 UI/IPC/窗口；不证明损坏后的恢复/对账，也不覆盖 WAL/`-shm`、磁盘满、权限拒绝、普通用户/安装包。

### 8.5 双实例重叠探针：10/10 对 PASS（预构建副本，非完整生命周期）

新增 `scripts/isolation/electron-overlap-probe.mjs`：从当前 `dist-electron`/`dist` 复制两份独立应用根，各自 `userData`/`sessionData`；两个 Electron 进程同时启动，两个 DevTools 端口与数据库文件就绪后，取**一次** Windows 进程快照，要求两个根 PID 同时存在；随后并行 DevTools 关闭并验证退出。

- matrixId `w20m-overlap-mwgdeuss`；10 对（20 个 Electron 进程）全部 `overlap=true`、`bothAliveInSameSnapshot=true`、`closed=true`；
- 每实例数据库 4096 字节，退出码 0，关闭 HTTP 200；
- 证据：[双实例重叠探针](evidence/w2-0/w20m-overlap-20261114a/README.md)；
- **限制：** 使用当前构建产物副本，不是两次源构建；没有 Job Object、journal、工作区保护/停止分类；管理员 + `--no-sandbox`；不覆盖安装包/普通用户；不能替代完整隔离生命周期矩阵。

### 8.6 Main composition root、默认拒绝 IPC 与 Electron 启动数据库矩阵

新增 `src/electron/main/tools/runtime.ts`：`ToolRuntime` 在真实 Main 启动时构造 `ToolRegistry`、`PolicyEngine`、`AuditRepository`、`ApprovalService`、`ExecutionJournalRepository` 与 `ToolExecutor`。生产注册表**为空**；renderer 不提交 context，Main 每次通过 `ContextAuthority` 签发 **零权限、零审批** 身份。因此：

- `tool:list` 返回空目录；
- `tool:execute` 对未知工具返回 `invalid / POLICY_ERROR`，并写审计；未来工具必须声明 permission，且不能由 renderer 注入身份；
- 启动时只调用 `journal.recover()`；open intent 以固定计数日志提示人工对账，**不自动重放**；损坏/读取失败则退出，不把空结果当恢复；
- `toolExecutionResultSchema` 固定状态/原因/结果外壳，但 `data` 仍是 `unknown`；执行器只放 `projectOutput` 结果，schema 本身**不**保证脱敏，注册工具前必须逐工具评审投影输出；
- `tool:cancel` 按 Main 侧 `requestId` 与同一 `event.sender` 定位；`timeoutMs` 有界传入执行器；取消/超时为协作式，窗口销毁/退出会取消该 owner 的调用；生产仅 `text.normalize` 一个同步纯函数，真实 effect 取消未验证；
- P0-3 新增 Main-only `ReconciliationService`：`tool:reconcile` 能力、strict 证据输入、`present`/`absent` 均关闭为 `failed` 固定 reason、`unknown` 保持 open；journal 更新与审计同一事务；不新增 IPC/preload、不自动重放/补偿；
- **未完成：** 生产工具目录仍为空，所以 IPC 只是默认拒绝路径，不是生产工具调用；审计与外部 effect 仍非原子；`result_json` 仍是投影输出明文（16 KiB 上限），尚未加密/分类，注册工具时必须以 `projectOutput` 禁止秘密；没有自动补偿事务；IPC 已提供取消/超时参数，但缺少生产工具上的真实取消/超时证据；对账证据真实性由人工负责，尚无真实 OS 对账/崩溃注入。

Electron 启动数据库损坏矩阵新增 `scripts/isolation/electron-database-startup-matrix.mjs`：每个 case 使用独立预构建应用根和 `userData`，写入 6 类损坏后再启动真实 `electron.exe`；10/10 均以 `Database initialization failed: OPEN_FAILED` 在窗口创建前退出，无存活 PID，文件/目录不变（`w20m-db-lifecycle-mwger63v`）。**限制：** 预构建副本、无 Job Object/journal/完整构建、未证明恢复/对账；`DevToolsActivePort` 是浏览器级文件，不能证明窗口存在或不存在。

### 8.7 完整生命周期双实例：1/1 对 PASS（串行构建，无 Job Object）

新增 `scripts/isolation/electron-overlap-lifecycle.mjs`：复用 `runLifecycleExperiment` 启动两个独立隔离构建，A 就绪后 `holdOpen`；B 在 A 保持期间完成串行构建并启动；两端在 gate 会合后共享一次 `captureWindowsProcessSnapshot()`，要求两个根 PID 同时可见，再分别通过 DevTools page target close 停止。

- matrixId `w20m-overlap-lifecycle-mwghfijt`，pairId `w20m-ol-mwgh1a5n-1`，1/1 PASS；
- 快照 `2026-11-14T14:09:25.269Z`：PID `15912` / `3704` 同时为 `electron.exe`、`allAlive=true`；
- 两端 `STOPPED`、workspace `MATCHED`、journal `COMPLETE`、数据库存在；均独立 userData/sessionData；
- **限制：** 仅 1 对；两个隔离构建由 buildQueue 串行，重叠窗口从 B 就绪到 gate 放行，不是并行构建；未使用 Job Object（`NOT_REQUESTED`）；单次快照非原子；只覆盖 DevTools 正常关闭；管理员/`--no-sandbox`/低完整性；不是 C1/A3 验收。
- 证据：[完整生命周期双实例](evidence/w2-0/w20m-overlap-lifecycle-20261114a/README.md)。

### 8.8 判定

`C1 = FAIL`、`A3 = 未通过` 不变。Main 已装配 `ToolRuntime` 和默认拒绝 IPC，启动恢复只报告不重放；10 次矩阵、Job Object 残留注入、数据库层损坏矩阵、Electron 启动数据库损坏矩阵、双实例重叠探针与完整生命周期双实例 1 对分别增强了重复停止、后代清理、损坏拒绝、Electron 启动 fail-closed 和**同一快照双实例存活**的证据；P1-1 补了单次临时标准用户/ACL 证据；P1-2 补了残留检测/退出矩阵；P2-1 补了首个零权限纯函数工具及 handler/audit/journal 证据；P2-2 补了便携 ASAR/数据行为；但 10 次矩阵仍只到 worker 级，完整生命周期双实例仅 1 对且构建串行/无 Job，预构建探针无 Job/journal，Job Object/数据库矩阵不在完整 Electron 生命周期内，生产工具面只有一个 sync 纯函数，审计/effect 仍非原子，P1-2 的四类残留未被生产显式清理，且仍缺系统安装器/真实用户/失败注入和人工验收。不得据此关闭 C1/A3，也不得进入 B4/Runtime。