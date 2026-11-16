# Aether Agent Studio

Windows 优先的 AI Agent 桌面应用，目标技术栈为 Electron + React + TypeScript + Vite。

## 当前阶段

截至 **2026-11-15**，项目已具备可运行桌面骨架、受控 IPC、SQLite 持久化（Agent、模型配置、设置）、Provider 连接测试、凭据安全存储和一次性模型调用；B1、B2、B3 配置闭环已按已定义范围人工验收。界面默认中文（`zh-CN` 显示适配层），测试环境保持英文。**A3 已人工验收通过（per-user NSIS）**；正式签名因成本暂缓，默认未签名 + SHA-256 清单；**C1 已通过人工验收（PASSED / ACCEPTED）**。

阶段 0 稳定化已完成：单实例锁、CI build/isolation/package dry-run、状态文档同步。尚未形成产品闭环：Phase 4 的 Agent 配置闭环已验收并合并到 `main`，但 Agent Runtime、运行记录、真实工具执行和 B4 审批仍未开放。隔离专项为 **C1 = PASSED / ACCEPTED（人工验收）、B3 Runtime 关闭、A3 = ACCEPTED（per-user NSIS）**；W2-0 已完成 2 次单次 + 3 次矩阵 + 10 次/并发 2 矩阵真实生命周期夹具实验（含 journal、Job Object 活动进程计数与强制终止路径），并补 Job Object 子进程残留注入矩阵 10/10、数据库层损坏矩阵 10/10、Electron 启动数据库损坏矩阵 10/10、双实例重叠探针 10/10 对与完整生命周期双实例 1/1 对。`ToolRuntime` 已装配到真实 Main/IPC（默认空注册表、零权限 renderer、`tool:list`/`tool:execute`/`tool:cancel` 默认拒绝与协作取消、启动 open-intent 只报告），生产 Startup 仅在 B3 单工具例外下注册 `text.normalize`（零权限/零副作用纯函数）；C1-only `c1.effect` 默认关闭、仅显式 C1 环境注册；除该工具外生产工具目录仍为空，完成审计与 journal 已同事务，但 effect 前审计/外部 effect 仍需对账；P0-2 已补取消/超时 IPC 合同，尚无生产工具上的真实取消/超时证据；P0-3 已补 Main-only 人工对账接口（不自动重放/补偿），尚无真实 OS 对账证据；P1-1 已补单次临时标准用户/ACL 证据（PASS；DB 可写、app/electron RX、userData/session M、无 Everyone），但仍无安装包/真实用户/失败注入；P1-2 已补残留注入矩阵（control 无残留；四类残留被测试探针检测但无生产显式清理；blocker 阻止退出并保留现场），仍无生产清理/安装包/真实用户/失败注入；P2-1 已补首个零权限工具及真实 handler→Policy→Audit→Journal 装配级证据，但无真实 Electron UI 调用；P2-2 已补便携 ASAR；A3 已用未签名 NSIS 完成 per-user 安装/升级/卸载/重装验证；正式签名因成本暂缓，默认**未签名安装包 + SHA-256 校验清单**，该签名策略已于 2026-11-15 **人工验收通过**，并保留 `AAS_CODE_SIGNING` 可选正式签名路径。C1 已人工验收通过（PASSED / ACCEPTED），见 [C1 补齐进展](docs/C1_CLOSURE_REPORT.md)。10 次矩阵最终 10/10 PASS，但并发只到 worker 级、run 窗口未稳定重叠；完整生命周期双实例仅 1 对且构建串行/无 Job。W2-0 夹具仍是管理员/Low Integrity，P1-1/P1-2 是隔离探针，均不足以关闭门禁；PR #9 已合并（`0dda8ed`），B3 合并至 `153c288`。C1 控制面与剩余缺口见 [C1 控制面](docs/C1_CONTROL_PLANE.md)，P1-1 标准用户/ACL 证据见 [P1-1 报告](docs/P1-1_STANDARD_USER_ACL_REPORT.md)，P1-2 残留证据见 [P1-2 报告](docs/P1-2_ELECTRON_RESIDUE_REPORT.md)，P2-1 首工具证据见 [P2-1 报告](docs/P2-1_FIRST_TOOL.md)，P2-2 便携 ASAR 证据见 [P2-2 报告](docs/P2-2_PHASE7_PACKAGING_REPORT.md)，矩阵证据见 [3 次矩阵](docs/evidence/w2-0/w20m-job-20261114b/README.md)、[10 次/并发 2 PASS](docs/evidence/w2-0/w20m-ten-20261114e/README.md)、[子进程残留注入](docs/evidence/w2-0/w20m-straggler-20261114a/README.md)、[数据库层损坏矩阵](docs/evidence/w2-0/w20m-db-20261114a/README.md)、[Electron 启动数据库损坏矩阵](docs/evidence/w2-0/w20m-db-lifecycle-20261114a/README.md)、[双实例重叠探针](docs/evidence/w2-0/w20m-overlap-20261114a/README.md) 与 [完整生命周期双实例](docs/evidence/w2-0/w20m-overlap-lifecycle-20261114a/README.md)。

- 当前进度、审查发现与 W0–W3 任务队列：[任务推进书](docs/任务推进书.md)
- 中文显示语言说明：[中文显示](docs/I18N_ZH.md)
- Windows 签名策略：[Windows 签名策略](docs/WINDOWS_SIGNING_POLICY.md)
- 签名策略证据：[未签名构建与 SHA-256 证据](docs/evidence/signing-policy/README.md)
- 签名与发布 RC 计划：[签名/发布计划](docs/RELEASE_SIGNING_PUBLISH_PLAN.md)
- v0.1.0 已发布：[GitHub Release v0.1.0](https://github.com/Fligymm/AetherAgentStudio/releases/tag/v0.1.0)
- v0.1.0 发布说明：[v0.1.0 release notes](docs/releases/v0.1.0.md)
- A3/Phase 7 记录与阻断：[A3/Phase 7 记录](docs/A3_PHASE7_INSTALLER_PLAN.md)
- W2 执行任务卡、状态板与推进记录：[W2 任务推进书](docs/W2_TASKBOOK.md)
- 阶段状态与验证记录：[开发状态台账](docs/实时任务开发记录.md)
- 机器可读状态：[PROJECT_STATUS.json](docs/PROJECT_STATUS.json)

## 设计目标

- 支持云端 OpenAI-compatible API 与本地 Ollama。
- Agent 配置、运行、版本和审计记录本地持久化。
- Renderer 与 Electron 主进程严格隔离，IPC 参数全部校验。
- 工具调用默认拒绝，统一经过权限策略和必要的人工审批。
- Windows 10/11 优先，保持可测试、可审计、可维护。

## 目录规划

```text
src/
  electron/       Electron main/preload、IPC 与桌面适配
  renderer/       React UI 原型、页面及组件
  shared/         进程间共享的类型、Schema 和无副作用协议
docs/             产品、架构、安全、测试与任务文档
tests/            单元、集成、安全和端到端测试（按阶段建立）
```

## 文档入口

- [项目需求](docs/PRD.md)
- [架构设计](docs/ARCHITECTURE.md)
- [安全基线](docs/SECURITY.md)
- [测试计划](docs/TEST_PLAN.md)
- [阶段任务](docs/CODEX_TASKS.md)
- [开发状态与验证台账](docs/实时任务开发记录.md)
- [任务推进书](docs/任务推进书.md)
- [W2 任务推进书（执行版）](docs/W2_TASKBOOK.md)
- [后续开发规划](docs/DEVELOPMENT_PLAN.md)
- [变更记录](docs/CHANGELOG.md)
- [既有完整设计任务书](docs/开发任务书.md)

## 开发原则

修改前先检查相关文档和 Git 状态；只修改当前任务需要的文件；不以删除成果、跳过测试或伪造结果来取得“通过”。任何未人工验收的阶段都不得宣称完成。

## 阶段口径

产品进度按[原始任务书](docs/开发任务书.md)的 Phase 0–8 记录。工具安全专项的 Phase 3/4/4.5 不等于产品的模型适配、Agent 创建阶段；自动化通过与局部修复验收均不能代替产品阶段整体验收。

## 本地开发

标准检查（不启动真实 Electron，不写用户数据）：

```powershell
npm run typecheck
npx tsc --noEmit -p tsconfig.electron.json
npm run lint
npm run test:unit
npm test
npm run build
```

隔离套件会检测运行期间的工作区变化，需在停止编辑后顺序执行。以下命令会启动真实 Electron 或访问本机 Ollama，必须在任务授权范围内运行：

```powershell
npm run test:electron-safe-storage
npm run test:model-invocation:local
npm run test:electron-b2-e2e
npm run test:electron-b2-packaged
```

副作用、输出目录和授权边界见[测试入口说明](docs/TEST_RUNNERS.md)与[任务推进书](docs/任务推进书.md)第 8 节。
