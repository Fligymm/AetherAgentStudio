# C1 解冻与补齐进展（2026-11-16）

**状态：** **C1 = PASSED / ACCEPTED（2026-11-16 人工验收）**。用户接受 app-owned 资源清理 + 进程边界证据；验收记录见 [C1 人工验收记录](C1_ACCEPTANCE.md)。  
**范围：** C1 工具控制面/真实 effect 证据；B4 未开放；v0.1.0 发布不受影响。

## 1. 本轮已完成

### 1.1 完成审计/journal 原子提交

- `ExecutionJournalRepository`：
  - `beginWithAudit(...)`：effect 前 `ALLOWED` 与 `intent` 同一 SQLite 事务；
  - `commitWithAudit(...)`：成功结果与完成审计同一事务；
  - `failWithAudit(...)`：失败 journal 与失败审计同一事务。
- `ToolExecutor` 启用 `atomicAudit`；审计失败回滚 journal，保留 `intent`，不返回成功。
- `ToolRuntime` 生产组合根启用。

仍非原子：effect 本身是外部文件写入，无法与 SQLite 事务原子；因此仍需对账。

### 1.2 C1-only 生产 effect 工具

新增 `src/electron/main/tools/builtin/c1-file-effect.ts`：

- 工具 id：`c1.effect`；
- 固定目录：`<userData>/c1-effects`，不接受调用者路径；
- 需要权限：`c1:effect`；
- 仅 Main 路径：`ToolRuntime.executeC1`，不暴露 preload/IPC；
- 默认**不注册**；仅在 `AAS_C1_EFFECT_TOOL=1` 或测试显式传入目录时注册；
- 效果：有界 JSON 文件，临时文件 + `rename`，0600 文件；
- 取消/超时：signal 检查、迟到完成不返回成功；
- 独立观察：`observeC1FileEffect` 供崩溃/人工对账；
- 自动对账：`ToolRuntime.recoverC1Effects` 在启动恢复时按 requestId 观察固定文件并关闭 present/absent intent；不重放 effect。

测试 `tests/c1-production-effect.test.ts`（5 项）：

1. 默认不注册；
2. `AAS_C1_EFFECT_TOOL=1` 显式注册；
3. Main-only 真实文件 effect + journal/audit；
4. renderer 零权限路径拒绝；
5. 取消前不写文件；
6. effect 完成后超时不返回成功，文件保留；
7. 启动恢复按文件自动对账 open intent。

### 1.3 真实文件 effect 崩溃/并发测试

`tests/c1-effect-closure.test.ts`（8 项，测试夹具）：

- 成功、取消、超时、迟到完成、并发两个独立 effect、关闭/重开恢复、真实子进程 `process.exit(7)` 后恢复、完成审计失败回滚。

### 1.4 Job Object 预分配探针

- helper 新增 `launch()`：`CREATE_SUSPENDED` → 分配 Job Object → `ResumeThread`；
- 真实 `node.exe` 长驻进程测试通过；
- **完整 lifecycle 预分配：** 新增 `preassign` 模式，使用 `job.launch()`（CreateProcess suspended → assign → resume）；真实矩阵 `w20m-mwivncxf-i2bh` **1/1 PASS**（`STOPPED`、`EMPTY_AFTER_STOP`、journal `COMPLETE`、`job-object-assigned-before-resume`）。
- 2026-11-16 真实并发 2 矩阵 `w20m-mwitnw76-2ksq` **PASS**：
  - 2/2 `STOPPED`、Job Object `EMPTY_AFTER_STOP`、journal `COMPLETE`、workspace `MATCHED`；
  - `overlap-proof.json` 在同一快照中同时观察到两个 Electron 根（PID 24008/10220）；
  - 证据：[w20m-overlap-concurrent-20261116e](evidence/w2-0/w20m-overlap-concurrent-20261116e/matrix-summary.json)。

## 2. 验证

| 检查 | 结果 |
|---|---|
| `npx vitest run tests/c1-production-effect.test.ts` | **7/7 通过** |
| `npx vitest run tests/c1-effect-closure.test.ts` | **8/8 通过** |
| `npm run test:unit` | **53 文件 / 985 项通过** |
| Job Object helper | **4/4 通过**（含 launch 预分配/status） |
| lifecycle 预分配 | **1/1 PASS**（`ASSIGNED_BEFORE_RESUME`） |
| 真实并发 2 矩阵 | **2/2 PASS**（共享快照证明双根同时存活） |
| `npm run typecheck` | 退出 0 |
| `npx tsc -p tsconfig.electron.json --noEmit` | 退出 0 |
| `npm run lint` | 退出 0 |
| `npm run build` | 退出 0 |

## 3. C1 逐项状态

| 条目 | 本轮 | 状态 |
|---|---|---|
| 异常 thenable | 未新增真实 Main 矩阵 | 部分 |
| 持久审计与 effect 原子性 | effect 前 ALLOWED、完成/失败审计均与 journal 同事务；外部 effect 仍需对账 | **部分（显著增强）** |
| 崩溃恢复与对账 | 真实文件 effect + 关闭/重开 + 真实子进程崩溃 + 文件证据对账 + 启动自动 c1 对账 | **部分（真实文件证据）** |
| 幂等 | 两个独立 effect 并发、renderer 拒绝路径 | 部分（增强） |
| 未注册异步工作 | C1 工具受 task scope；生产不可见工作仍未解决 | 部分 |
| 超时/取消 | 生产 C1 工具已覆盖取消/超时/迟到完成 | **部分（生产工具证据）** |
| 停止确认 | Job Object `launch()` 预分配探针通过；完整 lifecycle `preassign` 模式 1/1 PASS；真实并发 2 已 PASS | **部分（预分配+并发已证）** |

## 4. 已接受的限制

1. **生产显式残留清理**：用户接受 app-owned 资源清理 + 进程边界证据；任意未注册 timer/listener/promise/task 的全局清理不作为 C1 关闭条件。
2. **独立复核/人工验收**：用户 2026-11-16 核对完毕并确认 C1 ACCEPTED。

## 5. 门禁

- **C1 = PASSED / ACCEPTED（2026-11-16 人工验收）**
- **A3 = ACCEPTED（per-user NSIS）**
- **B3 Runtime Gate = CLOSED（默认仅 `text.normalize`；`c1.effect` 默认关闭、仅 C1 环境显式启用）**
- **B4 未开放**
- **v0.1.0 发布不受影响**

C1 已关闭；B3 Runtime Gate 默认仍关闭（仅 `text.normalize`，`c1.effect` 仅 C1 环境），B4 未开放。
## 6. 人工复核

- 验收记录：[C1 人工验收记录](C1_ACCEPTANCE.md)
- 验收清单：[C1 人工复核清单](C1_ACCEPTANCE_CHECKLIST.md)
- 未完成独立复核前不得写 `C1 = PASSED`。
