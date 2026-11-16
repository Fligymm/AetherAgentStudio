# C1 解冻与补齐进展（2026-11-16）

**状态：** 用户已授权 **C1 解冻并补齐**。本轮开始以 **IN PROGRESS** 状态推进；**C1 仍不是 PASSED**。  
**范围：** 工具控制面/真实 effect 证据；不进入 B4、不注册第二个生产工具、不改变 A3 发布状态。

## 1. 本轮已完成

### 1.1 完成审计/日志原子提交（部分）

- `ExecutionJournalRepository` 新增：
  - `beginWithAudit(...)`：同一 SQLite 事务内创建 effect intent 与 effect 前 ALLOWED 审计；
  - `commitWithAudit(requestId, result, auditEvent, auditSink)`：同一 SQLite 事务内提交 journal 与完成审计；
  - `failWithAudit(...)`：同一事务内失败 journal 与失败审计。
- `ToolExecutor` 新增 `atomicAudit` 模式：
  - 完成/失败审计与 journal 终态同事务；
  - 审计插入失败时回滚 journal，保留 `intent`，不返回成功；
  - `ToolRuntime` 生产组合根已启用该模式。
- 仍未原子化的窗口：
  - effect 本身是外部操作，无法与 SQLite 事务原子；
  - 因此仍需外部对账/补偿。

### 1.2 真实文件 effect 测试夹具

新增 `tests/c1-effect-closure.test.ts`（测试专用，不注册生产工具）：

- 实际写入临时目录中的文件（非 mock effect）；
- 覆盖：
  1. 真实 effect + journal/audit 原子完成；
  2. 取消在 effect 前发生 → 无文件；
  3. 超时发生在 effect 后 → 文件存在但结果失败，不返回成功；
  4. 关闭/重开数据库模拟“effect 后崩溃”，恢复 `intent`，用真实文件证据对账并关闭；
  5. 完成审计失败 → journal 事务回滚，文件存在但 journal 保持 `intent`；
  6. 两个独立 effect 并发执行，journal 不串扰；
  7. effect 超时后的迟到完成不会变成第二次成功；
  8. 真实子进程写入 effect 后 `process.exit(7)`，父进程恢复 `intent` 并用文件证据对账。
- 这是 **C1 控制面证据**，不是生产工具准入；C1 仍需要真实生产 effect 工具/独立复核等。

## 1.3 Job Object 预分配探针

- helper 新增 `launch()`：`CREATE_SUSPENDED` 创建进程，先分配 Job Object，再 `ResumeThread`；
- 新增真实 `node.exe` 长驻进程测试：预分配、active≥1、terminate 后 active=0；
- 限制：完整 Electron lifecycle runner 仍使用 spawn 后 `assign(pid)`，尚未切换到 `launch()`；因此不能据此关闭“分配前无逃逸”缺口。

## 2. 验证

| 检查 | 结果 |
|---|---|
| `npx vitest run tests/c1-effect-closure.test.ts` | **8/8 通过** |
| `npm run test:unit` | **52 文件 / 978 项通过** |
| Job Object helper | **4/4 通过**（含 launch 预分配） |
| `npm run typecheck` | 退出 0 |
| `npx tsc -p tsconfig.electron.json --noEmit` | 退出 0 |
| `npm run lint` | 退出 0 |

## 3. C1 逐项状态

| 条目 | 本轮 | 状态 |
|---|---|---|
| 异常 thenable | 未新增真实 Main 矩阵 | 部分 |
| 持久审计与 effect 原子性 | effect 前 ALLOWED、完成/失败审计均与 journal 同事务；外部 effect 仍需对账 | **部分（显著增强）** |
| 崩溃恢复与对账 | 真实文件 effect + 关闭/重开 + 文件证据对账测试 | **部分（真实文件证据）** |
| 幂等 | 两个独立 effect 并发执行、journal 不串扰；仍缺 Electron/审批竞态 | 部分（增强） |
| 未注册异步工作 | 测试夹具任务受 registry；生产不可见工作仍未解决 | 部分 |
| 超时/取消 | 真实文件 effect 的取消/超时测试；生产仅 `text.normalize` 同步 | 部分 |
| 停止确认 | Job Object `launch()` 预分配探针通过；完整 Electron lifecycle 仍未切换到 launch，真实并发 2 未做 | 部分（增强） |

## 4. 仍未完成 / C1 不能关闭

1. **生产真实 effect 工具**：本轮是测试专用文件 effect；没有第二生产工具，B3 Runtime Gate 仍关闭。
2. **分配前 Job Object/无 breakaway**：helper 已提供 `launch()` 预分配并有真实进程探针，但完整 Electron lifecycle runner 仍使用 spawn 后 `assign(pid)`。
3. **真实并发 2 完整生命周期**：现有矩阵并发只到 worker 级。
4. **生产显式残留清理**：未新增生产清理实现。
5. **独立复核/人工验收**：未进行。

## 5. 门禁

- **C1 = IN PROGRESS（已解冻，未通过）**
- **A3 = ACCEPTED（per-user NSIS）**
- **B3 Runtime Gate = CLOSED（仅 `text.normalize`）**
- **B4 未开放**
- **v0.1.0 发布不受影响**

下一步需在不扩大 B3 生产工具面的前提下，决定是否：
- 以受控 C1 生产 effect 工具完成真实证据；或
- 继续测试夹具/Job Object/并发矩阵补证；
- 再做独立复核与人工验收。