# W2-0 C1/A3 生命周期收口计划

**版本：** 1.0
**日期：** 2026-11-14（Asia/Shanghai）
**状态：** 已执行，结论见 [W2-0 报告](W2-0_C1_A3_REPORT.md)；2026-11-14 后续 10 次/并发 2 矩阵先因 `JOB_OBJECT_HELPER_TIMEOUT` 失败（[第一次](evidence/w2-0/w20m-ten-20261114c/README.md)、[第二次](evidence/w2-0/w20m-ten-20261114d/README.md)），修复后最终 **10/10 PASS**（[证据](evidence/w2-0/w20m-ten-20261114e/README.md)），但并发只到 worker 级；**C1 仍为 FAIL，A3 未通过验收**。
**授权边界：** 用户已明确授权在声明范围内进行隔离构建、真实 Main 启停与原始证据留存；本计划不授权进入 B4/Runtime、工具装配、生产打包或合并。

---

## 1. 目标与非目标

### 1.1 目标

在**项目外**的隔离根中完成一次可复核的真实 Windows 生命周期实验，补齐以下证据：

1. 真实 Main 进程身份：PID + 操作系统创建时间，而非仅 PID 或脚本自报。
2. 后代观测：通过系统进程快照建立父子链，区分根进程、后代与其他进程。
3. 停止证据：正常关闭请求后，根与已观测后代的相同身份全部消失；强制终止不得冒充自然停止。
4. 工作区保护：构建/运行前后项目工作区摘要与保护文件摘要一致。
5. 原始证据留存：进程快照、observer、退出码、数据库文件、工作区摘要、构建清单。
6. 结论允许为 FAIL：明确哪些 C1 条目仍未覆盖，不以单次实验替代阶段验收。

### 1.2 非目标

- 不证明任意 npm 依赖可从隔离根解析；本次仅复制 `zod` 作为夹具。
- 不证明无沙箱、普通用户、真实桌面点击关闭、安装器/asar/签名可用。
- 不覆盖 C1 的 thenable、持久审计/副作用原子性、崩溃恢复/对账、幂等、未注册异步工作、超时/取消、Job Object/handle 级停止证明。
- 不修改生产启动参数、不把 `--no-sandbox` 或低完整性夹具写入产品路径。
- 不合并 `main`、不发布、不进入 W2-1。

---

## 2. 执行环境与前置

| 项 | 要求 |
|---|---|
| 平台 | Windows 10/11，NTFS，固定磁盘；隔离根不得位于项目仓库内 |
| Node/Electron | 项目锁定的 Node 24 / Electron（`node_modules/electron/dist/electron.exe`） |
| 构建 | `prepareIsolationBuild` + `executeIsolationBuild`，生产模式，隔离根外置 |
| 项目工作区 | 运行期间禁止编辑、格式化、提交、切换分支；隔离套件与实验不得并行 |
| 账户 | 当前为管理员账户；已知 Electron 在此环境以 Low Mandatory Level 启动 |
| 启动夹具 | `--no-sandbox`、临时降低测试根完整性级别、复制 `zod`；三者均须记录为限制 |
| 关闭夹具 | Chromium DevTools 临时端口 + `GET /json/close/<page>`；不得用 `taskkill` 作为自然停止路径 |
| 超时 | 窗口/DevTools 30 s；正常退出 20 s；强制清理 15 s；进程查询 15 s |

### 2.1 允许的副作用

- 在项目外临时根创建构建输出、`userData`、`sessionData`、`rawEvidence`、`node_modules/zod` 副本。
- 启动并关闭一个由本实验拥有的 Electron 进程树。
- 对**仅该临时根**执行 `icacls /setintegritylevel`；不修改项目目录 ACL。
- 若正常关闭超时，对该进程树执行 `taskkill /T /F` 清理，并在证据中标记 `terminationRequested=true`，该次不得计为自然停止。

### 2.2 明确禁止

- 对项目目录、用户主目录、系统目录执行进程终止、ACL 修改、删除或覆盖。
- 使用脚本返回值、observer 自报或 DevTools 标记替代系统快照比较。
- 在失败后清理现场；失败目录必须保留。
- 把本次临时根路径、PID 或端口写入产品配置。

---

## 3. 执行步骤

### P0 基线

1. 记录分支、HEAD、`git status`、未跟踪文件。
2. 计算工作区快照与 `PAGE_SECURITY.diff` 摘要。
3. 确认无遗留的本实验 Electron 进程与端口。

### P1 隔离构建

1. 使用 `workspaceSnapshot` 生成 baseline，创建项目外根。
2. `prepareIsolationBuild` 校验根不与仓库重叠、无重解析点、baseline 未被改动。
3. `executeIsolationBuild` 生成 Main/Renderer/Preload；记录 manifest 摘要。
4. 绑定输出与 Electron 可执行文件；拒绝绑定后变化。
5. 复制 `zod` 到 `<root>/node_modules` 并记录文件数、字节数、package.json 哈希；`packageManagerResolved=false`。

### P2 启动与观测

1. 构造 `aas-electron-isolation/1` 配置，显式指定 Main/Renderer/Preload、`userData`、`sessionData`。
2. 以受限环境启动：仅 `SystemRoot`、`WINDIR`、`TEMP`、`TMP`（TEMP/TMP 指向隔离 `userData`）与 `AAS_ELECTRON_ISOLATION`；不继承 `ELECTRON_RUN_AS_NODE` 等运行时开关。
3. 等待 DevTools 端口文件（写在 `sessionData/DevToolsActivePort`），确认页面 target 为 `file:`。
4. 关闭前抓取系统进程快照；根必须存在，按 `parentPid` 建立后代集合。
5. 记录根/后代的 `pid + creationTime + name`；创建时间不可用则结论为 `UNKNOWN`。

### P3 关闭与停止证据

1. 通过 DevTools 关闭页面 target；记录 HTTP 状态。
2. 等待子进程 `exit`；必须在超时前收到 code/signal。
3. 关闭后约 2 s 再抓取系统快照。
4. 仅当“根与所有已观测后代”的 `pid + creationTime` 均不再出现，且未发出强制终止，才分类为 `STOPPED`。
5. 若超时：`taskkill /T /F` 清理，分类为 `TERMINATED_ABSENT` 或 `ROOT_REMAINS`，不得称为自然停止。

### P4 运行结果与工作区

1. 检查 `userData/data/aether.sqlite` 存在、大小与 SHA-256；不读取业务内容。
2. 重新计算工作区摘要与保护文件摘要，调用 `evaluateWorkspaceProtection`。
3. 记录偏差原因；本次不自动恢复、不清理。

### P5 证据归档

写入隔离根 `rawEvidence/`：

- `windows-before.json`、`windows-after.json`
- `observer.json`（保留 `processTree=UNKNOWN`）
- `lifecycle-summary.json`
- `workspace-protection.json`
- `database.json`
- `runtime-stdout.log`、`runtime-stderr.log`（有界）
- 构建 `reports/manifest.json`

可复核副本归档到 `docs/evidence/w2-0/<runId>/`，附带 `SHA256SUMS` 与限制说明。原始隔离根不删除。

---

## 4. 判定标准

### 4.1 单次生命周期证据通过（仅限夹具）

同时满足：

- 根与至少一个后代在关闭前被系统快照观测，身份包含创建时间；
- 关闭请求为正常关闭，未发出强制终止；
- 子进程退出 code=0、signal=null，observer 无 `insufficient`；
- 关闭后快照中根与全部已观测后代的相同身份均不存在；
- 数据库文件存在且可哈希；
- 工作区摘要与保护文件摘要均 `MATCHED`。

任一不满足：记录具体分类（`ROOT_REMAINS`、`DESCENDANTS_REMAIN`、`UNKNOWN`、`TERMINATED_ABSENT`、`ROOT_NOT_OBSERVED_BEFORE_STOP` 等），**不得升级为通过**。

### 4.2 C1 / A3 总判定

即使单次证据通过，以下仍使 **C1 = FAIL、A3 未通过**：

- C1 的 7 个条目未覆盖或未实现（thenable、审计/副作用原子性、崩溃恢复/对账、幂等、未注册异步工作、超时/取消、停止确认）；
- 仅单次运行，无重复/并发/异常矩阵；
- 依赖手工复制、`--no-sandbox`、降低完整性级别、DevTools 关闭；
- 无 Job Object/handle 级停止证明；
- 无安装包/asar/普通用户环境验证；
- 无人工作为验收人签署。

---

## 5. 失败处理与保留

- 任何阶段失败：保留根目录、manifest、已写证据与日志；不重跑覆盖。
- 进程清理只针对本次根拥有的 PID 树；记录 `taskkill` 输出或退出码。
- 进程查询失败：结论 `UNKNOWN`，不得用 observer 分类补位。
- 工作区摘要变化：记录差异文件；不自动回滚。
- 证据复制失败：报告原始路径，不以口头描述替代。

---

## 6. 交付物

1. 本计划。
2. `scripts/isolation/electron-windows-process-observer.mjs` 与单元测试。
3. `scripts/isolation/electron-lifecycle-run.mjs` 实验运行器。
4. 单次实验原始证据与可复核副本。
5. `docs/W2-0_C1_A3_REPORT.md`，包含逐项判定、限制与后续。
6. 开发台账/状态文件中的事实更新；**不**把 C1/A3 标为通过。

---

## 7. 追加执行（2026-11-14，未改变判定）

本计划第 4.2 节的“仅单次、无 Job Object、无矩阵”描述的是计划首次执行时的事实。后续已追加：

- Job Object 单次运行 `w20-mwg18lbb-8ylr`：根 PID 17644 + 3 个后代，停止前后 `ActiveProcesses` 1→0，`STOPPED`；
- 3 次矩阵 `w20m-mwg23zan-b5ao`：2 次正常 `STOPPED` + 1 次强制 `TERMINATED_ABSENT`，均 `EMPTY_AFTER_STOP` / journal `COMPLETE` / 工作区 `MATCHED`；
- 过程缺陷：矩阵首次把强制退出码 1 误判为失败，修正后以同一批实际证据重评估为 PASS，原 FAIL 保存在 `.previous.json`；未重跑、未改写单次原始证据。

这些追加把“停止证据”从单次快照提升到 Job Object 活动计数 + 3 次矩阵，但 **C1 仍 FAIL、A3 仍不通过**：Job Object 分配在 spawn 后、无 breakaway 证明、矩阵仅 3 次且为单机管理员/Low Integrity、生产 `ToolExecutor` 未接入、无普通用户/安装包/人工验收。证据见 `docs/evidence/w2-0/w20-mwg18lbb-8ylr/`、`docs/evidence/w2-0/w20m-job-20261114b/`。