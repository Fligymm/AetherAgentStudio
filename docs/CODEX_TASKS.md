# Codex 阶段任务

状态：执行路线，未开始后续阶段。

## Phase 0（本次）：文档基线与首次提交准备

完成 README、AGENTS、架构/安全/测试文档、目录规划、忽略规则、文档一致性审查和首次提交清单。不得初始化工程、安装依赖、编写可运行应用、执行构建或测试，也不得实现业务功能。

## Phase 1（下一阶段，需人工批准）：最小可运行工程初始化

初始化并锁定 Electron + React + TypeScript + Vite 最小工程；安装并锁定依赖；配置开发脚本、TypeScript、Lint、测试和构建；验证主进程、preload、renderer 的最小安全边界；交付可复核命令结果。UI 原型及设计系统仍按既有 Phase 1 规划逐步展开。

## 后续顺序

1. 基础 UI 壳与设计令牌。
2. SQLite Repository 与迁移。
3. Provider 接口、云端/Ollama 连接测试。
4. Agent Schema、CRUD 与版本。
5. Runtime、工具注册和审批闭环。
6. 安全强化、审计、Windows 打包和发布验收。

每阶段开始前检查 Git 和文档；每阶段结束后运行对应测试并等待人工验收。不得自动跳入下一阶段。
