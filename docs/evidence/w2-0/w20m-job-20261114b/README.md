# W2-0 生命周期矩阵证据：`w20m-mwg23zan-b5ao`

**归档日期：** 2026-11-14（Asia/Shanghai）
**命令：** `node scripts/isolation/electron-lifecycle-matrix.mjs --repeats=3 --concurrency=1 --force-runs=1`
**性质：** 3 次真实 Windows 生命周期实验（2 次正常关闭 + 1 次 Job Object 强制终止）的矩阵证据副本。**不是 C1/A3 验收，不解除门禁。**

## 矩阵结果

| run | 模式 | 停止分类 | Job Object | journal | 工作区 | 数据库 |
|---|---|---|---|---|---|---|
| `w20m-mwg23zan-b5ao-r1` | normal / DevTools close | `STOPPED` | `EMPTY_AFTER_STOP` | `COMPLETE` | `MATCHED` | 81920 B |
| `w20m-mwg23zan-b5ao-r2` | normal / DevTools close | `STOPPED` | `EMPTY_AFTER_STOP` | `COMPLETE` | `MATCHED` | 81920 B |
| `w20m-mwg23zan-b5ao-r3` | force / Job Object terminate | `TERMINATED_ABSENT` | `EMPTY_AFTER_STOP` | `COMPLETE` | `MATCHED` | 4096 B |

三次运行均满足：Job Object 分配后 `active=1`，停止后 `active=0`；根与 3 个已观测后代 PID+创建时间均消失；journal 完整；工作区摘要前后一致。r3 是强制终止的异常路径，数据库只有 4096 字节，不能作为正常初始化证据。

## 关于一次矩阵判定修正

首次矩阵运行结束时的聚合判定为 `FAIL`，失败项是强制运行的 `root-exit`：旧判定要求所有运行 `exit.code===0`，但 Job Object `TerminateJobObject` 返回退出码 `1` 是预期行为。修正后重新评估了**同一批实际运行证据**：

- 原判定与原始汇总保留在 `matrix-summary.previous.json`、`matrix-evidence.previous.json`；
- 新判定为 `PASS`，`previousStatus=FAIL`、`reevaluatedAt` 记录在 `matrix-summary.json` / `matrix-evidence.json`；
- 没有重跑、没有改写单次运行的 `lifecycle-summary.json` 或原始进程/日志证据。

r3 的 `close.reason` 仍是旧标签 `EARLY_EXIT`；这是强制路径在修复前未写入 `FORCED_TERMINATION` 的显示缺陷，`terminationRequested=true`、`termination.method` 与 Job Object 证据才表示实际强制终止。后续运行已改为 `FORCED_TERMINATION`。

## 文件结构

```
matrix-summary.json                 当前聚合判定（PASS），含每次运行判定
matrix-summary.previous.json        首次聚合判定（FAIL），审计保留
matrix-evidence.json                当前聚合 + 证据索引
matrix-evidence.previous.json       首次聚合 + 原始临时根索引
SHA256SUMS                          本目录所有文件校验和（不含自身）
run-1/ .. run-3/                    每次运行的原始证据副本
  build-manifest.json               隔离构建清单
  windows-before.json               停止前进程快照
  windows-after.json                停止后约 2 秒进程快照
  observer.json                     被动 observer
  lifecycle-summary.json            运行汇总（含 jobObject / stop / journal 元数据）
  database.json                     数据库大小与哈希
  workspace-protection.json         工作区摘要比较
  job-object-helper.ps1             实际 Job Object 监督器脚本
  lifecycle-journal/                8 对 chained 事件
  runtime-stdout.log / stderr.log   有界原始输出
```

## 必须保留的限制

1. **矩阵不是 C1/A3 验收。** 仅 3 次运行，未覆盖 10 次重复、并发 2 实例、超时/强杀混合矩阵、数据库损坏恢复、子进程残留注入。
2. **环境为管理员账户、Low Integrity 测试根、`--no-sandbox`。** 不是生产启动授权。
3. **Job Object 分配在 spawn 之后。** 不能证明分配前没有后代逃逸；也不能排除 breakaway。
4. **Job Object `ActiveProcesses=0` 是活动进程计数，不是逐个进程 handle 的终止证明。**
5. **进程快照非原子。** `windows-after.json` 是单时刻查询；PID 复用已按创建时间过滤，但查询窗口仍有限。
6. **r3 强制终止提前结束**，数据库仅 4096 字节，不能代表正常关闭路径。
7. **worktree/依赖**：外部 `zod` 仍是从仓库复制，非包管理器解析或签名验证。
8. **矩阵判定修正**基于同一批实际证据重评估，原始判定保留；这不是新的运行结果，也不能替代重新执行矩阵。

## 结论

本次证据支持：在同一台 Windows 管理员主机、同一夹具下，2 次正常 DevTools 关闭与 1 次 Job Object 强制终止均使 job 活动进程计数归零、根/后代身份消失、journal 完整、工作区未变。

本次证据不支持：C1 通过、A3 通过、生产环境安全、真实普通用户关闭、生产审计/副作用原子性、生产幂等/取消/超时、10 次重复或并发矩阵、数据库损坏恢复。

完整判定见 [W2-0 报告](../../../W2-0_C1_A3_REPORT.md) 与 [C1 控制面](../../../C1_CONTROL_PLANE.md)。