# 变更记录

## Unreleased

### 2026-11-17 / B4 Stage 1 权限授予存储基础

- 新增迁移 v11 `b4-production-tool-permissions`：`agent_permission_grants`、`permission_grant_events`、`tool_policy_flags`，均为 `STRICT`，不声明外键；v1–v10 checksum 不变。
- 新增代码化权限目录与 Main-only `PermissionGrantRepository`（grant/regrant/revoke/revokeAll、乐观并发、事务内事件、fail-closed 默认）。
- 仅存储层与测试；未接入 Runtime/IPC/UI/Registry，未注册新工具，B4 通用门禁仍关闭；详见 [B4 权限授予](B4_PERMISSION_GRANTS.md)。

### 2026-11-17 / B4 Provider tool_choice（有界）

- Main-only `ModelInvocationRequest` 新增可选 `toolChoice: auto|none|required`；`required` 无 `tools` 时校验失败，`none` 允许无工具，缺省保持既有行为；Renderer `model:invoke` 仍不接受 `tools`/`toolChoice`。
- OpenAI-compatible 适配器仅在提供时发送 `tool_choice`，`required` 无工具时发送前失败关闭；Ollama 原生 API 无该字段，任意 `toolChoice` 均以固定 `TOOL_CHOICE_UNSUPPORTED` 失败关闭（公共 `VALIDATION_ERROR`），不静默忽略。
- `ModelInvocationService` 只透传已校验的 `toolChoice`，不新增结果字段、不记录 prompt/响应；新增适配器、契约与服务测试；详见 [Provider 原生工具调用](PROVIDER_NATIVE_TOOL_CALLS.md)。

### 2026-11-16 / B4 pending turn 持久化与重启恢复

- 新增迁移 v9 `agent_run_pending_turns`：单 Run 一行、`STRICT`，prompt/protocol/tool 输入/计数/approval 均有长度与范围 CHECK。
- 新增 Main-only `PendingTurnRepository`（save/get/delete、严格 Zod、损坏记录 fail-closed），只由 Main 组合根注入 `AgentRuntimeService`，无 renderer 入口。
- `AgentRuntimeService` 以仓储替换内存 pending：返回 `awaiting_approval` 前持久化；`run:resume-model` 可在新 Main/DB 重开后恢复；持久化失败时 Run 以 `PENDING_PERSISTENCE_FAILED` 失败且不可续跑；success/failure/cancel 清理 pending。
- 审批上下文绑定改为稳定 actor（`subjectId`/`actor`/排序 permissions/`policyVersion`）：等价 capability 重启后可消费，不同 actor/权限集仍拒绝；tool/input/request/approval 绑定不变。
- 安全边界：pending prompt/tool 输入为本地明文（文档已标注）；仍不持久化模型输出；B4 通用工具门禁未开放。
- 新增 pending 仓储测试与重启恢复/绑定/失败路径测试；更新迁移版本断言。

### 2026-11-16 / B4 Run 契约第一切片

- 新增共享 Run/RunEvent 契约、迁移 v7 `agent_runs`/`agent_run_events`。
- 新增 Main-only `RunRepository`：创建/启动/审批等待/批准/拒绝/进度/终态/事件/分页。
- 不持久化 prompt、模型响应或工具原始输出；事件 summary 有界。
- B4 本地审批队列 IPC/UI（`approval:list`/`approval:resolve`）已实现；仅低/中风险、Main 动态签发单工具审批能力。
- 新增最小 Runtime：一次模型调用、Run/Event、run:start/run:cancel、Runs 启动表单。
- 新增零权限工具 Run（run:tool/run:resume）与 awaiting_approval 绑定（approval_id/tool_request_id）。
- 新增结构化模型工具循环（final/tool JSON、最多 4 turns、Agent toolIds/maxToolCalls/Policy/approval）。
- 新增审批后模型续跑 `run:resume-model`；pending 状态仅内存，Provider 原生 tool_calls 已有契约/适配器/服务支持但未接入 Runtime，B4 通用门禁仍未开放。
- 新增 Provider 原生 tool_calls 契约、OpenAI-compatible/Ollama 有界解析与 `ModelInvocationService` 投影；不执行工具、不持久化、Renderer IPC 仍不接受 tools。详见 [Provider 原生工具调用](PROVIDER_NATIVE_TOOL_CALLS.md)。
- 新增只读 `run:list`/`run:get` IPC 与 Runs 页；只显示元数据/事件摘要，不显示 prompt/response 原文。

### 2026-11-16 / 阶段 0：稳定化

- 单实例锁（隔离夹具 bypass）、CI build/isolation contract/package dry-run、状态文档同步。
- 单元 54 文件/987 项；隔离双实例 preassign+overlap 2/2 PASS。
- 标准用户/安装环境同 profile 双启动补验由用户确认通过（2026-11-16）。

### 2026-11-16 / C1 解冻与 C1-only 生产 effect

- C1 改为 **IN PROGRESS**（未通过）；B3 默认仍仅 `text.normalize`，B4 未开放。
- 完成 effect 前/完成/失败审计与 journal 同事务；审计失败回滚 journal。
- 新增默认关闭的 C1-only `c1.effect`：Main-only、固定 `<userData>/c1-effects`、`c1:effect` 权限、原子文件写、取消/超时、独立文件观察；renderer 路径拒绝。
- 新增生产 effect 6 项测试 + 真实文件 effect 夹具 8 项（含真实子进程崩溃恢复、并发、迟到完成、审计回滚）。
- 全量单元 **53 文件 / 985 项**；typecheck/Lint/build 通过。
- 仍缺生产显式清理、独立复核/人工验收。

### 2026-11-15 / v0.1.0 未签名发布准备

- 建立 `release/v0.1.0/` 暂存目录，仅包含 0.1.0 安装器、blockmap、`SHA256SUMS.txt`、`RELEASE_NOTES.md`、`release.json`。
- 生成并验证 2 项 SHA-256 清单；安装器 `NotSigned`。
- 新增 [v0.1.0 release notes](releases/v0.1.0.md)。
- 未提交/推送/创建 tag/发布 Release。

### 2026-11-15 / Windows 构建签名策略：默认未签名 + SHA-256

- 用户决定暂不购买正式代码签名证书；默认生成未签名 NSIS；**2026-11-15 人工验收通过该策略**。
- `scripts/electron-build-installer.mjs` 新增 `AAS_CODE_SIGNING` 显式开关；请求签名但无证书时 fail-closed。
- 新增 `generate-sha256.mjs` / `verify-sha256.mjs`；`build:installer` 自动生成并验证 `release/SHA256SUMS.txt`。
- 安装器/应用均 `NotSigned`；SHA256SUMS 4 项验证通过，篡改检测通过。
- Win11 VM 标准用户安装 74 文件并启动成功。
- 正式签名保留为未来可选路径；未提交/推送/发布。

### 2026-11-15 / A3 人工验收通过；签名/发布批准（后由签名策略调整取代）

- 用户人工验收通过 **A3（per-user NSIS 安装形态）**；A3 记为 **ACCEPTED**；C1 仍 **FAIL（冻结）**。
- 用户批准签名/发布；当前证书库无代码签名证书，`CSC_LINK`/Azure Trusted Signing 未配置，签名/发布尚未执行。
- 下一任务：签名/发布 RC（需提供 PFX+密码或 Azure Trusted Signing/硬件令牌；建议 `v0.1.0` + GitHub Releases）。
- 未签名 NSIS 与 VM 安装矩阵证据保留在 [A3/Phase 7 记录](A3_PHASE7_INSTALLER_PLAN.md)。

### 2026-11-15 / C1/A3 冻结、中文显示与 A3/Phase 7 尝试

- 用户接受当前 **C1/A3 失败并冻结**；在明确解冻前不继续 C1/A3 功能、不注册第二工具、不进入 B4。
- 新增生产默认 **zh-CN 显示适配层**（`src/renderer/i18n-zh.ts`）与 `index.html lang="zh-CN"`；覆盖导航、页面、表单、错误、确认框与可访问性属性；测试环境保持英文以复用既有断言。
- 新增 5 项适配测试 + 1 项中文渲染测试；单元 **51 文件/970 项**；build/typecheck/lint 通过。
- A3/Phase 7：通过 npmmirror NSIS 工具缓存完成本地未签名 NSIS 编译；在 VirtualBox 7.2.22/Win11 VM 中以标准用户 `aas\fligymm` 完成每用户目录 74 文件全新安装、中文 UI、`0.1.0→0.1.1` 升级、卸载、重装、数据保留；安装器 SHA-256 分别为 `1E0FE3…`（0.1.0）与 `7B9058…`（0.1.1）。
- **未做 Program Files/per-machine、快捷方式、ACL、签名/发布、人工验收；A3 仍 NOT PASSED（冻结）、Phase 7 未验收。**

### 2026-11-15 / P2-2 便携 ASAR 与数据行为（Phase 7 未通过）

- 新增 `@electron/asar@4.3.2`、`scripts/electron-p2-2-packaging.mjs` 与 `test:electron-p2-2`：生成 v1/v2 ASAR 便携目录，验证干净启动、同 profile 升级、删除应用根、重装和全新 profile。
- 结果 `PASS_PORTABLE_ASAR_DATA_BEHAVIOUR`：ASAR v1 `f24d0e24…b8e83`/4,005,949 B，v2 `341c5731…f2154`/4,005,957 B；ASAR 禁止路径 0；升级版本 `0.1.0-upgrade`；DB 标记跨升级/卸载/重装保留；全新 profile 重新初始化。
- **未构建/运行系统安装器，未签名、未发布**；无 Program Files/注册表/开始菜单/服务写入。
- 新增 [P2-2 报告](P2-2_PHASE7_PACKAGING_REPORT.md) 与 [证据](evidence/p2-2/p22-asar-20261115a/evidence.json)；P2-2 helper **3 项**、隔离 **198 项**、单元 **49 文件/964 项**、typecheck/lint 通过。
- `Phase 7` 仍未通过；`C1/A3` 不变；P2-1 仍是唯一工具例外。

### 2026-11-15 / P2-1 首个零副作用工具（B3 单工具例外）

- 新增 `text.normalize`：零权限、零审批、low risk、同步纯函数；输入 ≤4 KiB、输出 ≤8 KiB；拒绝 C0 控制字符；`projectOutput` 只返回 `{ text }`。
- 生产 Startup 以 `builtins: true` 注册唯一工具；默认 `createToolRuntime` 仍为空。Tools 页只读展示 catalog，不提供执行按钮。
- 新增 6 项 P2-1 测试：真实 tool IPC handler、成功 Audit/Journal、重复 requestId 冲突/重放、未知/缺权限/非法输入、timeout 选项；单元 **49 文件/964 项**，隔离 **198 项**回归；两套 typecheck、lint 退出 0。
- 新增 [P2-1 报告](P2-1_FIRST_TOOL.md)；`C1` 仍 FAIL、`A3` 未通过、B3 Runtime Gate 仍关闭（仅此单工具例外）。

### 2026-11-15 / P1-2 Electron 内残留注入矩阵（门禁未变）

- 新增测试探针与 6 变体隔离矩阵：control、timer、listener、promise、task、blocker；在隔离副本中动态注入，记录 before-quit/will-quit/exit。
- 结果 **PASS_WITH_OBSERVED_CLEANUP_GAP**：control 无残留/退出 0；四类残留被探针检测到，进程仍退出 0 但 `cleanedByApp=false`；blocker 阻止退出，强制终止并保留现场。
- 新增 [P1-2 报告](P1-2_ELECTRON_RESIDUE_REPORT.md) 与 [证据](evidence/p1-2/p12-residue-20261115a/evidence.json)；隔离 **198 项**、单元 **48 文件/957 项**、typecheck/lint 通过。
- 探针检测不等于生产显式清理；`A3` 仍 NOT PASSED、`C1` 仍 FAIL；未改生产代码/IPC/preload/工具。

### 2026-11-15 / P1-1 非管理员与 ACL 证据（门禁未变）

- 新增一次性标准用户/ACL 探针：临时本地用户（Users/Medium，非管理员）启动预构建应用副本，检查 app/electron 只读、userData/sessionData 可写、DB 可写、无 `Everyone` F/M。
- 结果 **PASS（探针级）**：DevTools file 页面出现并正常关闭，退出码 0；DB 94,208 字节、`integrity_check=ok`；凭据/文件日志未创建。
- 新增 [P1-1 报告](P1-1_STANDARD_USER_ACL_REPORT.md) 与 [证据](evidence/p1-1/p11-standard-user-20261115c/evidence.json)；隔离 **194 项**、单元 **48 文件/957 项**、typecheck/lint 通过。
- 临时用户/profile/隔离根已清理；`A3` 仍 NOT PASSED、`C1` 仍 FAIL；未执行失败注入、安装包、真实用户或人工验收。

### 2026-11-14 / P0-3 对账与补偿策略（门禁未变）

- 新增 Main-only `ReconciliationService`：按独立人工证据关闭 open intent，校验 `tool:reconcile` 能力，不新增 IPC/preload。
- `effect_present`/`effect_absent` 均关闭为 `failed` 固定 reason，禁止把未知对账成可 replay 的 `committed`；`unknown` 保持 `intent`。
- journal 更新与审计插入在同一 SQLite 事务；审计失败回滚。重复同 outcome 幂等，相反 outcome 冲突，损坏/未授权/不存在均留痕。
- 新增设计文档 [W2_P0-3_RECONCILIATION.md](W2_P0-3_RECONCILIATION.md)；测试 **48 文件 / 957 项**；`C1` 仍 FAIL，未注册生产工具。

### 2026-11-14 / P0-2 工具取消与超时 IPC 合同（门禁未变）

- 新增 `tool:cancel`、`timeoutMs` 与 `cancelTool` preload API；Main 按 `requestId` + sender 维护 in-flight 注册表，取消/超时透传 `AbortSignal`。
- 新增 `ToolInvocationRegistry` 与 `tool-ipc` handler；同一 requestId 并发执行 fail-closed；窗口销毁/退出协作取消。
- 测试：**46 文件 / 943 项**；取消 journal 为 `failed/EXECUTION_CANCELLED`，超时为 `failed/EXECUTION_TIMED_OUT`；late result 不改写终态。
- 判定：`C1` 仍 **FAIL**；A3/B3 Runtime Gate 不变；未注册工具、未改依赖/迁移；未推送/PR/合并。

### 2026-11-14 / P0-1 Main 启动恢复装配合同（门禁未变）

- 新增 `src/electron/main/startup.ts`：把数据库初始化失败、ToolRuntime 创建、journal recover 失败、open intent 报告提取为可注入的 `runStartup(manager, hooks)`；`main.ts` 改为薄调用，窗口仍只在 `ready` 后创建。
- 新增 `tests/main-startup.test.ts` 5 项：空目录、open intent 只报告不重放、损坏 journal 退出、数据库初始化失败退出、超过 1000 open intent 截断退出。
- 验证：定向 6/6；全量 **44 文件 / 925 项**；两套 typecheck、Lint 退出 0；`git diff --check` 0。
- 判定：`C1 = FAIL`、`A3 未通过`、B3 Runtime Gate 关闭不变；未注册工具、未改 IPC/依赖/迁移；未推送/PR/合并。

### 2026-11-14 / W2 执行版任务推进书建立（门禁未变）

- 新增 `docs/W2_TASKBOOK.md` V1.0：按 2026-11-14 只读审查建立任务状态板、7 张任务卡、依赖图与“每次推进后更新”规则；P0-1 为下一项，其余任务明确 BLOCKED 条件。
- 更新 `docs/任务推进书.md` V1.6→V1.7（W2 执行版入口、Wave 2 标注 BLOCKED、C1 计数七项）、README 两处入口、`docs/PROJECT_STATUS.json` 的 `next`、开发台账 TRACK-039；修正一处 Job Object 证据链接。
- 判定：`C1 = FAIL`、`A3 未通过`、B3 Runtime Gate 关闭不变；未注册工具、未改业务代码/测试/依赖/迁移/IPC、未推送/PR/合并。
- 验证：Vitest 43 文件/920 项、两套 typecheck、Lint 退出 0；`git diff --check` 0；本地链接检查通过。

### 2026-11-14 / 10 次并发矩阵修复为 10/10 PASS（C1 仍 FAIL）

- 修复 `JOB_OBJECT_HELPER_TIMEOUT`：矩阵进程内串行化 Job Object helper 启动，串行化隔离 Vite 构建（Electron 生命周期仍由 2 个 worker 调度），helper 启动上限 60 s；新增矩阵限制 `concurrency-is-worker-level-and-may-not-overlap-due-serialized-builds`。
- 最终矩阵 `w20m-mwg9v0f0-jmxj`：10 次/并发 2/2 强制，**10/10 PASS**；8 次 `STOPPED` + 2 次 `TERMINATED_ABSENT`；10 次 Job Object `EMPTY_AFTER_STOP`、`active=0`；journal 均 `COMPLETE`；workspace 均 `MATCHED`；正常 DB 94208 字节，强制 DB 4096 字节。
- **并发限制：** `concurrency=2` 是 worker 池；构建串行化后各 run 的 journal 时间窗基本串行，没有证明两个 Electron 根实例同时存活。该限制写入证据 README 与后续矩阵代码（本目录 summary 生成于限制文案加入前）。
- 证据：[最终 10 次 PASS](evidence/w2-0/w20m-ten-20261114e/README.md)；历史失败 [第一次](evidence/w2-0/w20m-ten-20261114c/README.md)、[第二次](evidence/w2-0/w20m-ten-20261114d/README.md)。
- 新增 `job-object-straggler-matrix.mjs`：父进程分配 Job Object 后派生长期运行孙进程，再关闭 job；10 次 `w20m-straggler-mwgc5z8h` 均 `activeBefore=2`、`activeAfter=0`，10/10 PASS；仅 Job Object 层，不在 Electron 生命周期内。证据：[子进程残留注入](evidence/w2-0/w20m-straggler-20261114a/README.md)。
- 新增 `database-corruption-matrix.mjs`：编译后的生产 `DatabaseManager` 在独立子进程中初始化 10 个损坏数据库（6 种模式：前 4 种各 2 次，截断/目录各 1 次）；10/10 均 `DatabaseError / OPEN_FAILED`、`state=failed`、文件/目录不变（`w20m-db-mwgcur95`）。证据：[数据库层损坏矩阵](evidence/w2-0/w20m-db-20261114a/README.md)；`database-corruption.test.ts` 扩到 2 项（含 10 个 case）。
- 新增 `electron-overlap-probe.mjs`：从当前构建产物复制两份独立应用根，各自 `userData`/`sessionData`，两个 Electron 同时启动；10 对（20 个进程）均在同一 Windows 进程快照中出现两个根 PID、数据库 4096 字节、DevTools 关闭后退出（`w20m-overlap-mwgdeuss`）。证据：[双实例重叠探针](evidence/w2-0/w20m-overlap-20261114a/README.md)。限制：预构建副本、无 Job Object/journal/停止分类，不是完整隔离生命周期。
- 新增 `src/electron/main/tools/runtime.ts` 与 Main/IPC 接入：真实 `ToolExecutor` 使用 `AuditRepository`、`ApprovalService`、`ExecutionJournalRepository`；生产注册表为空，renderer 每次获得零权限身份；`tool:list` 返回空目录，`tool:execute` 默认拒绝并审计；启动时只报告 open intent，不自动重放；工具 journal 读取失败则退出。
- 新增 `electron-database-startup-matrix.mjs`：10 次真实 `electron.exe` 启动，6 类数据库损坏均以 `OPEN_FAILED` 提前退出、无存活 PID、文件/目录不变（`w20m-db-lifecycle-mwger63v`，预构建副本）。
- 新增 `electron-overlap-lifecycle.mjs`：两个独立隔离构建的重叠生命周期；1/1 对 PASS（`w20m-overlap-lifecycle-mwghfijt`），PID 15912/3704 同一快照，两端 `STOPPED`/`MATCHED`/journal `COMPLETE`；构建串行、无 Job Object、仅 1 对。
- 验证：Vitest **43 文件 / 920 项**（16.41 s）；隔离 **190/190**（0 失败/跳过，约 330 s）；tool-executor 79/79；两套类型检查、Lint、构建退出 0。
- 判定：`C1 = FAIL`、`A3 未通过` 不变；Main 已装配但生产工具目录为空；双实例探针/数据库矩阵非完整生命周期；残留注入只到 Job Object 层；未推送/PR/合并/发布，未进入 B4/Runtime/工具。

### 2026-11-14 / ToolExecutor durable 路径与 10 次并发矩阵失败（C1 仍 FAIL，历史）

- 新增 `src/electron/main/tools/execution-journal.ts` 与数据库迁移 v6 `tool_execution_journal`：`requestId + toolId + input + identity context`（subject/actor/permissions/policyVersion）的 intent/commit/fail、replay、open-intent `RECONCILE_REQUIRED`、冲突/损坏 fail-closed；结果上限 16 KiB。
- `ToolExecutor` 可选注入 journal，新增 `AbortSignal`/`timeoutMs`：超时/调用者取消传递到 async 工具；不协作 work 被隔离，但不声称已停止；审计写入与 effect 仍非原子。
- 新增测试：`tool-executor-durable` 11 项、`execution-journal` 8 项、`database-corruption` 1 项；`tool-lifecycle` 新增取消/信号 3 项；矩阵测试增至 5 项并支持 10 次上限/并发字段。
- 验证：Vitest **42 文件 / 913 项**（19.02 s）；隔离 **188/188**（0 失败/跳过，本轮 393.4 s）；tool-executor 79/79；两套类型检查、Lint、构建退出 0。
- 10 次/并发 2/2 强制矩阵 `w20m-mwg4kg7y-4f9h`：r4 `JOB_OBJECT_HELPER_TIMEOUT`，矩阵 **FAIL**，未生成 `matrix-summary.json`；失败证据保留在 `docs/evidence/w2-0/w20m-ten-20261114c/`。另一次 `w20m-ten-20261115a` 因运行期间编辑工作区被 `WORKSPACE_CHANGED` 拒绝，排除。后续已由 10/10 PASS 的 `w20m-mwg9v0f0-jmxj` 取代，但失败记录不删除。
- 判定：`C1 = FAIL`、`A3 未通过` 不变；Main 未装配 ToolExecutor，仍无生产 composition root；数据库损坏仅单测、子进程残留注入未做。未推送、未创建 PR、未合并、未发布，未进入 B4/Runtime/工具。

### 2026-11-14 / Job Object 停止证明与 3 次生命周期矩阵（未验收，C1 仍 FAIL）

- 新增 `scripts/isolation/electron-windows-job-object.mjs`：长驻 PowerShell helper 在目标启动前创建 Job Object（`KILL_ON_JOB_CLOSE`），按 PID 分配，提供 `assign`/`query`/`terminate`/`close` 与固定错误码；新增 2 项测试（协议 + 真实 `node` 子进程分配/终止）。
- W2-0 运行器接入 Job Object：spawn 后分配并记录活动进程数，停止后再次查询；新增 `job-assign` journal intent/commit；强制模式可按 job 终止并记录 `FORCED_TERMINATION`。
- 修复停止判定：`descendantsOf` 按创建时间排除早于根进程的 PID 复用“后代”；新增 observer 回归测试，避免旧进程被误判为 `DESCENDANTS_REMAIN`。
- 新增 `scripts/isolation/electron-lifecycle-matrix.mjs`：真实执行 N 次运行（正常/强制混合）、固定判定、失败保留、证据复制与 SHA-256；新增 4 项测试。矩阵首次把强制退出码 1 误判为失败，修正后以同一批实际证据重评估为 PASS，原 FAIL 保存在 `.previous.json`。
- 真实运行：Job Object 单次 `w20-mwg18lbb-8ylr`（PID 17644 + 3 后代，active 1→0，`STOPPED`）；矩阵 `w20m-mwg23zan-b5ao`（2 次 `STOPPED` + 1 次 `TERMINATED_ABSENT`，均 `EMPTY_AFTER_STOP`、journal `COMPLETE`、工作区 `MATCHED`）。
- 证据：[Job Object 单次](evidence/w2-0/w20-mwg18lbb-8ylr/README.md)、[3 次矩阵](evidence/w2-0/w20m-job-20261114b/README.md)。
- 判定：`C1 = FAIL`、`A3 未通过` 不变；Job Object 分配在 spawn 后，不能证明无 breakaway；矩阵仅 3 次、单机管理员/Low Integrity；生产 `ToolExecutor` 未接入。
- 验证：Vitest 39 文件 / **890 项**、隔离 **187/187**、journal 9/9、job-object 2/2、matrix 4/4、observer 9/9、tool-executor 79/79、`npm run typecheck` 0；未进入 B4/Runtime/工具，未推送/合并。

### 2026-11-14 / C1 控制面补齐与第二次 W2-0 运行（未验收，C1 仍 FAIL）

- 新增 `scripts/isolation/lifecycle-journal.mjs`：chained write-ahead journal（`.pending` + no-replace `.json`）、`runEffectOnce` 幂等、`recoverJournal`/`reconcileOpenEffect` 崩溃恢复/对账、`withDeadline` 超时/取消、`AsyncWorkRegistry` 注册式异步工作、`settleThenable` 分类；明确不把 durable evidence 当作原子提交。
- 新增 `scripts/isolation/lifecycle-journal.test.mjs`：9 项测试，覆盖半发布/篡改、重放、崩溃窗口、超时/取消、registry seal/drain、thenable getter/call/异步拒绝/永不 settle。
- W2-0 运行器在真实 spawn/stop 前后写入 journal；第二次运行 `w20-mwg01w1q-dob3`：根 PID 13872 + 3 个后代，DevTools close HTTP 200，exit 0，`STOPPED`、`MATCHED`、journal `COMPLETE`、DB 81920 字节。
- `tests/tool-executor.test.ts` 审计确认矩阵新增 `thenable-never`/`thenable-getter`/`thenable-call-throw`，覆盖三个审计阶段。
- 新增 [C1 控制面记录](C1_CONTROL_PLANE.md)；更新 W2-0 报告、推进书、PROJECT_STATUS、README 与开发台账。
- 判定：C1 六项为**部分实现**，`C1 = FAIL`、`A3 未通过` 不变；控制面未接入生产 `ToolExecutor`，无 Job Object/handle、重复/并发/异常矩阵、普通用户/安装包验证。
- 验证：Vitest 39 文件 / **890 项**、隔离 **180/180**、journal 9/9、tool-executor 79/79、`npm run typecheck` 0；未进入 B4/Runtime/工具，未推送/合并。

### 2026-11-14 / W2-0 C1/A3 真实生命周期夹具实验（未验收，C1 仍 FAIL）

- 新增 `electron-windows-process-observer`：系统进程快照（PID + 创建时间 + 名称）、父子链/后代、PID 复用区分、停止分类；新增 8 项纯测试。
- 新增 `electron-lifecycle-run`：项目外隔离构建 → 真实 Main 启动 → 进程快照 → DevTools 正常关闭 → 停止/工作区/DB/原始证据留存；失败时仅清理本次拥有的进程树并保留现场。
- 真实运行 `w20-mwfx3835-f365`：根 PID 704 + 3 个后代；DevTools close HTTP 200；根 exit 0；关闭后 4 个身份全部消失；`aether.sqlite` 81920 字节；工作区前后摘要 `MATCHED`。
- 修复真实构建暴露的 Vite 8 问题：`envDir:false`、配置 alias getter、内部类实例、构建后配置自变异（改为构建前 resolved 快照）；新增对应测试。
- 证据归档：`docs/evidence/w2-0/w20-mwfx3835-f365/`；计划与报告：`docs/W2-0_C1_A3_PLAN.md`、`docs/W2-0_C1_A3_REPORT.md`。
- 判定：单次夹具证据 PASS；**C1 = FAIL、A3 未通过**；限制包括单次运行、`--no-sandbox`、管理员/低完整性、复制 `zod`、DevTools 关闭、无 Job Object/handle 证明。
- 验证：Vitest 39 文件 / 881 项、隔离 **171/171**、定向 observer 8/8、build-entry 15/15 通过。
- 未进入 B4/Runtime/工具；未合并；完整测试与台账记录见[开发记录](实时任务开发记录.md)。

### 2026-11-14 / B3 配置闭环验收并合并

- 用户验收通过 W1-1（手工创建+模板）、W1-2（portable 导入/导出）、W1-3（受控自然语言生成），并授权合并。
- PR 按顺序合并到 `main`：#10 `a93b033`（W0）、#11 `c8e95f0`（B3-1）、#12 `67d3966`（B3-2）、#13 `153c288`（B3-3）。
- `main` 的 Verify 运行 43478614535 成功；`main` tree `5d00597` 与本地 B3-3 tree 一致。
- 验证基线：Vitest 39 文件 / 881 项、Node 隔离 161 项、两套类型检查、Lint、构建通过。
- 边界不变：仅配置读写与生成；`C1 = FAIL`、B3 Runtime 门禁关闭；下一步建议 W2-0 C1/A3 收口。

### 2026-11-14 / B3-3 受控自然语言生成配置（已验收）

- 创建表单新增“描述→Generate draft”：用户在已选模型下输入 1–2000 字符描述，触发一次有界、非流式 `invokeModel`。
- 模型输出按不可信输入处理：仅接受严格 JSON 的 `name`/`description`/`systemPrompt`/`executionConfig`/`memoryConfig`；拒绝工具、模型、策略字段、Markdown 围栏、截断、畸形 JSON 与越界值。
- 生成成功只回填创建表单，仍需用户审阅并点击 **Create agent**；不自动保存、不运行、不授予工具。
- 支持取消生成并忽略迟到响应；失败保留描述可重试；错误使用固定文案。
- 系统提示将用户描述视为不可信需求，禁止其改写生成规则或索取权限。
- 验证：Vitest 39 文件 / 881 项、两套类型检查、Lint、构建通过；真实模型/E2E 未执行。
- 不改变 `C1 = FAIL`、B3 Runtime 门禁；本切片已验收（2026-11-14）。

### 2026-11-14 / B3-2 portable 草稿导入/导出（已验收）

- 新增 `aether.agent-draft/1` portable 格式：导出仅含名称、描述、系统提示词、请求工具、预算与内存；不含工作区 ID、版本、时间戳、`modelConfigId`、`policyId`、端点或凭据。
- Agents 页新增 **Import draft** 与每行 **Export**；导入强制 64 KiB UTF-8 上限、严格 Schema、未知版本/额外字段/重复工具拒绝，失败显示固定错误且不打开表单。
- 导入只填充创建表单，模型必须由用户重新选择，点击 **Create agent** 才写入；不自动保存、不执行导入内容、不自动授权工具。
- `portableToAgentDraft` 固定使用 `DEFAULT_AGENT_POLICY_ID`，由共享 Schema 再次校验；导入的请求工具仅展示，不授予权限。
- 验证：Vitest 38 文件 / 874 项、两套类型检查、Lint、构建通过；未启动真实 Electron/Ollama，未接 Runtime。
- 不改变 `C1 = FAIL`、B3 Runtime 门禁；本切片已验收（2026-11-14）。

### 2026-11-14 / B3-1 手工创建 Agent + 模板（已验收）

- 启用 Agents 页创建入口：模板选择（Project Assistant / Code Reviewer / Research Summarizer）、名称、描述、系统提示词、模型、预算与内存字段。
- 创建前使用共享 `agentDraftSchema` 严格校验；工具列表固定为空，策略引用使用 `DEFAULT_AGENT_POLICY_ID`（仅引用，识别与授权仍在 Main）。
- 无模型时阻止提交并引导到 Models；创建成功刷新列表，失败保留输入并显示固定错误。
- 新增模板边界与唯一性测试；新增 Renderer 创建成功/失败/无模型测试。
- 验证：Vitest 37 文件 / 865 项、两套类型检查、Lint、构建通过；未启动真实 Electron/Ollama，未接 Runtime/工具。
- 不改变 `C1 = FAIL`、B3 Runtime 门禁；本切片仅写配置，已验收（2026-11-14）。

### 2026-11-14 / W0 收口：PR #9 合并、A1/A2 复核、UI 真值修正与依赖固定（待验收）

- **W0-1**：PR #9 合并到 `main`（合并提交 `0dda8ed`）；本地 `main` 快进同步，分支 `codex/w0-closure` 基于新基线重建；未删除远程分支；`main` 的 `Verify` 运行 `43466381063` 成功。
- **W0-2**：A1 两个准备模块已随 PR #3（`ae13607`）进入 `main`；4 个准备测试文件 39 项通过；A2 的 128 条固定输入摘要重算一致，127 条已跟踪，仅 `PAGE_SECURITY.diff` 按设计保留未跟踪；用户确认接受内部复核（非独立审计）。
- **W0-3**：Overview/Security/Tools 文案改为实际能力（本地数据/可配置/内部服务未接线/运行时未连接），删除 “Prototype · Not connected”“Policy engine not implemented” 等失真描述；README 瘦身并指向推进书；B2 收口文档补充 150→161 计数说明；新增 1 项 Renderer 文案断言。
- **W0-4**：`package.json` 与 lockfile 根条目中 24 个依赖全部固定为已安装精确版本（Electron 44.9.0、React 19.3.1、TypeScript 6.0.3、Vite 8.3.4 等），不改变实际依赖版本；`npm ci --dry-run --offline` 退出 0。
- **W0-5**：Phase 3 流式输出记录为后续版本例外，不阻塞 B3；不以 B2 范围完成代替 Phase 3 整体验收。
- 验证：两套类型检查、`npm run lint`、`npm run test:unit`（36 文件 / 861 项）、`npm test`（隔离 161 项）与 `npm run build` 均退出 0。
- 未推送、未创建 PR、未合并 W0 分支、未进入 B3/B4；`C1 = FAIL`、B3 关闭不变。
- 详见[任务推进书](任务推进书.md)与[台账](实时任务开发记录.md) TRACK-024/TRACK-025。

### 2026-11-14 / 项目复核与任务推进书（文档，待验收）

- 新增[任务推进书](任务推进书.md)：固定当前基线、Phase 0–8 进度矩阵、审查发现 F-01…F-09、单任务标准流程与 W0–W3 任务队列。
- 复核并实跑：`npm run typecheck`、`npx tsc -p tsconfig.electron.json --noEmit`、`npm run lint`、`npm run test:unit`（36 文件 / 860 项）、`npm test`（追加 Node 隔离 161 项）与 `npm run build`，均退出 0；`PAGE_SECURITY.diff` 摘要不变。
- 记录 PR #9 当时为 `OPEN`/`MERGEABLE` 且 CI 成功；随后已合并（见上一条）。未推送、未进入 B3/B4，`C1 = FAIL`、B3 关闭不变。
- 同步更新 `PROJECT_STATUS.json`、台账（TRACK-023）、README 文档入口；未修改业务代码。

### 2026-11-13 / Observation Manifest buildConfiguration 兼容性（PR #9，待合并）

- `electron-observation-manifest.mjs` 接受 `manifestFor()` 产生的两种 build manifest 形状：`infrastructure-only` 与 `isolated-build`。
- `buildConfiguration` 必须是可 `canonical()` 规范化、无 accessor/函数/Symbol/非普通原型且不超过 1 MiB 的普通对象；它继续由 build manifest 的 SHA-256 payload 摘要绑定，不复制到 observation manifest。
- 强制 `mode` 与 `buildConfiguration` 严格对应；未知 mode、额外 payload 键和不一致组合拒绝。
- configuration 边界校验提前到完整 payload 摘要之前；mode/schema/runId 在 canonical 摘要之后读取，避免 accessor 被提前调用。
- 新增 isolated-build create → verify 闭环、篡改、mode 不一致、未知键和非法/超大配置测试；Observation Manifest 共 11 项，Evidence Binding 17 项，完整 isolation 套件 161 项通过。
- PR #9 初始 CI 与审查修正 CI 运行 `43385621288` 均通过（2m17s）；PR 待人工审查合并。未验证真实 Electron 生命周期；`C1 = FAIL`、B3 关闭不变。审查参考见 [Observation Manifest 审查参考](ELECTRON_OBSERVATION_MANIFEST.md)。

### 2026-11-13 / B2 收口验证（已人工验收）

- 新增 `npm run test:electron-b2-e2e`：真实 Electron Main 入口、构建后的 Renderer/Preload、临时 profile、实际 Models UI 和本机 Ollama `qwen2.5:3b` 的端到端验证。
- 覆盖真实成功提示（`AETHER_OK`，9 字符、未截断）、4097 字符/额外字段/非法 id 拒绝、同模型并发 `CONFLICT`、取消 `PROVIDER_CANCELLED`、关闭端口 `PROVIDER_UNAVAILABLE`、畸形响应固定错误与原文不泄露、真实 Windows `safeStorage` 测试凭据绑定/删除、未注册窗口 `FORBIDDEN`。
- 新增 `npm run test:electron-b2-packaged`：复制真实 Electron 发行目录并在 `resources/app` 加载构建产物，不覆盖 `app.isPackaged`；`packagedRuntime=true`，同一矩阵退出 0。它是可运行打包目录，不是安装器/asar/签名产物。
- 退出后扫描临时 SQLite 与凭据文件，确认提示词、响应和明文测试密钥未落盘；E2E 与打包目录验证均退出 0。
- 回归：`npm test` 36 文件 / 860 项 + 隔离 150 项、两套类型检查、Lint、构建通过；`main` 的 `Verify` 运行 `43359175830` 成功。PR #6 首轮 CI 暴露既有 1001 条审计记录测试的 5 秒默认超时问题，已将该测试显式设为 15 秒，不改变断言；打包目录验证提交 `6cf17c6` 的最终 `Verify` 运行 `43364052622` 成功。
- 用户于 2026-11-13 批准合并 [PR #6](https://github.com/Fligymm/AetherAgentStudio/pull/6)，并确认 B2-8 与 B2 收口人工验收通过；B2 按已定义范围完成。仍未验证安装器/asar/签名产物、真实云端、真实用户凭据/profile；120 秒 UI 超时由 50 ms 服务测试覆盖，未真实等待。详见 [B2 收口验证](B2_CLOSURE_VALIDATION.md)。C1 FAIL、B3 关闭。

### 2026-11-13 / B2-8 一次性模型调用（已合并，已人工验收）

- 新增严格 `model:invoke`/`model:cancel-invocation` 契约：Renderer 只能提交已保存 `modelConfigId` 与最大 4096 字符提示，不能提交 URL、认证头、模型名或额外字段。
- Main-only `ModelInvocationService` 与协调器：同一模型最多一个在途调用，支持 120 秒超时、取消、固定错误映射、端点准入和按需凭据读取；不返回原始 Provider 数据、URL、引用或密钥。
- `NodeHttpTransport` 扩展有界 `POST`（请求体最大 64 KiB、精确 `Content-Length`、不跟随重定向）；OpenAI-compatible 调用 `/chat/completions`，Ollama 调用 `/api/chat`，响应上限 256 KiB。
- 公开结果只含 `providerType`、`modelName`、最大 16384 字符文本、`truncated`、`latencyMs` 和完成时间。
- Models UI 增加 Prompt 面板、Run/Cancel/Close、固定错误和截断提示；提示词/响应不持久化，响应按文本渲染。
- 新增 34 项定向测试（6 文件 / 139 项）；完整 Vitest 36 文件 / 860 项、两套类型检查、`npm run lint`、`npm run build` 通过。新增 `npm run test:model-invocation:local`，真实 `qwen2.5:3b` 返回 `AETHER_OK`，退出 0。
- B2-7 的 PR #4 已合并到 `main`（`bf7a089`）；B2-8 的 [PR #5](https://github.com/Fligymm/AetherAgentStudio/pull/5) 已合并到 `main`（`5544dc7`）并已人工验收通过；B2 收口验证已执行并已人工验收，未进入 B3/B4。详见 [一次性模型调用](MODEL_INVOCATION.md) 与 [B2 收口验证](B2_CLOSURE_VALIDATION.md)。

### 2026-11-13 / B2-7 真实 safeStorage 隔离 Smoke（已人工验收）

- 新增 `scripts/electron-safe-storage-smoke.mjs` 和探针脚本：使用临时工作区 profile、一次性随机引用/测试密钥，启动两个真实 Electron 进程。
- 第一个进程通过生产凭据存储与 `CredentialService.save` 写入并校验密文不含明文；第二个进程重开同一 SQLite/profile，读取并解绑，校验 `credentialBound=false`、数据库引用和密文条目消失、再次解绑幂等。
- 新增 `npm run test:electron-safe-storage`，核心输出为固定布尔标志，另含仅用于跨进程编排的临时模型 UUID/版本；不含密钥、凭据引用或密文。不读取真实用户 profile，不写真实凭据，不发网络请求。
- 命令退出 0；Vitest 仍为 34 文件 / 826 项，Node 隔离套件 150 项。该 Smoke 不替代真实模型、打包应用或完整端到端验证；B2-7 已人工验收。

### 2026-11-13 / ESLint 扫描范围修正

- `npm run lint` 不再扫描未跟踪的 DSH 浏览器插件目录 `tools/dsh-status-badge/**`；该插件使用宿主提供的 `window` 全局，不是 Aether 应用构建的一部分。
- 只排除该具体工具目录，不关闭应用规则、不修改或删除未知文件；`npx eslint src tests` 仍通过。
- 范围说明见 [LINT_SCOPE.md](LINT_SCOPE.md)；`npm run lint` 退出 0。

### 2026-11-12 / B2-6 凭据状态可见性（已人工验收）

- `PublicModelConfig` 增加只读布尔 `credentialBound`；Main 投影时由内部 `credentialRef` 计算，布尔值不含引用或密钥。
- 绑定/替换后为 true，解绑、无绑定或目标字段变化后为 false；公开模型、列表和凭据结果保持一致。
- Models UI 显示 “Credential saved”/“No credential saved”，不渲染引用、密钥或存储路径。
- 严格公开 Schema、IPC、Preload 和测试同步要求布尔字段；额外字段继续拒绝，内层与外层布尔不一致的凭据结果也拒绝。
- 新增 1 项 Renderer 测试并扩展共享/服务/IPC/持久化断言；定向 6 文件 / 252 项、完整 34 文件 / 826 项、两套类型检查、构建和目标 ESLint 通过。未写真实凭据、未发起真实模型请求；该切片随后已人工验收。

### 2026-11-12 / B2-5b 凭据文件持久化验证（已人工验收）

- 新增临时 SQLite + `FileCredentialStore` + 测试用可逆变换的持久化测试，覆盖保存后重启读取、替换、解绑、重开和幂等删除；不代表真实 `safeStorage` 验证。
- 目标字段变化时继续只清除绑定，**不自动删除旧密文**；用户已确认保留旧凭据的可恢复性，孤儿密文仍是已知限制。
- 加密不可用时保存失败关闭，模型版本和绑定不变。
- 新增 3 项测试；定向 1 文件 / 3 项、完整 34 文件 / 825 项、两套类型检查、构建和目标 ESLint 通过。未写真实凭据、未发起真实模型请求；该切片随后已人工验收。

### 2026-11-12 / B2-5a 凭据保存/替换/解绑 IPC/Preload/UI（已人工验收）

- 新增 `credential:save`/`credential:delete` 严格契约，结果只返回公开模型和 `credentialBound`，不接受或返回 `credentialRef`、认证头或额外字段。
- 新增 Main-only `CredentialService`：先写加密存储再按 `expectedVersion` 更新数据库引用；数据库失败清理新密文，旧密文清理失败不回滚成功绑定；解绑先移除引用再尽力删除密文。
- 生产装配让凭据服务与 Provider 连接测试共享同一个 `safeStorage` 存储实例；Repository 仅新增内部引用更新方法，业务库仍只存 `credential:<uuid>`。
- Models UI 增加密码输入、保存/移除/取消、固定公开错误和成功提示；成功或取消后清除输入，密钥不进入模型草稿。
- 新增 17 项测试（生命周期 9、共享 IPC 3、Preload 2、Renderer 3）；定向 4 文件 / 134 项、完整 33 文件 / 822 项、两套类型检查、目标 ESLint 和构建通过。测试仅使用 `MemoryCredentialStore` 和临时 SQLite，不写真实凭据、不发起真实模型请求；该切片随后已人工验收。

### 2026-11-12 / B2-4 模型配置管理 IPC/Preload/UI（已人工验收）

- 新增 `model:create`/`model:update`/`model:delete` 共享 IPC 契约，复用严格 ModelConfig Schema、可信 sender 和 `expectedVersion`；凭据引用不能由 Renderer 提交。
- Models UI 增加创建/编辑/删除表单、Provider/端点/模型名/能力声明编辑和列表刷新；删除要求确认，失败显示固定公开错误。
- 删除继续受凭据绑定和 Agent 引用保护；目标变更会清除既有凭据引用，凭据输入、绑定、轮换和删除仍未开放。
- 新增 9 项测试（共享 IPC 4、Preload 2、Renderer 3）；完整 32 文件 / 805 项、两套类型检查和 `npm run build` 通过；全量 Lint 仍被既有未跟踪工具文件阻断。

### 2026-11-12 / B2-3 Provider 连接测试 IPC/Preload/UI（已人工验收）

- 新增 `provider:test-connection`/`provider:cancel-test` 共享 IPC 契约；两个入口都只接受 `{ modelConfigId }`，拒绝 URL、认证头、密钥和额外字段。
- 新增 Main `ProviderConnectionCoordinator`：同一模型仅允许一个在途测试，重复请求返回 `CONFLICT`，取消通过 AbortSignal 传递且幂等；已取消的测试即使底层返回成功也不报告成功。
- 新增 Preload 白名单方法及请求/结果校验；Models UI 逐模型提供测试/取消、加载、成功、失败和取消状态，只显示固定公开错误文案。
- 新增 28 项测试（共享契约 3、Main 协调器/处理器 19、Preload 3、Renderer 3）；完整 32 文件 / 796 项、两套类型检查通过；`npx eslint src tests` 通过，全量 Lint 仍被既有未跟踪工具文件阻断。
- 未提供凭据输入/替换/删除、模型新增/编辑或真实模型请求；测试使用 fake tester 和本地回环 mock。B2-3 已人工验收，B2 尚未整体完成。

### 2026-11-12 / B2-2 Provider 适配与连接测试服务（已人工验收）

- 新增固定解析地址的 HTTP(S) GET 传输：只连接已校验 IP、保留 Host/SNI、不使用代理、不跟随 3xx、默认校验 TLS、支持超时/取消和 256 KiB 响应上限。
- 新增 OpenAI-compatible `/models` 与 Ollama `/api/tags` 适配器；只在配置了凭据时向 OpenAI-compatible 发送 Bearer，Ollama 不发送认证头。
- 新增 Main-only `ProviderConnectionService`：按 `modelConfigId` 读取模型、执行端点准入、读取并校验 `credentialRef`、调用适配器，结果不含 URL、密钥或原始响应。
- 新增 39 项定向测试（传输 8、适配器 16、连接服务 15）；完整 31 文件 / 768 项、两套类型检查通过。B2-2 文件 ESLint 通过；全量 Lint 被既有未跟踪工具文件阻断。
- 测试只连接本机回环 mock server，未发起真实云端/本地模型请求，未写真实凭据；B2-2 范围未接 IPC/Preload/UI，后续 B2-3 已接入。B2-2 已人工验收，B2 尚未整体完成。

### 2026-11-12 / B2-1 模型 Provider 安全基础（已人工验收）

- 新增共享 Provider 连接测试、失败分类、公开错误映射、凭据引用与密钥格式契约；新增 7 个固定公开错误码。
- 新增 Main 侧端点/DNS 准入：云端仅公网 IPv4/IPv6，Ollama 仅回环，拒绝私网、保留、链路本地、组播和文档地址；不发起真实请求。
- 新增凭据存储抽象、内存实现、加密文件实现与 Electron `safeStorage` 适配；文件仅保存 base64 密文，损坏/加密不可用失败关闭，业务库仍只存引用。
- 新增 77 项定向测试（共享 5、端点 53、凭据 19）；完整 28 文件 / 729 项、两套类型检查和 Lint 通过。
- 未接 IPC/Preload/UI，未发起真实模型/DNS/网络请求，未创建或读取真实凭据，未提交、推送或创建 PR。B2-1 已人工验收通过，B2 尚未整体完成。

### 2026-11-12 / B1-17 Agent 删除（B1 冻结，待最终人工验收）

- Main-only AgentService/Repository 删除要求 `expectedVersion`；单事务先删除历史快照再删除当前定义，失败或冲突不改变数据。
- Repository 复用严格 `agentDeleteRequestSchema`；UI 明确确认后调用 `agent:delete`，成功后刷新列表，失败保留编辑内容并显示统一错误。
- 新增 11 项删除回归（服务层 4、IPC 契约 2、Preload 边界 2、Renderer 确认/刷新/失败 3）；完整 25 文件 / 631 项、两套类型检查和 Lint 通过。
- 未执行真实 Agent 删除、真实 Electron、构建或完整 Node 隔离套件；未提交、推送或创建 PR。B1 仍冻结，待最终人工验收。

### 2026-11-12 / B1-16 Agent 写入 UI 收口（待人工验收）

- 保存成功后重新加载当前筛选页，使版本、名称和描述来自持久化结果。
- 保存失败或版本冲突时保留编辑内容并显示统一错误提示；不新增高级编辑、批量操作或运行能力。

### 2026-11-12 / B1-15 Agent 写入 IPC/UI（待人工验收）

- 新增受控 `agent:create`/`agent:update` IPC，复用 AgentService、严格 Schema、可信 sender 和 `expectedVersion` 冲突保护。
- UI 仅允许编辑已加载 Agent 的名称与描述；创建按钮、删除、运行、工具调用和凭据仍未开放。
- 当时记录为 25 文件 / 620 项测试、两套类型检查和 Lint 通过，待人工验收。

### 2026-11-12 / B1-14 模型与设置 UI/IPC（已人工验收）

- 模型只读列表及设置初始化/版本化更新接入 Main/Preload 白名单；更新携带 `expectedVersion`，成功后以服务端版本覆盖本地状态。
- 页面显示加载、不可用、失败和保存中状态；模型写入、凭据、连接测试和真实模型请求仍未开放。
- 当时记录为 25 文件 / 620 项测试、两套类型检查和 Lint 通过。

### 2026-11-12 / B1-3 模型与设置持久化（待人工审查）

- 新增 v4 增量迁移及 Main-only Repository/Service，支持模型创建/读取/版本更新和设置初始化/读取/版本更新。
- 参数化 SQL、事务与 expectedVersion 防止旧版本覆盖；公开返回不含凭据引用，模型目标变化清除绑定。
- 最终 Vitest 22 文件/567 项通过，新增 19 项；两套无写出类型检查及 Lint 通过。首轮两处旧版本断言失败已如实记录并修正。
- 未执行真实用户库迁移、Electron/Smoke、构建或完整隔离套件；下次应用启动会尝试 v4。未接 IPC/UI、未提交或推送。

### 2026-11-12 / B1-2 模型配置与设置契约（待人工审查）

- 新增模型草稿/存储/更新契约及不含凭据引用的公开投影；API Key 等额外字段拒绝。
- 增加保守 URL 配置准入，不发起连接或声称已防御 DNS/重定向 SSRF；设置仅覆盖当前 UI 偏好，禁止权限覆盖字段。
- 统一 Agent/模型/设置 UUID、时间与版本规则；新增 106 项测试，本轮完整 Vitest 548 项及两套类型检查/Lint 通过。首轮 Lint 问题已修正，未隐藏失败记录。
- 未实施迁移、持久化、IPC、UI、模型连接或凭据存储；未提交/推送，C1/B3 不变。

### 2026-11-12 / B1-1 Agent 业务契约（待人工审查）

- 用户已局部验收 `116d6b3`、`b32e2ae`，并要求按规划继续；本轮在 `codex/b1-agent-contracts` 推进 B1 的 Schema 子切片。
- 新增草稿、完整定义、带 expectedVersion 更新请求、Agent/版本绑定快照和 64 KiB JSON 导入校验；不授予工具/策略权限，不回显原始导入错误。
- 新增 70 项测试；本轮 Vitest 18 文件/442 项通过，准备层定向 30 项、两套无输出类型检查及 Lint 通过。
- 未变更迁移、SQLite、IPC、UI 或 Runtime；未重跑完整 Node 隔离套件、未执行真实构建/Electron/网络/清理、未提交或推送。产品持久化尚不可用，C1/B3 状态不变。

### 2026-11-12 / A1 最小复核与 A2 本地证据整理

- 最小复核两个 A1 模块及对应测试，未发现阻止本地证据整理的新问题；同一代理复核，不代表独立审计或人工验收。
- 复跑 30 项准备层测试、两个类型检查及 Lint，均退出 0；新增 128 个固定输入的 SHA-256/字节数/Git 状态清单及实际命令输出。
- 新增审查/基线报告，明确 3 份更新文档及 2 份新增证据的自引用排除、未跟踪成果分组、提交依赖及验证边界。
- 本轮未修改业务代码，未提交、推送、构建或运行 Electron；C1 FAIL、B3 关闭不变。A2 尚未形成提交/PR，不能宣称交付验收完成。

### 2026-11-12 / A1 隔离准备契约修复（待人工验收）

- 工作区摘要匹配只返回 MATCHED，构建与执行授权始终为 false。
- 进程树准备层拒绝根 PID 错配、重复/断链/循环后代；来源标签不再提升为独立身份或停止证明。
- 回归先行：旧实现 25 项中 11 项失败；修复后相关 4 文件共 30 项通过。类型检查、Main 类型检查及 Lint 通过。
- 本地独立分支 `codex/a1-isolation-contract-hardening`；保留所有既有未提交成果，未推送或创建 PR。
- 未执行完整测试、构建、Electron/数据库 Smoke 或真实进程实验；C1 FAIL、B3 关闭不变。

### 2026-11-12 / 项目状态复核与后续规划

- 校正 README、阶段路线和开发台账，区分产品 Phase 0–8、工具安全专项和人工验收。
- 新增开发规划，按隔离准入、业务数据、模型、Agent、Runtime、安全及发布拆分验收条件。
- 当前静态检查通过：`npm run typecheck`、`npm run lint`、Main `tsc --noEmit`；4 个准备测试文件共 11 项通过。不是完整测试或真实 Electron 验证。
- 记录两个待复核问题：仅摘要匹配返回构建授权标记；缺失或错配根身份仍归一化为停止证据。未修改相关实现。
- 保持 C1 FAIL、B3 关闭；不构成阶段验收、发布许可或新功能交付。

### 2026-10-18 / 阶段定义统一

- 将 Phase 0 明确为文档基线与首次提交准备。
- 将 Electron + React + TypeScript + Vite 最小工程初始化、依赖锁定和构建验证统一归入 Phase 1。
- 保留既有 UI、持久化、模型、Runtime、安全和发布规划。

### Phase 0 / 工程基线

- 补全项目 README 和根目录 AGENTS.md。
- 建立 PRD、架构、安全、测试计划和 Codex 阶段任务文档。
- 明确 Electron/React/TypeScript/Vite 的进程边界和安全规则。
- 增强 `.gitignore`，排除依赖、构建产物、密钥、数据库和本地用户数据。

### Phase 0 当时的未实现项（历史记录）

以下为早期基线，不代表 2026-11-12 工作区现状；当前实现和限制见[开发台账](实时任务开发记录.md)。

- 未初始化 npm 依赖或 lockfile。
- 未创建可运行 Electron 应用。
- 未实现 Agent Runtime、工具执行、权限审批、SQLite 或真实模型调用。
- 未执行类型检查、Lint、测试、构建或 Windows 安装验证。
