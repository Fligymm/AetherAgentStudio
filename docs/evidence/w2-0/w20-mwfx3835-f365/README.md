# W2-0 原始证据归档：`w20-mwfx3835-f365`

**归档日期：** 2026-11-14（Asia/Shanghai）
**来源：** `C:\Users\Administrator\AppData\Local\Temp\aas-w20-mwfx3835-f365`
**生成命令：** `node scripts/isolation/electron-lifecycle-run.mjs`（工作区未提交版本，报告中有完整说明）
**性质：** 单次真实 Windows 生命周期实验的原始证据副本。**不是阶段验收，不解除 C1 门禁，不构成 A3 通过。**

## 实验摘要

| 项 | 观测值 |
|---|---|
| 根进程 | PID `704`，创建时间 `2026-11-14T04:44:11.3403870Z`，`electron.exe` |
| 后代 | PID `3196`、`5992`、`11040`，均为 `electron.exe`，创建时间在根之后 |
| 关闭请求 | Chromium DevTools `/json/close/<page>`，HTTP 200；不是 `taskkill` 强制终止 |
| 根进程退出 | code `0`，signal `null`；observer 分类 `NATURAL_EXIT` |
| 停止证据 | `STOPPED`；关闭后快照中根与 3 个后代的 PID+创建时间均不存在；`remaining=[]` |
| 数据库 | `userData/data/aether.sqlite` 存在，81920 字节，SHA-256 `f86334ec…f391be` |
| 工作区保护 | `MATCHED`；构建前后工作区摘要一致，保护文件摘要一致 |
| 终止请求 | `false`（未使用 `taskkill` 作为主要关闭路径） |

## 文件说明

- `build-manifest.json`：隔离构建清单（输入、输出、配置摘要）；绝对路径指向本次临时根。
- `windows-before.json`：关闭前系统进程快照（PID、父 PID、创建时间、进程名）。
- `windows-after.json`：关闭后约 2 秒的系统进程快照。
- `observer.json`：被动子进程 observer 快照；其 `processTree` 仍为 `UNKNOWN`，停止结论来自独立的系统快照比较，而非 observer 自行放行。
- `lifecycle-summary.json`：脚本汇总；包含根/后代身份、关闭方式、退出码、DB、工作区与限制。
- `workspace-protection.json`：工作区摘要比较结果。
- `database.json`：数据库文件存在性、大小与哈希。
- `runtime-stdout.log` / `runtime-stderr.log`：子进程有界原始输出（stderr 仅含 DevTools 监听地址）。
- `SHA256SUMS`：本目录文件校验和（不含自身）。

## 必须同时阅读的限制

1. **单次实验，不是矩阵。** 未覆盖重复启动、崩溃恢复、并发实例、超时/取消、异常 thenable、审计/副作用原子性、幂等、未注册异步工作等 C1 条目。
2. **测试环境为管理员账户。** Electron 在本机以 Low Mandatory Level 运行，测试根目录被显式降低完整性级别；启动参数包含 `--no-sandbox`。这是实验夹具，不是生产启动授权。
3. **关闭请求通过 DevTools 目标关闭**，不是人工点击窗口关闭；`lifecycle-summary.json` 的 `limitations` 中旧标签 `natural-close-requested-via-wm-close` 是脚本早期措辞，实际关闭方式以 `close.reason=DEVTOOLS_CLOSE_200` 为准。
4. **进程快照非原子。** 结论是“在关闭后的单个快照中未观察到相同 PID+创建时间”，不是 Job Object/handle 级证明；存在查询窗口竞争与 PID 复用区分限制。
5. **原始 `lifecycle-summary.json` 的 `launch.status` 为 `NOT_RUN`。** 这是旧运行器直接复制“启动准备”状态的字段错误；实际 Electron 已启动（见根 PID、DevTools、退出码）。运行器已改为 `LAUNCHED_FIXTURE` 并保留 `preparationStatus=NOT_RUN`，本归档不追溯修改原始 JSON。
6. **外部模块来自仓库拷贝。** 为让真实 Main 解析 `zod`，把仓库 `node_modules/zod` 复制到隔离根；没有经过包管理器解析或签名验证，`EXTERNAL_MODULE_RESOLUTION` 门禁仍未关闭。
7. **工作区保护是摘要比较。** 未恢复、未清理、未证明文件系统级不可写；`projectReadOnly` 仅表示本次前后摘要一致。

## 结论边界

本次证据支持：**在声明的夹具与单次运行内，真实 Main 能初始化 SQLite、创建窗口、响应正常关闭，且根与已观测后代全部退出。**

本次证据不支持：C1 通过、A3 通过、生产打包可用、任意依赖可解析、无沙箱运行、真实用户关闭路径、停止证明可替代 Job Object/handle 证明。

完整判定与后续事项见 [W2-0 报告](../../../W2-0_C1_A3_REPORT.md)。