# W2-0 C1/A3 生命周期收口报告

> **2026-11-15 后记：** 用户已人工验收通过 A3（per-user NSIS 安装形态），A3 记为 **ACCEPTED**；本报告以下“A3 未通过”文字保留为当时实验状态，C1 仍 **FAIL（冻结）**。

**日期：** 2026-11-14（Asia/Shanghai）
**范围：** 真实 Windows 进程身份、后代观测、停止证据、工作区保护；2 次单次 + 3 次矩阵真实 Main 生命周期实验。
**执行基线：** `codex/b3-acceptance-record`，`cd3e93e`，基于 `main` `632db8b`；本轮在 `codex/w2-0-c1-a3` 上继续。
**交付状态：** W2-0 代码、测试、文档与证据已本地提交（见 `git log`），未推送、未创建 PR、未合并。
**证据根（第一次）：** `C:\Users\Administrator\AppData\Local\Temp\aas-w20-mwfx3835-f365`
**证据副本（第一次）：** [docs/evidence/w2-0/w20-mwfx3835-f365](evidence/w2-0/w20-mwfx3835-f365/README.md)
**证据根（第二次，含 journal）：** `C:\Users\Administrator\AppData\Local\Temp\aas-w20-mwg01w1q-dob3`
**证据副本（第二次）：** [docs/evidence/w2-0/w20-mwg01w1q-dob3](evidence/w2-0/w20-mwg01w1q-dob3/README.md)
**证据根（Job Object 单次）：** `C:\Users\Administrator\AppData\Local\Temp\aas-w20-mwg18lbb-8ylr`
**证据副本（Job Object 单次）：** [docs/evidence/w2-0/w20-mwg18lbb-8ylr](evidence/w2-0/w20-mwg18lbb-8ylr/README.md)
**证据副本（3 次矩阵）：** [docs/evidence/w2-0/w20m-job-20261114b](evidence/w2-0/w20m-job-20261114b/README.md)
**控制面记录：** [C1 控制面补齐记录](C1_CONTROL_PLANE.md)

---

## 1. 最终判定

| 项 | 判定 | 理由 |
|---|---|---|
| 单次真实生命周期证据 | **PASS（仅限夹具）** | 第一、第二、Job Object 单次运行均取得根/后代身份；正常关闭后全部消失；DB 初始化；工作区摘要一致；journal 完整；Job Object 活动进程归零 |
| **C1** | **FAIL（不变，控制面与 Main 装配部分补齐）** | 新增 journal/幂等/恢复/超时取消/registry/thenable 控制面与测试，新增 Job Object、3 次矩阵、10 次/并发 2 矩阵（10/10 PASS）、Job Object 残留注入 10/10、数据库层损坏矩阵 10/10、Electron 启动数据库损坏矩阵 10/10、双实例重叠探针 10/10 对，并把 `ToolRuntime` 接入真实 Main/IPC（默认空注册表、零权限、默认拒绝、启动 open-intent 只报告）；P2-1 单工具例外注册 `text.normalize`；P2-2 便携 ASAR/数据行为；生产审计/effect 原子性、Runtime 取消、完整生命周期双实例、系统安装器/签名/真实用户、第二工具/真实 UI 调用仍未闭合 |
| **A3（真实生命周期验收）** | **ACCEPTED（用户人工验收；per-user NSIS）** | 用户 2026-11-15 人工验收通过；Win11 VM 标准用户完成未签名 NSIS 每用户安装（74 文件）、中文 UI、`0.1.0→0.1.1` 升级、卸载、重装、数据保留；Program Files/快捷方式/ACL 作为后续强化项；**C1 仍 FAIL（冻结）** |
| B4/Runtime/工具 | **未进入** | C1 门禁未解除；遵守任务书 |

> 结论：实验证明“在声明夹具内真实 Main 可以启动、初始化 SQLite、响应正常关闭，且已观测进程树全部退出；Job Object 活动进程计数归零”；强制运行只证明 handle 级 job 终止路径可执行。**不能**证明 C1/A3 通过，也不能据此进入 W2-1。第 9 节补充了 10 次/并发 2 矩阵、Job Object 残留注入、数据库层损坏矩阵与双实例重叠探针；它们的边界仍有限，判定不变。

---

## 2. 实际执行

### 2.1 运行参数

| 项 | 值 |
|---|---|
| runId | `w20-mwfx3835-f365` |
| 根进程 | PID `704`，创建时间 `2026-11-14T04:44:11.3403870Z`，`electron.exe` |
| 后代 | PID `3196` / `5992` / `11040`，均为 `electron.exe`，创建时间为 `04:44:11.48–51Z` |
| 启动参数 | `--no-sandbox --remote-debugging-port=0 <root>/main/electron/main/main.js` |
| 关闭 | DevTools `GET /json/close/<page>` → HTTP 200，target 类型 `page`，URL 为 `file:` |
| 退出 | code `0`，signal `null`；observer `NATURAL_EXIT`，`insufficient=false` |
| 停止证据 | `STOPPED`；关闭后快照中上述 4 个 `pid+creationTime` 均不存在；`remaining=[]` |
| 强制终止 | 未使用（`terminationRequested=false`） |
| 数据库 | `userData/data/aether.sqlite`，81920 字节，SHA-256 `f86334ec537947cf003355efe298f24da1e6178de997d4bf5bee44e544f391be` |
| 工作区 | `MATCHED`；baseline/current 摘要均为 `0d89734e…b9333`；保护文件摘要一致 |
| 构建清单摘要 | `f23707de5cb31fef478e2d320e6cb905a0ad38c75da24fc96fe961a58530d301` |
| 可执行文件 | 247184896 字节，SHA-256 `c99a56d6…f1b5` |

> 归档的原始 `lifecycle-summary.json` 中 `launch.status` 仍为旧运行器写入的 `NOT_RUN`；实际已启动（根 PID/DevTools/退出码均可核验）。运行器已修正为 `LAUNCHED_FIXTURE` 并保留 `preparationStatus`，原始证据不追溯改写。

### 2.2 关键时间线

| 时间（UTC） | 事件 |
|---|---|
| 04:40:16 | 工作区基线完成 |
| 04:41:23 | 隔离构建准备完成 |
| 04:42:34 | 构建执行完成 |
| 04:42:57 | 输出绑定完成 |
| 04:42:58 | Electron 可执行绑定、`zod` 复制完成 |
| 04:43:46 | 进程描述准备完成（含两次输入重校验） |
| 04:44:10 | 测试根完整性级别调整完成 |
| 04:44:11 | Electron 根进程启动 |
| 04:44:14 | 3 秒观察窗内未提前退出 |
| 04:44:14 | DevTools 端口文件出现（54308） |
| 04:44:15 | 关闭 target，HTTP 200 |
| 04:44:15 | 根进程退出 code 0 |
| 04:44:20 | 关闭后快照、工作区、DB、证据写入完成 |

### 2.3 进程树核验

关闭前快照：

| PID | 父 PID | 创建时间 | 名称 |
|---|---|---|---|
| 704 | 6904（Node 运行器） | `2026-11-14T04:44:11.3403870Z` | electron.exe |
| 3196 | 704 | `2026-11-14T04:44:11.5100860Z` | electron.exe |
| 5992 | 704 | `2026-11-14T04:44:11.4818540Z` | electron.exe |
| 11040 | 704 | `2026-11-14T04:44:11.4870300Z` | electron.exe |

关闭后快照按相同 `pid+creationTime` 检索，匹配数 **0**。这避免了把“PID 复用后的新进程”误判为旧进程仍存活，也避免了仅凭 observer 的 `exit` 事件宣称整棵树停止。

---

## 3. 本次新增/修复

### 3.1 新模块

| 文件 | 作用 |
|---|---|
| `scripts/isolation/electron-windows-process-observer.mjs` | PowerShell CIM 快照解析、父子链、`pid+creationTime` 身份、停止分类；可注入查询，测试不触碰真实进程 |
| `scripts/isolation/electron-windows-process-observer.test.mjs` | 8 项纯测试：解析、重复 PID、祖先缺失、环、后代、PID 复用、终止/未观测退出、`UNKNOWN` |
| `scripts/isolation/electron-lifecycle-run.mjs` | 单次实验运行器：隔离构建 → 依赖夹具 → 启动 → 快照 → DevTools 关闭 → 停止/工作区/DB 证据；失败时清理自有进程树并保留现场 |

### 3.2 Vite 8 兼容修复（真实构建暴露）

W0 已升级 Vite 8，但隔离构建此前从未真实执行；本次连续暴露并修复 4 个问题：

1. **`envDir` 行为变化**：`envFile:false` 被 Vite 8 解析为 `envDir:false`，旧断言要求 `envDir===root`，导致 `VITE_RESOLVED_CONFIGURATION_ESCAPE`。改为显式 `envDir:false`，断言接受“禁用 env 或限制在隔离根”二者之一，并新增逃逸拒绝测试。
2. **配置对象的 alias getter**：Vite 8 的 `rollupOptions` 是 `rolldownOptions` 的 getter，证据规范化拒绝所有 accessor。仅允许该精确别名；任意 accessor 仍拒绝。
3. **内部类实例**：Vite 8 插件为 `BuiltinPlugin` 类实例，旧逻辑拒绝非普通对象。现在记录构造函数名并只遍历自有数据属性；getter 仍拒绝。
4. **构建后配置自变异**：Vite 8 在构建后把插件 hook 元数据变成 accessor，导致“构建后重新规范化 resolved config”必然失败。改为在**构建前**保存 `resolvedVite` 快照，构建后只用快照重算证据；新增测试证明快照稳定、无快照时会拒绝。

### 3.3 运行器环境适配（均记录为限制）

- DSH 环境全局设置 `ELECTRON_RUN_AS_NODE=1`；运行器使用受限环境白名单启动，未继承该变量，否则 Electron 会按 Node 执行、`electron` 导入失败。
- 本机 Electron 以 **Low Mandatory Level** 运行，无法写普通临时目录。对**仅测试根**执行 `icacls /setintegritylevel (OI)(CI)Low /T`，否则 `userData`/`sessionData` 写入被拒。
- 管理员账户下不带 `--no-sandbox` 时 Electron 在 Main 前退出（`0x80000003`）；实验中显式加入 `--no-sandbox`。
- 真实 Main 仅外部依赖 `zod`；将仓库 `node_modules/zod`（840 文件，6148944 字节）复制到隔离根。`packageManagerResolved=false`，不构成依赖解析门禁通过。
- 窗口关闭通过 DevTools target close，避免依赖 `MainWindowHandle`（Electron 主进程常为 0）和 `taskkill`。`lifecycle-summary.json` 中 `natural-close-requested-via-wm-close` 是脚本早期标签，实际以 `close.reason=DEVTOOLS_CLOSE_200` 为准，归档说明已标注。

---

## 4. C1 逐项判定

| C1 条目 | 本次证据 | 判定 |
|---|---|---|
| 异常 thenable | 控制面 `settleThenable`/`withDeadline` 分类；`ToolExecutor` 审计确认矩阵新增 `thenable-never`/getter-throw/call-throw，三阶段各覆盖 | **部分实现；真实 Electron Main 矩阵未做** |
| 持久审计与副作用原子性 | `lifecycle-journal` 的 intent→effect→commit；第二次 W2-0 spawn/stop journal；Main `ToolRuntime` 已装配真实 audit/journal | **部分实现；生产审计/effect 原子提交与补偿未做** |
| 崩溃恢复与对账 | `recoverJournal`/`reconcileOpenEffect`；崩溃窗口测试；Main 启动只报告 open intent、不重放 | **部分实现；自动 OS 对账/真实崩溃注入/对账 UI 未做** |
| 幂等 | `runEffectOnce` key/重放/未知结果测试；生产类 journal 已接入 Main `ToolRuntime`，P2-1 `text.normalize` 已验证 committed replay | **部分实现；仅一个无副作用工具；并发审批竞态未闭合** |
| 未注册异步工作 | `AsyncWorkRegistry` seal/拒绝/drain/timeout；既有同步副作用 Probe | **部分实现；生产路径无法检测绕过 registry 的工作** |
| 超时/取消 | `withDeadline`/registry；W2-0 外层退出/终止超时；`ToolExecutor` 支持协作 signal/timeout；P0-2 已接 Main IPC | **部分实现；生产仅一个 sync 纯函数，真实 effect 取消/超时未验证** |
| 停止确认 | 2 次单次 + 3 次矩阵 + 10 次/并发 2 矩阵 + Job Object 残留注入 10 次 + 数据库层损坏 10 次 + Electron 启动数据库损坏 10 次 + 双实例重叠 10 对 + 完整生命周期双实例 1 对；Job Object 活动进程 1→0；journal `COMPLETE` | **部分实现；Job Object 分配在 spawn 后，无 breakaway 证明；并发矩阵仅 worker 级、预构建重叠探针无 Job/journal、完整生命周期仅 1 对且串行/无 Job；残留注入仅在 Job Object 层、数据库矩阵为预构建副本** |

补充缺口：

- Job Object 分配在 spawn 后；不能证明分配前无后代逃逸或 breakaway；`ActiveProcesses=0` 不是逐 handle 证明。
- 矩阵已有 3 次与 10 次/并发 2 的 PASS，但并发是 worker 级、run 窗口未稳定重叠；Job Object 残留注入已 10/10，但不在 Electron 生命周期内；数据库层/Electron 启动数据库损坏矩阵 10/10 但分别是非 Electron/预构建副本；完整生命周期双实例 1/1 但仅 1 对、构建串行、无 Job。
- 无普通用户、无沙箱、真实桌面关闭路径。
- 无安装包/asar 内路径与依赖解析验证。
- 隔离实验 `lifecycle-journal` 模块仍不是生产 `ToolExecutor` 类；生产类 journal 已接入 Main `ToolRuntime`，但注册表为空，不得把模块测试当作 C1 关闭。

---

## 5. A3 验收锚点对照

| 锚点 | 状态 |
|---|---|
| 独立 Windows 进程身份 | 单次取得 PID+创建时间；**未产品化** |
| 后代观测 | 单次由系统快照建立父子链；**未产品化** |
| 原始证据留存 | 已归档本次原始 JSON/日志；**仅单次** |
| 停止证据 | 正常关闭后全部身份消失；**非 Job/handle 级** |
| 工作区保护 | 前后摘要一致；**仅比较，无不可写证明** |
| 重复/异常场景 | 10 次矩阵 + 2 次强制通过；Job Object 残留注入 10/10；数据库层损坏矩阵 10/10；双实例重叠探针 10/10 对；**完整生命周期内的重叠/停止分类、Electron 内残留、Electron 启动的 DB 损坏未做** |
| 普通用户/安装包 | **部分**：P1-1 标准用户临时账户；A3/Phase 7 未签名 NSIS 每用户安装；Program Files/快捷方式/人工验收未做 |
| 人工验收 | **未进行** |

**A3 = 未通过。**

---

## 6. 验证

| 检查 | 结果 |
|---|---|
| `node --test scripts/isolation/electron-windows-process-observer.test.mjs` | **9/9 通过**（含 PID 复用过滤） |
| `node --test scripts/isolation/build-entry.test.mjs` | 15/15 通过（含新增 env 逃逸测试） |
| `node --test --test-name-pattern="Vite 8 alias" scripts/isolation/f2.test.mjs` | 1/1 通过 |
| `node --test scripts/isolation/lifecycle-journal.test.mjs` | **9/9 通过**（journal/恢复/幂等/超时取消/registry/thenable） |
| `node --test scripts/isolation/electron-windows-job-object.test.mjs` | **2/2 通过**（协议 + 真实进程分配/终止） |
| `node --test scripts/isolation/electron-lifecycle-matrix.test.mjs` | **4/4 通过**（判定、失败保留、复制、重评估） |
| `npx vitest run tests/tool-executor.test.ts` | **79/79 通过**（含新增 3 类 thenable × 3 阶段） |
| `npm run test:unit` | **39 文件 / 890 项通过** |
| `npm run test:isolation` | **187/187 通过**，0 失败/跳过，约 333.0 s |
| `npm run typecheck` | 退出 0 |
| `npm run lint` | 退出 0 |
| `npm run build` | 退出 0（Vite 原生 config 加载提示为既有非阻断告警） |
| 真实生命周期 | 2 次单次（`w20-mwg01w1q-dob3`、`w20-mwg18lbb-8ylr`）+ 3 次矩阵；失败现场保留，未清理 |

> 首次完整隔离运行曾为 170/171：fixture 的 resolved config 缺少 `base`/`plugins`/`resolve`/`css`，新增的构建前快照逻辑正确拒绝；补齐 fixture 后 171/171。生产校验未被放宽。后续新增 journal/Job Object/矩阵测试，隔离基线变为 187/187。

> 早期失败运行（如 `aas-w20-mwfd729i-a3pr`、`aas-w20-mwfdd6uv-epu5`、`aas-w20-mwfwwwxe-dstu`）分别暴露了依赖解析、构建期工作区变化与查询/清理问题；按“失败保留现场”未删除。

---

## 7. 后续建议（不进入 B4）

1. **C1 控制面已补，但仍需生产接入**：本次新增 journal/恢复/幂等/超时取消/registry/thenable 测试；下一步把同一语义接入生产 `ToolExecutor`，实现审计、外部效果和返回终态的补偿/对账，而不是继续增加隔离层测试。
2. **停止证明已升级到 Job Object 计数**：3 次矩阵与单次运行均得到 `EMPTY_AFTER_STOP`；Job Object 残留注入 10/10 已补；仍需证明分配前无后代逃逸/无 breakaway，并覆盖 Electron 生命周期内的超时、强杀、残留注入。
3. **把实验夹具产品化前先评审**：`--no-sandbox`、低完整性、依赖复制、DevTools 关闭均不得进入产品启动路径。
4. **矩阵已扩到 10 次/并发 2**：最终 10/10 PASS，但并发只到 worker 级、窗口未稳定重叠；双实例探针已 10/10 对 PASS，但用预构建副本、无 Job/journal/停止分类；Electron 启动数据库矩阵 10/10 但同样是预构建副本；仍需完整生命周期内的双实例、Electron 内残留注入。
5. **普通用户与打包验证**：P1-1 已在临时非管理员账户完成单次启动/ACL 探针（PASS）；P1-2 已补残留注入矩阵；A3/Phase 7 已生成未签名 NSIS，并在 VirtualBox Win11 VM 以标准用户每用户目录完成 74 文件安装、中文 UI、升级/卸载/重装/数据保留；但仍需 Program Files/快捷方式/卸载项/真实用户 profile、生产清理、失败注入与人工验收；这是 A3 的前置。
6. **不要用本次证据关闭 C1 或启动 W2-1**；若要继续，应先由人工确认 C1 的关闭标准与是否接受“部分实现”。

---

## 8. 补充：C1 控制面与第二次真实运行

### 8.1 新增控制面

`scripts/isolation/lifecycle-journal.mjs` 提供：

- write-ahead chained journal：`.pending` 先 fsync，再用 no-replace hard link 发布 `.json`；读取要求两者一致；
- `runEffectOnce`：按 key 幂等，intent 后执行，commit/fail 固定分类；未闭合 intent 返回 `outcome-unknown`，不重试；
- `recoverJournal`/`reconcileOpenEffect`：恢复时报告 open intent，要求调用者用独立证据对账；
- `withDeadline`/`AsyncWorkRegistry`：固定 `timed-out`/`cancelled`/`rejected` 分类，封口后拒绝新注册；
- `settleThenable`：getter throw、then call throw、异步拒绝、永不 settle 分类。

**边界：** 这是隔离控制面，不是生产 `ToolExecutor` 的审计/effect 原子提交；registry 也看不到绕过注册的 timer/promise。详见 [C1 控制面补齐记录](C1_CONTROL_PLANE.md)。

### 8.2 第二次真实运行

| 项 | 值 |
|---|---|
| runId | `w20-mwg01w1q-dob3` |
| 根进程 | PID `13872`，创建时间 `2026-11-14T06:07:26.4406580Z` |
| 后代 | `1140` / `6896` / `8364`，均为 `electron.exe` |
| 关闭 | DevTools `/json/close/<page>` HTTP 200 |
| 退出 | code `0`，signal `null` |
| 停止 | `STOPPED`；`remaining=[]` |
| 数据库 | 81920 字节，SHA-256 `812b5926aa97ae00efee65eb89fa293c220c436b4d9f4739847e02226547f4d2` |
| 工作区 | `MATCHED` |
| journal | 6 个 chained 事件，`COMPLETE` |
| 证据 | [docs/evidence/w2-0/w20-mwg01w1q-dob3](evidence/w2-0/w20-mwg01w1q-dob3/README.md) |

journal 事件为 `created → spawn intent → spawn committed → stop intent → stop committed → completed`；这证明真实启动/关闭动作前已有 durable 意图，且本次链式校验通过。它**不**证明审计、外部效果与返回终态原子，也不替代 Job Object/handle 停止证明。

### 8.3 更新后的验证

- `lifecycle-journal.test.mjs`：9/9；
- `electron-windows-job-object.test.mjs`：2/2；
- `electron-lifecycle-matrix.test.mjs`：4/4；
- `electron-windows-process-observer.test.mjs`：9/9（含 PID 复用过滤）；
- `tests/tool-executor.test.ts`：79/79（新增 3 类 thenable × 3 审计阶段）；
- `npm run test:unit`：39 文件 / 890 项；
- `npm run test:isolation`：187/187，0 失败/跳过；
- `npm run typecheck`：退出 0；
- 真实 W2-0：2 次单次 + 3 次矩阵；正常 `STOPPED`、强制 `TERMINATED_ABSENT`、Job Object 均 `EMPTY_AFTER_STOP`、journal `COMPLETE`。

### 8.4 Job Object 与矩阵

`electron-windows-job-object.mjs` 在目标启动前创建 Job Object，设置 kill-on-close；目标启动后按 PID 分配，查询 `ActiveProcesses`。单次运行 `w20-mwg18lbb-8ylr` 中，分配后 `active=1`，停止后 `active=0`，根 PID `17644` 与 3 个后代全部消失。

`electron-lifecycle-matrix.mjs` 执行 3 次真实运行：2 次 DevTools 正常关闭、1 次 Job Object 强制终止。三次均 `EMPTY_AFTER_STOP`、journal `COMPLETE`、工作区 `MATCHED`；强制运行数据库仅 4096 字节，不能当作正常初始化。

矩阵首次聚合把强制退出码 `1` 误判为失败；修正后以同一批实际证据重评估为 `PASS`，原 `FAIL` 保存在 `matrix-summary.previous.json` / `matrix-evidence.previous.json`。这不是重跑，也不是新证据。

Job Object 仍是 **spawn 后分配**，不能证明分配前无后代逃逸或 breakaway；`ActiveProcesses=0` 也不是逐 handle 证明。后续 10 次/并发 2 矩阵已 PASS，但并发只到 worker 级；双实例探针 10/10 对证明同一快照双 PID 存活，但使用预构建副本、没有 Job/journal/停止分类；Job Object 残留注入 10/10 但不在 Electron 生命周期内；Electron 启动数据库矩阵 10/10 但也是预构建副本、无 Job/journal；仍不覆盖完整生命周期双实例或 Electron 内残留注入。

### 8.5 判定

`C1 = FAIL` 不变；六项控制面为“部分实现”，停止确认为“部分证据”；`A3 = 未通过`。不进入 W2-1/B4/Runtime/工具。

---

## 9. 后续补充：ToolExecutor durable 路径与 10 次矩阵（2026-11-14）

### 9.1 类级实现

新增 `src/electron/main/tools/execution-journal.ts`、迁移 v6 与 `ToolExecutor` 可选 journal 注入：

- `requestId + toolId + input + identity context`（subject/actor/permissions/policyVersion）的 intent/commit/fail；
- 已提交 replay；open intent 返回 `EXECUTION_OUTCOME_UNKNOWN`；tool/input/context 冲突 fail-closed；
- open intent 由 `recover()` 报告 `RECONCILE_REQUIRED`，不自动重试；
- 协作式 `AbortSignal`/`timeoutMs`；不协作的 work 被隔离但不声称停止；
- 新增 `tests/tool-executor-durable.test.ts` 11 项、`tests/execution-journal.test.ts` 8 项、`tests/database/database-corruption.test.ts` 2 项（含 10 变体）。

**边界：** 本节描述的是 `ToolExecutor` 类级 durable 路径；随后新增的 Main `ToolRuntime` 已把它接入真实 Main/IPC，P2-1 单工具例外注册 `text.normalize`，renderer 零权限；除该纯函数外生产注册表仍为空。审计写入仍与外部 effect 非原子；已提交结果会在审批消费前 replay，但并发竞态下仍可能先消费审批再发现 `unknown`；`result_json` 保存工具投影输出，注册工具前需敏感数据分类/脱敏或加密。

### 9.2 10 次/并发 2 矩阵：先失败，最终 PASS

第一次命令：

```text
node scripts/isolation/electron-lifecycle-matrix.mjs --repeats=10 --concurrency=2 --force-runs=2 --output=docs/evidence/w2-0/w20m-ten-20261114c
```

- matrixId `w20m-mwg4kg7y-4f9h`，10 次/并发 2/2 次强制；
- r4 在 Job Object helper 启动阶段超时：`JOB_OBJECT_HELPER_TIMEOUT`；
- 没有生成 `matrix-summary.json`，失败写入 `matrix-failure.json`；其余 run 目录/临时根保留，未拼成 PASS；
- 把 helper 上限提高到 30 s 后仍在 r2 超时（`w20m-ten-20261114d`）；根因是并发 Vite 构建占满 CPU 时 PowerShell `Add-Type` 启动被拖死；
- 修复为串行化 helper 启动与隔离构建，helper 上限 60 s；最终重跑 matrixId `w20m-mwg9v0f0-jmxj`，10/10 PASS：
  - r1–r8 `STOPPED`，r9–r10 `TERMINATED_ABSENT`；
  - 10 次 Job Object `EMPTY_AFTER_STOP`、`active=0`；journal `COMPLETE`；workspace `MATCHED`；
  - 正常 DB 94208 字节；强制 DB 4096 字节；
  - **限制：** `concurrency=2` 是 worker 级；构建串行化后 run 时间窗基本串行，未证明两个 Electron 根实例同时存活。

子进程残留注入：新增 `job-object-straggler-matrix.mjs`，父进程分配 Job Object 后派生孙进程，10 次均 `activeBefore=2`、终止后 `activeAfter=0`（`w20m-straggler-mwgc5z8h`）。它只覆盖 Job Object 层，不在 Electron 生命周期内，不能证明分配前逃逸/breakaway。

数据库层损坏：新增 `database-corruption-matrix.mjs`，用编译后的生产 `DatabaseManager` 在独立子进程中进行 10 次损坏初始化（文本/全零/文件头/伪随机/截断/目录），10/10 均 `OPEN_FAILED`、`state=failed`、文件不变（`w20m-db-mwgcur95`）。它不启动 Electron，也不证明启动恢复，只覆盖数据库初始化 fail-closed。新增 `electron-database-startup-matrix.mjs` 用真实 `electron.exe` 启动 10 个独立预构建应用根，10/10 均在窗口创建前以 `Database initialization failed: OPEN_FAILED` 退出、无存活 PID、文件/目录不变（`w20m-db-lifecycle-mwger63v`）；它仍是预构建副本，不是完整构建/Job/journal 生命周期。

Main 装配：新增 `src/electron/main/tools/runtime.ts`，Main 启动时构造真实 `ToolExecutor`（真实 audit/journal/approval、零权限 renderer 身份、默认空注册表），暴露 `tool:list` 与 `tool:execute` 默认拒绝 IPC，并只报告 open intent、不自动重放。P2-1 仅在单工具例外下注册 `text.normalize`；P2-2 另补便携 ASAR/数据行为（无系统安装器/签名）；除该纯函数外生产工具目录为空，因此还没有真实副作用工具调用证据；审计/effect 仍非原子，`result_json` 仍是投影输出明文。

完整生命周期双实例：新增 `electron-overlap-lifecycle.mjs`，复用 `runLifecycleExperiment` 在 A 就绪并保持后串行构建/启动 B；两端在 gate 会合后共享一次进程快照，再正常 DevTools 关闭。1/1 对 PASS（`w20m-overlap-lifecycle-mwghfijt`）：PID 15912/3704 同时可见，两端 `STOPPED`、workspace `MATCHED`、journal `COMPLETE`、数据库存在。限制是仅 1 对、构建串行、未使用 Job Object、单次快照；不是 C1/A3 验收。

双实例重叠：新增 `electron-overlap-probe.mjs`，从当前构建产物复制两份独立应用根，各自 `userData`/`sessionData`，两个 Electron 同时启动；两个 DevTools 端口和数据库就绪后取一次 Windows 进程快照，要求两个 PID 同时存在。10 对（20 个进程）均 `overlap=true`、`bothAliveInSameSnapshot=true`、关闭后消失（`w20m-overlap-mwgdeuss`）。它是预构建副本探针，无 Job Object/journal/停止分类，不是完整隔离生命周期。

另一次 `w20m-ten-20261115a` 因运行期间编辑工作区被 `WORKSPACE_CHANGED` 拒绝，排除出证据。

证据：[最终 10 次 PASS](evidence/w2-0/w20m-ten-20261114e/README.md)；历史失败 [第一次](evidence/w2-0/w20m-ten-20261114c/README.md)、[第二次](evidence/w2-0/w20m-ten-20261114d/README.md)。

### 9.3 更新后的验证

- `npm run test:unit`：**43 文件 / 920 项**；
- `npm run test:isolation`：**190/190**，0 失败/跳过（约 330 s）；
- `tool-executor` 79/79；durable 11/11；journal 8/8；database corruption 2/2（含 10 变体）；matrix 5/5；job object 3/3；straggler matrix 1/1；
- `npm run typecheck`、Main `tsc`、`npm run lint`、`npm run build` 退出 0；
- 10 次/并发 2 矩阵：**10/10 PASS**（8 `STOPPED` + 2 `TERMINATED_ABSENT`），但并发仅 worker 级、窗口未稳定重叠；
- 双实例重叠探针：**10/10 对 PASS**，同一进程快照双 PID、数据库均 4096 字节、关闭后消失；使用预构建副本。
- 完整生命周期双实例：**1/1 对 PASS**（PID 15912/3704 同一快照，两端 STOPPED/MATCHED/journal COMPLETE）；构建串行、无 Job Object、仅 1 对。
- Electron 启动数据库损坏：**10/10 PASS**，均 `OPEN_FAILED` 提前退出、无存活 PID、文件/目录不变；使用预构建副本。
- Main 工具路径：`ToolRuntime` 已装配，`tool:list` 空目录，`tool:execute` 默认拒绝并审计；启动 open intent 只报告，不重放。

### 9.4 判定

`C1 = FAIL`、`A3 = 未通过` 不变；停止确认升级为“部分实现”，但并发矩阵只到 worker 级，双实例探针不是完整生命周期，Job Object 残留注入与数据库层损坏矩阵都不在 Electron 生命周期内，仍缺完整生命周期内的双实例、Electron 启动的 DB 损坏/恢复、Main composition root 与人工验收；不进入 W2-1/B4/Runtime/工具。

---

## 10. 非声明

本报告不构成阶段验收、合并、发布、生产启动授权或安全认证。`C1 = FAIL`，`A3` 未通过，B4/Runtime/工具未进入；原始证据与临时根保留，等待人工复核或后续实验。