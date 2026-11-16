# 完整隔离生命周期双实例重叠：1/1 对 PASS

**判定：** 本夹具中的完整隔离生命周期双实例重叠 **PASS**；**不是** C1/A3 验收，也不证明生产多实例安全。
**matrixId：** `w20m-overlap-lifecycle-mwghfijt`
**pairId：** `w20m-ol-mwgh1a5n-1`
**结果：** 1 对（2 个独立隔离构建/Electron 根）在同一 Windows 进程快照中同时存活；两端均正常 `STOPPED`、workspace `MATCHED`、journal `COMPLETE`、数据库存在。

## 1. 快照

| 根 | PID | 创建时间（UTC） | 停止 | workspace | journal | 数据库 |
|---|---|---|---|---|---|---|
| a | 15912 | `2026-11-14T14:04:10.6807470Z` | `STOPPED` | `MATCHED` | `COMPLETE` | 存在 |
| b | 3704 | `2026-11-14T14:09:21.7202960Z` | `STOPPED` | `MATCHED` | `COMPLETE` | 存在 |

- 快照时间：`2026-11-14T14:09:25.269Z`；两 PID 均以 `electron.exe` 出现在**同一次** `captureWindowsProcessSnapshot()` 结果中。
- a 先启动并被 `holdOpen` 保持；b 在 a 保持期间完成自己的隔离构建并启动；两端在 gate 中会合后才继续停止。
- 停止方式是 DevTools page target close（`devtools`），不是强杀；两端退出后被观察为不再存活。
- 每个根独立 `userData`/`sessionData`/数据库/journal；两端均 `workspace MATCHED`，即构建/运行没有改动受保护工作区。

## 2. 构建与时间限制

两个隔离构建由 `buildQueue` **串行**执行：a 建完并启动后，b 才开始准备/构建；因此 b 的 PID 创建时间比 a 晚约 5 分钟。为覆盖“a 保持 + b 串行构建 + b 启动”，gate 超时设为 20 分钟；此前 10 分钟 gate 在 b 就绪前超时，未形成快照。串行构建不削弱“两个 Electron 根同时存活”的快照结论，但意味着重叠窗口不是从构建开始，而是从 b 就绪到 gate 放行之间。

## 3. 不能证明什么

- 只有 **1 对**，不是 10 对重复；不能证明概率性稳定。
- 两个构建串行，不是并行编译；不能证明构建并发安全。
- **未使用 Job Object**：`jobObject=NOT_REQUESTED`；不能替代 Job Object 的进程树/活动计数证据。
- 快照是单次、非原子采样；两个 PID 出现在同一结果只证明采样时刻同时可见，不证明整个运行期间持续重叠。
- 仅 DevTools 正常关闭；不覆盖强杀、崩溃、残留注入、数据库恢复或对账。
- 管理员 + `--no-sandbox` + 低完整性测试根；不覆盖普通用户/安装包。
- 不是 C1/A3 通过依据；人工验收未进行。

## 4. 复现

```text
npm run build
node scripts/isolation/electron-overlap-lifecycle.mjs \
  --repeats=1 --output=docs/evidence/w2-0/w20m-overlap-lifecycle-20261114a
```

脚本：`scripts/isolation/electron-overlap-lifecycle.mjs`（复用 `runLifecycleExperiment`）；原始根保留在临时目录。重跑前需换新 `--output`。

**结论：** 在单机管理员夹具中，两个独立隔离构建的 Electron 根确实在同一进程快照中同时存活，并都完成正常停止/工作区保护/journal 收口；这补上了此前“预构建副本重叠探针”没有完整构建/journal/停止分类的缺口，但受 1 对、串行构建、无 Job Object 和单次快照限制，不能关闭 C1/A3。