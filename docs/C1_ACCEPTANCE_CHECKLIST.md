# C1 人工复核清单（2026-11-16）

**状态：** C1 **IN PROGRESS**，未通过；本清单用于独立复核/人工验收，不是 PASS 声明。  
**范围：** 工具控制面、C1-only `c1.effect`、真实 OS 证据、停止/并发证据。

## A. 审计与 effect 原子性

- [x] effect 前 `ALLOWED` 与 journal `intent` 同事务（`beginWithAudit`）。
- [x] 成功/失败结果与完成审计同事务（`commitWithAudit` / `failWithAudit`）。
- [x] 审计失败回滚 journal，保留 `intent`，不返回成功。
- [ ] 外部 effect 与 SQLite 无法真正同事务；通过文件证据自动对账/人工对账补偿。
- 证据：`tests/tool-executor-durable.test.ts`、`tests/c1-effect-closure.test.ts`、`tests/c1-production-effect.test.ts`。

## B. 真实 OS 对账/补偿

- [x] C1 effect 固定文件路径，`observeC1FileEffect` 独立观察。
- [x] `ToolRuntime.recoverC1Effects` 按 requestId 自动关闭 present/absent intent，不重放。
- [x] 真实子进程 `process.exit(7)` 后恢复 + 文件证据对账。
- [ ] 其他未来 effect 工具尚无通用 verifier；当前仅 `c1.effect`。
- 证据：`tests/c1-production-effect.test.ts`（7/7）、`tests/c1-effect-closure.test.ts`（8/8）。

## C. 生产工具取消/超时

- [x] `c1.effect` 为 async Main-only 工具。
- [x] 取消前不写文件。
- [x] effect 完成后超时不返回成功；文件保留供对账。
- [x] 迟到完成不生成第二次成功。
- 证据：`tests/c1-production-effect.test.ts`、`tests/c1-effect-closure.test.ts`。

## D. 显式残留清理

- [x] C1 工具任务由 `ToolTaskScope` 注册；临时文件在 cleanup 中删除。
- [x] App `before-quit` 调用 `ToolRuntime.cancelAll()`。
- [ ] P1-2 注入的任意 timer/listener/promise/task 仍无生产全局清理；不能把进程退出当作清理。
- 证据：`docs/P1-2_ELECTRON_RESIDUE_REPORT.md`、`src/electron/main/main.ts`。

## E. 崩溃注入

- [x] 真实子进程 effect 后 `process.exit(7)`，父进程恢复 intent。
- [x] 关闭/重开数据库恢复 intent。
- [x] 完成审计失败回滚。
- 证据：`tests/c1-effect-closure.test.ts`。

## F. Job Object / 停止确认

- [x] helper `launch()`：`CREATE_SUSPENDED` → assign Job → `ResumeThread`；真实 `node.exe` 4/4。
- [x] 完整 Electron lifecycle `preassign` 模式使用 `launch()`（SUSPENDED → assign → resume），1/1 PASS（`ASSIGNED_BEFORE_RESUME`）。
- 证据：`docs/evidence/w2-0/w20m-preassign-20261116d/`。
- [x] 真实并发 2 矩阵 2/2 PASS；共享快照同时观察到两个 Electron 根。
- [x] 2/2 Job Object `EMPTY_AFTER_STOP`、journal `COMPLETE`、workspace `MATCHED`。
- 证据：`docs/evidence/w2-0/w20m-overlap-concurrent-20261116e/`。

## G. 人工验收

- [ ] 独立复核上述证据。
- [ ] 确认 C1 关闭范围（preassign 与并发证据已具备；仍需生产清理与人工结论）。
- [ ] 人工签署 C1 结论；未签署前不得写 `C1 = PASSED`。

## 当前结论

- **C1 = IN PROGRESS（未通过）**
- **A3 = ACCEPTED（per-user NSIS）**
- **B3 Runtime Gate = CLOSED**（默认仅 `text.normalize`；`c1.effect` 仅 C1 环境显式启用）
- **B4 = 未开放**
- v0.1.0 发布不受影响