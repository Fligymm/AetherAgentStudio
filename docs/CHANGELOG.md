# 变更记录

## Unreleased

### 2026-10-18 / 阶段定义统一

- 将 Phase 0 明确为文档基线与首次提交准备。
- 将 Electron + React + TypeScript + Vite 最小工程初始化、依赖锁定和构建验证统一归入 Phase 1。
- 保留既有 UI、持久化、模型、Runtime、安全和发布规划。

### Phase 0 / 工程基线

- 补全项目 README 和根目录 AGENTS.md。
- 建立 PRD、架构、安全、测试计划和 Codex 阶段任务文档。
- 明确 Electron/React/TypeScript/Vite 的进程边界和安全规则。
- 增强 `.gitignore`，排除依赖、构建产物、密钥、数据库和本地用户数据。

### 尚未实现

- 未初始化 npm 依赖或 lockfile。
- 未创建可运行 Electron 应用。
- 未实现 Agent Runtime、工具执行、权限审批、SQLite 或真实模型调用。
- 未执行类型检查、Lint、测试、构建或 Windows 安装验证。
