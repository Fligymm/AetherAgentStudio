# Aether Agent Studio

Windows 优先的 AI Agent 桌面应用，目标技术栈为 Electron + React + TypeScript + Vite。

## 当前阶段

本仓库处于 **Phase 1：最小可运行工程初始化**。已建立 Electron + React + TypeScript + Vite 骨架、受控 Preload IPC、基础暗色 UI、类型检查、Lint、Vitest 和生产构建闭环。真实模型、Agent Runtime、工具执行和 SQLite 仍未实现。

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
  renderer/       React UI（后续建立）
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
- [变更记录](docs/CHANGELOG.md)
- [既有完整设计任务书](docs/开发任务书.md)

## 开发原则

修改前先检查相关文档和 Git 状态；只修改当前任务需要的文件；不以删除成果、跳过测试或伪造结果来取得“通过”。任何未人工验收的阶段都不得宣称完成。

## Phase 1 预览

人工验收并完成 Phase 0 首次提交准备后，进入 **Phase 1：最小可运行工程初始化**，使用锁定的 Node/npm 依赖建立 Electron + React + TypeScript + Vite 骨架，验证开发启动、类型检查、Lint、单元测试和生产构建，再进入业务模块。

## 本地开发

```powershell
npm ci
npm run dev
npm run typecheck
npm run lint
npm test
npm run build
```

`npm run dev` 需要 Electron 平台二进制可用；在受限网络环境中可能需要先完成 Electron binary 下载。
