# Aether Agent Studio

Windows 优先的 AI Agent 桌面应用，目标技术栈为 Electron + React + TypeScript + Vite。

## 当前阶段

截至 **2026-11-14**，项目已具备可运行桌面骨架、受控 IPC、SQLite 持久化（Agent、模型配置、设置）、Provider 连接测试、凭据安全存储和一次性模型调用；B1、B2 已按已定义范围人工验收。

尚未形成产品闭环：Phase 4 的 Agent 配置闭环（手工创建+模板、portable 导入/导出、受控自然语言生成）已验收并合并到 `main`，但 Agent Runtime、运行记录、工具生产装配和 Windows 安装器仍未实现。隔离专项仍为 **C1 = FAIL、B3 关闭、A3 未通过**；W2-0 已完成 2 次单次 + 3 次矩阵 + 10 次/并发 2 矩阵真实生命周期夹具实验（含 journal、Job Object 活动进程计数与强制终止路径），并补 Job Object 子进程残留注入矩阵 10/10、数据库层损坏矩阵 10/10、Electron 启动数据库损坏矩阵 10/10、双实例重叠探针 10/10 对与完整生命周期双实例 1/1 对。`ToolRuntime` 已装配到真实 Main/IPC（空注册表、零权限 renderer、`tool:list`/`tool:execute` 默认拒绝、启动 open-intent 只报告），但生产工具目录为空，审计/effect 仍非原子。10 次矩阵最终 10/10 PASS，但并发只到 worker 级、run 窗口未稳定重叠；完整生命周期双实例仅 1 对且构建串行/无 Job。夹具仍是管理员/Low Integrity，不足以关闭门禁；PR #9 已合并（`0dda8ed`），B3 合并至 `153c288`。C1 控制面与剩余缺口见 [C1 控制面](docs/C1_CONTROL_PLANE.md)，矩阵证据见 [3 次矩阵](docs/evidence/w2-0/w20m-job-20261114b/README.md)、[10 次/并发 2 PASS](docs/evidence/w2-0/w20m-ten-20261114e/README.md)、[子进程残留注入](docs/evidence/w2-0/w20m-straggler-20261114a/README.md)、[数据库层损坏矩阵](docs/evidence/w2-0/w20m-db-20261114a/README.md)、[Electron 启动数据库损坏矩阵](docs/evidence/w2-0/w20m-db-lifecycle-20261114a/README.md)、[双实例重叠探针](docs/evidence/w2-0/w20m-overlap-20261114a/README.md) 与 [完整生命周期双实例](docs/evidence/w2-0/w20m-overlap-lifecycle-20261114a/README.md)。

- 当前进度、审查发现与 W0–W3 任务队列：[任务推进书](docs/任务推进书.md)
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
