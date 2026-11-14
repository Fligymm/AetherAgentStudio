# C1 控制面补齐记录

**日期：** 2026-11-14（Asia/Shanghai）
**范围：** 隔离实验控制面；不是生产 Runtime、不是 C1 验收、不是 A3 通过。
**结论：** C1 六项仍为 **部分实现**，`C1 = FAIL` 不变；本次把其中四类原语做成可测试模块，并让 W2-0 运行器在真实 spawn/stop 路径上写入 durable journal。

---

## 1. 为什么不是“C1 已补齐”

C1 的关闭标准要求真实 Main 生命周期、生产工具执行路径、独立 OS 证据和人工验收同时成立。本次工作只完成：

- 隔离实验可复用的 write-ahead journal、幂等 effect、崩溃恢复读取/对账、deadline/cancellation、注册式异步工作；
- 工具执行器异常 thenable 的额外单元用例；
- W2-0 运行器在真实启动/关闭动作前后的 journal 证据；
- 第二次真实 W2-0 单次运行（`w20-mwg01w1q-dob3`），journal `COMPLETE`。

未完成：生产 `ToolExecutor` 的审计/外部效果原子提交、真实 Runtime 的取消/超时、任意未注册 timer/promise 的强制检测、Job Object/handle 级停止证明、重复/并发/异常矩阵、普通用户与安装包验证、人工验收。因此不得用本文件关闭 C1。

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

**明确限制（模块常量 `C1_LIMITATIONS`）：**

- journal 是 durable evidence，不是与外部效果/审计的原子提交；
- 恢复必须由调用者用独立 OS/文件系统证据对账；
- registry 看不到绕过 `register` 的 timer、promise 或事件监听器；
- 读取 thenable 会调用其 `then`，这是协议行为，不是沙箱；
- 没有 Job Object/handle 证明。

---

## 3. W2-0 集成与第二次真实运行

`scripts/isolation/electron-lifecycle-run.mjs` 在真实动作前后写入 journal：

| 事件 | 触发点 |
|---|---|
| `created` | 构建/绑定完成后、spawn 前 |
| `effect-intent/spawn` | `spawn()` 前 |
| `effect-committed/spawn` | 取得根 PID 后 |
| `effect-intent/stop` | DevTools target close 前 |
| `effect-committed/stop` | HTTP 关闭结果返回后 |
| `completed` | 汇总证据写完后 |

真实运行：

| 项 | 值 |
|---|---|
| runId | `w20-mwg01w1q-dob3` |
| 根进程 | PID `13872`，创建时间 `2026-11-14T06:07:26.4406580Z` |
| 后代 | `1140` / `6896` / `8364`，均为 `electron.exe` |
| 关闭 | DevTools `/json/close/<page>` HTTP 200 |
| 退出 | code `0`，signal `null` |
| 停止 | `STOPPED`，`remaining=[]` |
| 数据库 | 81920 字节，SHA-256 `812b5926aa97ae00efee65eb89fa293c220c436b4d9f4739847e02226547f4d2` |
| 工作区 | `MATCHED` |
| journal | 6 个 chained 事件，`COMPLETE` |
| 证据 | [docs/evidence/w2-0/w20-mwg01w1q-dob3](evidence/w2-0/w20-mwg01w1q-dob3/README.md) |

该运行仍是管理员账户、Low Mandatory Level 测试根、`--no-sandbox`、DevTools 关闭、复制 `zod` 的单次夹具；不能替代 A3。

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
| 停止确认 | 第二次单次快照证据 | Job Object/handle 级证明、重复/并发/异常矩阵 | **部分证据** |

`C1 = FAIL`；`A3 = 未通过`。

---

## 6. 验证

| 检查 | 结果 |
|---|---|
| `node --test scripts/isolation/lifecycle-journal.test.mjs` | **9/9 通过** |
| `npx vitest run tests/tool-executor.test.ts` | **79/79 通过** |
| `npm run test:unit` | **39 文件 / 890 项通过** |
| `npm run test:isolation` | **180/180 通过**，0 失败/跳过，约 230.9 s |
| `npm run typecheck` | 退出 0 |
| 真实 W2-0 | 1 次成功；`STOPPED` / `MATCHED` / journal `COMPLETE` |

> 隔离套件运行期间未编辑工作区；`PAGE_SECURITY.diff`、`tools/` 保持未跟踪。

---

## 7. 关闭 C1 前必须完成

1. 把 journal/幂等/恢复接入生产工具执行路径，并证明审计、外部效果、返回终态的非原子窗口有明确补偿/对账策略。
2. 为生产 `ToolExecutor` 增加可信取消与 deadline；验证取消后迟到结果不能产生成功返回或重复副作用。
3. 用 Job Object 或进程 handle 证明停止；至少覆盖正常关闭、超时、强杀、子进程残留注入。
4. 重复 ≥10 次、并发 2 实例、异常/崩溃/数据库损坏矩阵；普通用户、安装包/asar、真实依赖解析。
5. 原始证据 + 独立复核 + 人工验收；脚本返回值不得自行放行。

在此之前不进入 W2-1/B4/Runtime/工具。