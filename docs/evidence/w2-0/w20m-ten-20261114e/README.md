# 10 次 / 并发 2 生命周期矩阵（PASS，但并发含义有限）

**判定：** 矩阵本身 `PASS`；**不是** C1/A3 验收，也不证明两个 Electron 根实例同时存活。
**matrixId：** `w20m-mwg9v0f0-jmxj`
**运行时间：** 2026-11-14T10:37:47Z 至 2026-11-14T11:28:08Z（约 50 分 21 秒）
**输出：** `docs/evidence/w2-0/w20m-ten-20261114e`

## 1. 结果

| 项 | 值 |
|---|---|
| repeats | 10 |
| normalRuns / forceRuns | 8 / 2 |
| concurrency（worker 池） | 2 |
| 通过 | 10/10 |
| 正常停止 | 8 × `STOPPED` |
| 强制停止 | 2 × `TERMINATED_ABSENT` |
| Job Object 停止后 | 10 × `EMPTY_AFTER_STOP`，`active=0` |
| journal | 10 × `COMPLETE`，每次 7 个链式事件 |
| workspace | 10 × `MATCHED` |
| 数据库 | 8 × 94208 字节；2 次强制运行均为 4096 字节（强制终止不能当作完整初始化） |

逐 run：

| run | stop | jobObject | journal | workspace |
|---|---|---|---|---|
| r1–r8 | `STOPPED` | `EMPTY_AFTER_STOP` | `COMPLETE` | `MATCHED` |
| r9–r10 | `TERMINATED_ABSENT` | `EMPTY_AFTER_STOP` | `COMPLETE` | `MATCHED` |

## 2. 为什么 PASS，但并发证据有限

前两次 10 次/并发 2 尝试分别因 `JOB_OBJECT_HELPER_TIMEOUT` 失败（`w20m-ten-20261114c` r4、`w20m-ten-20261114d` r2）。根因是并发 Vite 构建占满 CPU 时，PowerShell `Add-Type` 启动 helper 超时。修复方式：

- 将 Job Object helper 启动串行化；
- 将隔离 Vite 构建串行化（Electron 生命周期仍由 2 个 worker 调度）；
- 将 helper 启动上限从 15 s/30 s 提高到 60 s。

因此本矩阵的 `concurrency: 2` 是 **worker 池并发**，不是“两个 Electron 根实例保证同时存活”的证明。检查 run 的 journal 时间戳可见各 run 窗口基本串行；构建被串行化后，启动窗口没有稳定重叠。本目录的 `matrix-summary.json` 生成于该限制文案加入代码之前，limitations 只含 `concurrent-runs-share-one-host`；本 README 与后续矩阵代码补充了 `concurrency-is-worker-level-and-may-not-overlap-due-serialized-builds`。

## 3. 仍然存在的老限制

- Job Object 在 spawn 之后按 PID 分配；不能证明分配前无后代逃逸或 breakaway。
- `ActiveProcesses=0` 是活动计数，不是逐 handle 证明。
- 单机、管理员账户、Low Integrity 测试根、`--no-sandbox`、DevTools/Job Object 关闭、复制 `zod` 依赖。
- 不覆盖数据库损坏生命周期矩阵、子进程残留注入、普通用户、安装包/asar、真实依赖解析。
- 没有人工验收；C1 六项仍非全部完成，A3 未通过。

## 4. 判定

矩阵重复性和停止结果比 3 次矩阵更强，但仍不能关闭 C1/A3。尤其是“并发 2 实例”只到 worker 级，不能宣称已证明两个实例同时运行；不得据此进入 W2-1/B4/Runtime/工具。