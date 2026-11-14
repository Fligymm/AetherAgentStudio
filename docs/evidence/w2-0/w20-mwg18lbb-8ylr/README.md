# W2-0 原始证据归档：`w20-mwg18lbb-8ylr`（Job Object）

**归档日期：** 2026-11-14（Asia/Shanghai）
**来源：** `C:\Users\Administrator\AppData\Local\Temp\aas-w20-mwg18lbb-8ylr`
**生成命令：** `node scripts/isolation/electron-lifecycle-run.mjs`
**性质：** 单次真实 Windows 生命周期实验的原始证据副本，附加 Job Object 活动进程计数与 C1 journal。不是阶段验收，不解除 C1 门禁，不构成 A3 通过。

## 实验摘要

| 项 | 观测值 |
|---|---|
| 根进程 | PID `17644`，创建时间 `2026-11-14T06:41:15.8370340Z`，`electron.exe` |
| 后代 | PID `7616`、`18760`、`18836`，均为 `electron.exe`，创建时间在根之后 |
| Job Object | 创建/持有成功；根进程分配后 `active=1`；关闭并等待后 `active=0`；`verdict=EMPTY_AFTER_STOP` |
| 关闭请求 | Chromium DevTools `/json/close/<page>`，HTTP 200 |
| 根进程退出 | code `0`，signal `null`；observer 分类 `NATURAL_EXIT` |
| 停止证据 | `STOPPED`；根与 3 个后代的 PID+创建时间均不存在；`remaining=[]`；`terminationRequested=false` |
| 数据库 | `userData/data/aether.sqlite` 存在，81920 字节，SHA-256 `f508893f...e902` |
| 工作区保护 | `MATCHED`；构建前后工作区摘要一致，保护文件摘要一致 |
| 生命周期 journal | `COMPLETE`；8 个 chained 事件：created、spawn intent/commit、job-assign intent/commit、stop intent/commit、completed |

## Job Object 证据说明了什么

`job-object-helper.ps1` 在目标进程启动前创建 Job Object，并设置 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`；根进程启动后通过 PID 分配。关闭前查询 `ActiveProcesses=1`，等待根退出后再查询为 `0`。这比单纯快照多了**句柄级活动进程计数**，并在失败清理时可按 job 终止整组进程。

它仍**不**证明：

- 分配发生在 spawn 之后，若目标在分配前已创建后代，后代可能逃逸；
- 进程可显式 breakaway；
- `ActiveProcesses=0` 不是逐个进程 handle 的终止证明；
- 本次只有一次正常运行，没有重复/并发/异常矩阵，也不是 C1/A3 验收。

## 文件说明

- `build-manifest.json`：隔离构建清单；绝对路径指向本次临时根。
- `windows-before.json`：关闭前系统进程快照（PID、父 PID、创建时间、名称）。
- `windows-after.json`：关闭后约 2 秒的系统进程快照。
- `observer.json`：被动子进程 observer；`processTree` 仍为 `UNKNOWN`。
- `lifecycle-summary.json`：脚本汇总；包含 `jobObject`、停止分类、退出码、DB、工作区、journal 元数据与限制。
- `workspace-protection.json`：工作区摘要比较结果。
- `database.json`：数据库存在性、大小与哈希。
- `runtime-stdout.log` / `runtime-stderr.log`：有界原始输出。
- `job-object-helper.ps1`：本次实际运行的 PowerShell Job Object 监督器脚本。
- `lifecycle-journal/`：8 对 `.json`/`.pending` 事件。
- `SHA256SUMS`：目录内文件校验和（不含自身与 README）。

## 限制

1. **单次运行，不是矩阵。** 尚未覆盖重复启动、并发实例、强制终止矩阵、数据库损坏恢复。
2. **管理员 + Low Integrity 测试根 + `--no-sandbox`。** 这是实验夹具，不是生产启动授权。
3. **DevTools target close 不是人工点击窗口关闭。**
4. **Job Object 分配在 spawn 之后**，不能证明分配前没有后代逃逸；也不排除 breakaway。
5. **进程快照非原子**，`windows-after.json` 是单时刻查询；PID 复用已按创建时间过滤，但仍有限制。
6. **journal 是 durable evidence，不是原子提交**；effect 后崩溃只会报告未闭合 intent。
7. **外部 `zod` 是仓库拷贝**，不是包管理器解析或签名验证。

## 结论边界

本次证据支持：在声明的单次夹具内，真实 Main 能初始化 SQLite、创建窗口、响应正常关闭；根与已观测后代退出；Job Object 活动进程计数归零；spawn/stop/journal 完整。

本次证据不支持：C1 通过、A3 通过、生产打包可用、任意依赖可解析、无沙箱运行、真实用户关闭路径、生产工具审计/效果原子性、取消/超时闭环或并发安全。

完整判定见 [W2-0 报告](../../../W2-0_C1_A3_REPORT.md)。