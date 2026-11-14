# C1 控制面补齐记录

**日期：** 2026-11-14（Asia/Shanghai）
**范围：** 隔离实验控制面；不是生产 Runtime、不是 C1 验收、不是 A3 通过。
**结论：** C1 六项仍为 **部分实现**，`C1 = FAIL` 不变；本次把其中四类原语做成可测试模块，让 W2-0 运行器在真实 spawn/stop 路径上写入 durable journal，并新增 Windows Job Object 句柄级活动进程计数与 3 次真实生命周期矩阵。

---

## 1. 为什么不是“C1 已补齐”

C1 的关闭标准要求真实 Main 生命周期、生产工具执行路径、独立 OS 证据和人工验收同时成立。本次工作只完成：

- 隔离实验可复用的 write-ahead journal、幂等 effect、崩溃恢复读取/对账、deadline/cancellation、注册式异步工作；
- 工具执行器异常 thenable 的额外单元用例；
- W2-0 运行器在真实启动/关闭动作前后的 journal 证据；
- 第二次真实 W2-0 单次运行（`w20-mwg01w1q-dob3`），journal `COMPLETE`；
- Job Object 单次运行（`w20-mwg18lbb-8ylr`）与 3 次矩阵（`w20m-mwg23zan-b5ao`），活动进程归零。

未完成：生产 `ToolExecutor` 的审计/外部效果原子提交、真实 Runtime 的取消/超时、任意未注册 timer/promise 的强制检测、普通用户与安装包验证、人工验收。Job Object 与 3 次矩阵已补，但仍是 spawn 后分配、单机管理员/Low Integrity 夹具，不能证明 breakaway 或生产停止；重复 ≥10、并发实例、数据库损坏等矩阵未做。因此不得用本文件关闭 C1。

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
| 持久审计与副作用原子性 | journal intent/commit；W2-0 spawn/stop journal | 生产审计与 effect 的原子提交/补偿 | **部分实现** |
| 崩溃恢复与对账 | `recoverJournal`/`reconcileOpenEffect`；崩溃窗口测试 | 自动 OS 对账、真实崩溃注入、恢复演练 | **部分实现** |
| 幂等 | `runEffectOnce` key/重放/未知结果 | 生产工具调用幂等键与持久结果 | **部分实现** |
| 未注册异步工作 | `AsyncWorkRegistry` 封口/拒绝/超时 | 生产执行路径无法检测绕过 registry 的工作 | **部分实现** |
| 超时/取消 | `withDeadline`、registry；W2-0 外层超时/终止路径 | 生产 ToolExecutor/Main 的取消、超时与副作用停止 | **部分实现** |
| 停止确认 | 2 次单次快照 + Job Object 活动进程归零 + 3 次矩阵（含强制） | breakaway/分配前逃逸、Job Object 逐 handle 证明、普通用户/安装包、≥10 次与并发矩阵 | **部分证据** |

`C1 = FAIL`；`A3 = 未通过`。

---

## 6. 验证

| 检查 | 结果 |
|---|---|
| `node --test scripts/isolation/lifecycle-journal.test.mjs` | **9/9 通过** |
| `node --test scripts/isolation/electron-windows-job-object.test.mjs` | **2/2 通过**（协议 + 真实子进程分配/终止） |
| `node --test scripts/isolation/electron-windows-process-observer.test.mjs` | **9/9 通过**（含 PID 复用过滤） |
| `node --test scripts/isolation/electron-lifecycle-matrix.test.mjs` | **4/4 通过**（判定、失败保留、复制、重评估） |
| `npx vitest run tests/tool-executor.test.ts` | **79/79 通过** |
| `npm run test:unit` | **39 文件 / 890 项通过** |
| `npm run test:isolation` | **187/187 通过**，0 失败/跳过，约 333.0 s |
| `npm run typecheck` | 退出 0 |
| `npm run lint` | 退出 0 |
| `npm run build` | 退出 0（Vite 原生 config 加载提示为既有非阻断告警） |
| 真实 W2-0 | 2 次单次（`w20-mwg01w1q-dob3`、`w20-mwg18lbb-8ylr`）+ 3 次矩阵；`STOPPED`/`TERMINATED_ABSENT`、Job Object = 0、journal `COMPLETE` |

> 隔离套件运行期间未编辑工作区；`PAGE_SECURITY.diff`、`tools/` 保持未跟踪。

---

## 7. 关闭 C1 前必须完成

1. 把 journal/幂等/恢复接入生产工具执行路径，并证明审计、外部效果、返回终态的非原子窗口有明确补偿/对账策略。
2. 为生产 `ToolExecutor` 增加可信取消与 deadline；验证取消后迟到结果不能产生成功返回或重复副作用。
3. 把现有 Job Object 计数升级为分配前无逃逸/无 breakaway 的证明，覆盖正常关闭、超时、强杀、子进程残留注入。
4. 重复 ≥10 次、并发 2 实例、异常/崩溃/数据库损坏矩阵；普通用户、安装包/asar、真实依赖解析。
5. 原始证据 + 独立复核 + 人工验收；脚本返回值不得自行放行。

在此之前不进入 W2-1/B4/Runtime/工具。