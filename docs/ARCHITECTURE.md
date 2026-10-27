# 架构基线

状态：设计决策，尚未实现。

## 技术决策

- 桌面容器：Electron；渲染层：React + TypeScript；构建：Vite。
- 主进程负责窗口、IPC、存储、模型适配和权限入口；Renderer 只负责 UI 和受限 API 调用。
- 共享层放置类型、Zod Schema 和协议，不放置 Node 专属能力。
- 应用服务、Runtime、Policy、Tool Registry、Audit 和 Repository 分层，禁止 UI 直接调用基础设施。
- SQLite 通过 Repository 与版本化迁移访问；密钥只保存安全存储引用。
- Phase 2-A 基础设施使用 Main 进程内置 `node:sqlite`，数据库位于 `userData/data/aether.sqlite`；Renderer 不接触连接。

## 目录规划

```text
src/electron/main/       主进程生命周期、窗口、IPC 注册
src/electron/preload/    contextBridge 暴露的最小 API
src/electron/services/   应用服务、模型、策略、审计、存储
src/renderer/             React 页面、组件和状态
src/shared/               类型、Schema、错误码和 IPC 契约
tests/unit/               纯逻辑测试
tests/integration/        服务与 SQLite/适配器测试
tests/e2e/                Electron 用户流程
```

## 关键边界

Renderer 不接触 Node API；IPC 每个入口先 Schema 校验再授权；Runtime 不自行放行工具；Policy Engine 出错时失败关闭；模型供应商通过统一 Provider 接口隔离。

## 尚未实现

上述目录和接口是规划，不代表当前已有可运行模块。Phase 1 只建立最小启动、类型检查、Lint、测试和构建闭环。
