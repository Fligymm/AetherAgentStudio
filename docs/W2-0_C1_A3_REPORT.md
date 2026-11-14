# W2-0 C1/A3 生命周期收口报告

**日期：** 2026-11-14（Asia/Shanghai）
**范围：** 真实 Windows 进程身份、后代观测、停止证据、工作区保护；单次真实 Main 生命周期实验。
**执行基线：** `codex/b3-acceptance-record`，`cd3e93e`，基于 `main` `632db8b`。
**交付状态：** W2-0 代码、测试、文档与证据位于该基线之上的工作区改动；**未推送、未创建 PR、未合并**。
**证据根：** `C:\Users\Administrator\AppData\Local\Temp\aas-w20-mwfx3835-f365`
**证据副本：** [docs/evidence/w2-0/w20-mwfx3835-f365](evidence/w2-0/w20-mwfx3835-f365/README.md)

---

## 1. 最终判定

| 项 | 判定 | 理由 |
|---|---|---|
| 单次真实生命周期证据 | **PASS（仅限夹具）** | 根与 3 个后代的身份可核验；正常关闭后全部消失；DB 初始化；工作区摘要一致 |
| **C1** | **FAIL（不变）** | 7 个 C1 条目中仅“停止确认”得到一次夹具内证据；其余未实现/未验证 |
| **A3（真实生命周期验收）** | **未通过** | 单次、管理员 + `--no-sandbox` + 降低完整性 + 手工复制依赖 + DevTools 关闭；无重复/异常矩阵、无安装包/普通用户验证、无人验收 |
| B4/Runtime/工具 | **未进入** | C1 门禁未解除；遵守任务书 |

> 结论：这次实验证明“在声明夹具内真实 Main 可以启动、初始化 SQLite、响应正常关闭，且已观测进程树全部退出”，**不能**证明 C1/A3 通过，也不能据此进入 W2-1。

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
| 异常 thenable | 无 | **FAIL / 未覆盖** |
| 持久审计与副作用原子性 | 无 | **FAIL / 未覆盖** |
| 崩溃恢复与对账 | 无 | **FAIL / 未覆盖** |
| 幂等 | 无 | **FAIL / 未覆盖** |
| 未注册异步工作 | 无 | **FAIL / 未覆盖** |
| 超时/取消 | 仅运行器外层超时与强制清理路径；未验证 Main 内部超时/取消 | **FAIL / 未覆盖** |
| 停止确认 | 单次夹具内根 + 3 后代正常退出证据 | **部分证据；不足以关闭条目** |

补充缺口：

- 无 Job Object / 进程 handle 级证明，只有快照比较。
- 无重复运行、并发实例、崩溃、卡死、子进程残留矩阵。
- 无普通用户、无沙箱、真实桌面关闭路径。
- 无安装包/asar 内路径与依赖解析验证。

---

## 5. A3 验收锚点对照

| 锚点 | 状态 |
|---|---|
| 独立 Windows 进程身份 | 单次取得 PID+创建时间；**未产品化** |
| 后代观测 | 单次由系统快照建立父子链；**未产品化** |
| 原始证据留存 | 已归档本次原始 JSON/日志；**仅单次** |
| 停止证据 | 正常关闭后全部身份消失；**非 Job/handle 级** |
| 工作区保护 | 前后摘要一致；**仅比较，无不可写证明** |
| 重复/异常场景 | **未做** |
| 普通用户/安装包 | **未做** |
| 人工验收 | **未进行** |

**A3 = 未通过。**

---

## 6. 验证

| 检查 | 结果 |
|---|---|
| `node --test scripts/isolation/electron-windows-process-observer.test.mjs` | 8/8 通过 |
| `node --test scripts/isolation/build-entry.test.mjs` | 15/15 通过（含新增 env 逃逸测试） |
| `node --test --test-name-pattern="Vite 8 alias" scripts/isolation/f2.test.mjs` | 1/1 通过 |
| `npm run test:unit` | 39 文件 / 881 项通过 |
| `npm run test:isolation` | **171/171 通过**，0 失败/跳过，212.5 s |
| 真实生命周期 | 1 次成功；失败现场保留在早期临时根，未清理 |

> 首次完整隔离运行曾为 170/171：fixture 的 resolved config 缺少 `base`/`plugins`/`resolve`/`css`，新增的构建前快照逻辑正确拒绝；补齐 fixture 后 171/171。生产校验未被放宽。

> 早期失败运行（如 `aas-w20-mwfd729i-a3pr`、`aas-w20-mwfdd6uv-epu5`、`aas-w20-mwfwwwxe-dstu`）分别暴露了依赖解析、构建期工作区变化与查询/清理问题；按“失败保留现场”未删除。

---

## 7. 后续建议（不进入 B4）

1. **先补 C1 的其余 6 项**：优先做 thenable 与审计/副作用原子性，再做崩溃恢复/幂等；停止确认需升级到 Job Object 或进程 handle 级证明。
2. **把实验夹具产品化前先评审**：`--no-sandbox`、低完整性、依赖复制、DevTools 关闭均不得进入产品启动路径。
3. **补矩阵**：重复 10 次、并发 2 实例、正常关闭/超时/强杀、子进程残留注入、数据库损坏恢复。
4. **普通用户与打包验证**：在非管理员账户、安装包/asar、真实依赖解析下重跑；这是 A3 的前置。
5. **不要用本次单次证据关闭 C1 或启动 W2-1**；若要继续，应先由人工确认 C1 的关闭标准与是否接受“部分证据”。

---

## 8. 非声明

本报告不构成阶段验收、合并、发布、生产启动授权或安全认证。`C1 = FAIL`，`A3` 未通过，B4/Runtime/工具未进入；原始证据与临时根保留，等待人工复核或后续实验。