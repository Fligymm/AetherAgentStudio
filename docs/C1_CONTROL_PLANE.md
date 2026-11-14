# C1 控制面补齐记录

**日期：** 2026-11-14（Asia/Shanghai；16:00 后补充）
**范围：** 隔离实验控制面与 `ToolExecutor` 类级 durable 路径；不是生产 Runtime、不是 Main/IPC 接入、不是 C1 验收、不是 A3 通过。
**结论：** C1 六项仍为 **部分实现**，`C1 = FAIL` 不变。后续把 `ExecutionJournalRepository` 可选注入 `ToolExecutor`，加入 requestId+身份上下文（subject/actor/permissions/policyVersion，不含临时 context id/expiresAt）幂等、intent/commit/fail、open-intent 启动检查、协作 signal/deadline 与调用者取消；新增数据库损坏 fail-closed 测试与 10 次数据库层矩阵；矩阵上限扩到 10 次、并发 2。修复 helper 启动超时后，10 次/并发 2 矩阵取得 **10/10 PASS**（8 正常 + 2 强制），Job Object 子进程残留注入矩阵取得 **10/10 PASS**，数据库损坏矩阵取得 **10/10 PASS**；另以预构建产物副本完成 10 对双实例重叠探针 **10/10 PASS**，两个 Electron 根在同一进程快照中同时存活。但这些证据分别受 worker 级并发、Job Object 层、数据库层、非完整生命周期的限制，Main 尚未实例化 `ToolExecutor`，仍不构成生产接入。

---

## 1. 为什么不是“C1 已补齐”

C1 的关闭标准要求真实 Main 生命周期、生产工具执行路径、独立 OS 证据和人工验收同时成立。本次工作只完成：

- 隔离实验可复用的 write-ahead journal、幂等 effect、崩溃恢复读取/对账、deadline/cancellation、注册式异步工作；
- 工具执行器异常 thenable 的额外单元用例；
- W2-0 运行器在真实启动/关闭动作前后的 journal 证据；
- 第二次真实 W2-0 单次运行（`w20-mwg01w1q-dob3`），journal `COMPLETE`；
- Job Object 单次运行（`w20-mwg18lbb-8ylr`）与 3 次矩阵（`w20m-mwg23zan-b5ao`），活动进程归零。

未完成：生产 `ToolExecutor` 的审计/外部效果原子提交、Main/IPC composition root 接入、真实 Runtime 的取消/超时、任意未注册 timer/promise 的强制检测、普通用户与安装包验证、人工验收。Job Object、3 次矩阵、10 次/并发 2 矩阵、Job Object 残留注入、数据库层 10 次矩阵与 10 对双实例重叠探针已补；但 10 次矩阵并发只到 worker 级，Job Object 仍是 spawn 后分配，数据库矩阵未启动 Electron，重叠探针使用预构建产物副本且无 Job/journal/停止分类；不能证明 breakaway、Electron 内恢复或生产停止。因此不得用本文件关闭 C1。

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
| 持久审计与副作用原子性 | `ToolExecutor` 可选 `ExecutionJournalRepository`：effect 前 intent、返回后 commit/fail；审计失败保留已提交结果 | 审计写入与外部 effect 仍非原子；无 Main/IPC 装配；无补偿事务 | **部分实现** |
| 崩溃恢复与对账 | `recover()` 返回 `RECONCILE_REQUIRED` 与最多 1000 个 open intent；不自动重放 | 尚无启动恢复接线、真实崩溃注入、独立 OS 对账 | **部分实现** |
| 幂等 | `requestId + toolId + input + identity context` 持久键（subject/actor/permissions/policyVersion，不含临时 id/expiresAt）；已提交结果在审批消费前 replay；open/conflict fail-closed | 并发竞态下仍可能先消费审批再发现 `unknown`；Main 未接线 | **部分实现** |
| 未注册异步工作 | `AsyncWorkRegistry` 封口/拒绝/超时；`ToolExecutor` 仍只跟踪注册任务 | 生产执行路径无法检测绕过 registry 的工作 | **部分实现** |
| 超时/取消 | `ToolExecutor` 接受 `AbortSignal`/`timeoutMs`；协作式传递；不协作的 work 被隔离但仍可能运行 | 仅类级；无 Main/Runtime 接线；同步工具不可抢占；无强制副作用停止 | **部分实现** |
| 停止确认 | 2 次单次快照 + Job Object 活动进程归零 + 3 次矩阵 + 10 次/并发 2 矩阵 10/10 PASS + Job Object 子进程残留注入 10/10 PASS + 数据库层损坏矩阵 10/10 PASS + 10 对双实例重叠探针 10/10 PASS | 并发矩阵仅 worker 级；重叠探针用预构建副本、无 Job/journal/停止分类；breakaway/分配前逃逸、逐 handle 证明、普通用户/安装包；Electron 生命周期内残留注入、Electron 启动的 DB 损坏生命周期矩阵 | **部分实现** |

`C1 = FAIL`；`A3 = 未通过`。

---

## 6. 验证

| 检查 | 结果 |
|---|---|
| `node --test scripts/isolation/lifecycle-journal.test.mjs` | **9/9 通过** |
| `node --test scripts/isolation/electron-windows-job-object.test.mjs` | **3/3 通过**（协议 + 真实子进程分配/终止 + 分配后派生的孙进程） |
| `node --test scripts/isolation/job-object-straggler-matrix.test.mjs` | **1/1 通过**（2 次注入矩阵） |
| `node scripts/isolation/electron-overlap-probe.mjs --repeats=10` | **10/10 对 PASS**（预构建副本；同一快照双 PID；非隔离生命周期） |
| `node --test scripts/isolation/electron-windows-process-observer.test.mjs` | **9/9 通过**（含 PID 复用过滤） |
| `node --test scripts/isolation/electron-lifecycle-matrix.test.mjs` | **5/5 通过**（判定、10 次上限/并发字段、失败保留、复制、重评估） |
| `npx vitest run tests/tool-executor.test.ts` | **79/79 通过** |
| `npx vitest run tests/tool-executor-durable.test.ts` | **11/11 通过**（重放/冲突/open intent/审计失败/超时/取消/身份轮换/审批前 replay） |
| `npx vitest run tests/execution-journal.test.ts` | **8/8 通过**（commit/replay/恢复检查/损坏拒绝） |
| `npx vitest run tests/database/database-corruption.test.ts` | **2/2 通过**（单例 + 10 变体；损坏数据库拒绝初始化且不改写文件/目录） |
| `npm run test:unit` | **42 文件 / 914 项通过** |
| `npm run test:isolation` | **190/190 通过**，0 失败/跳过（本轮复跑） |
| `npm run typecheck` | 退出 0 |
| `npm run lint` | 退出 0 |
| `npm run build` | 退出 0（Vite 原生 config 加载提示为既有非阻断告警） |
| 真实 W2-0 | 2 次单次（`w20-mwg01w1q-dob3`、`w20m-mwg18lbb-8ylr`）+ 3 次矩阵 + 10 次/并发 2 矩阵 `w20m-mwg9v0f0-jmxj` **10/10 PASS**（8 正常 + 2 强制；worker 级并发，窗口未稳定重叠）；Job Object 子进程残留注入矩阵 `w20m-straggler-mwgc5z8h` **10/10 PASS**；数据库层损坏矩阵 `w20m-db-mwgcur95` **10/10 PASS**（非 Electron）；双实例重叠探针 `w20m-overlap-mwgdeuss` **10/10 对 PASS**（预构建副本） |

> 隔离套件运行期间未编辑工作区；`PAGE_SECURITY.diff`、`tools/` 保持未跟踪。

---

## 7. 关闭 C1 前必须完成

1. 把 `ToolExecutor` 的 durable journal/幂等/取消接入 Main 的真实工具 composition root，并证明审计、外部效果、返回终态的非原子窗口有明确补偿/对账策略；当前只有类级可选注入，Main 没有实例化工具执行路径。
2. 为生产 Runtime 提供可信取消与 deadline；验证取消后迟到结果不能产生成功返回或重复副作用。当前只覆盖协作式 async 工具；同步工具与不协作 work 不能被强制停止。
3. 把现有 Job Object 计数升级为分配前无逃逸/无 breakaway 的证明，覆盖正常关闭、超时、强杀、子进程残留注入。
4. 重复 ≥10 次、真正并发 2 实例、异常/崩溃/数据库损坏矩阵；10 次/并发 2 矩阵已 10/10 PASS，但并发只到 worker 级、run 窗口未稳定重叠；双实例重叠探针已 10/10 对 PASS，但使用预构建副本、无 Job/journal/停止分类；Job Object 子进程残留注入已 10/10 PASS，但不在 Electron 生命周期内；数据库层损坏矩阵已 10/10 PASS，但未启动 Electron、未覆盖启动恢复。
5. 原始证据 + 独立复核 + 人工验收；脚本返回值不得自行放行。

在此之前不进入 W2-1/B4/Runtime/工具。

---

## 8. 2026-11-14 后续：ToolExecutor durable 路径与 10 次矩阵

### 8.1 新增生产类路径（未接入 Main）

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

### 8.6 判定

`C1 = FAIL`、`A3 = 未通过` 不变。10 次矩阵、Job Object 残留注入、数据库层损坏矩阵与双实例重叠探针分别增强了重复停止、后代清理、损坏拒绝和**同一快照双实例存活**的证据；但并发矩阵仍只到 worker 级，重叠探针不是完整生命周期，Job Object/数据库矩阵不在 Electron 内，且仍缺 Main composition root、Electron 内残留注入与 DB 启动恢复、普通用户/安装包和人工验收。不得据此关闭 C1/A3，也不得进入 B4/Runtime。