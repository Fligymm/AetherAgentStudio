# Phase 2-A SQLite 基础设施报告

日期：2026-10-27。状态：实现和自动化验证已执行，等待人工验收。

## 实现范围

- 使用 Node.js 内置 `node:sqlite`，未安装或修改任何依赖。
- 数据库位置为 `app.getPath('userData')/data/aether.sqlite`。
- Main 初始化数据库后才创建主窗口。
- 初始化失败保持 failed 状态，不切换内存数据库、不删除或重建已有文件。
- 退出时通过 `before-quit` 关闭连接。
- 迁移记录保存在 `schema_migrations`，当前初始迁移版本为 1。
- 每个迁移使用 `BEGIN IMMEDIATE`、迁移记录写入和 `COMMIT`；失败回滚。
- 已应用迁移使用名称和 checksum 检测不兼容变更。
- 未新增数据库 IPC、任意 SQL IPC、Preload 数据库 API 或业务 CRUD。

## 文件职责

- `src/electron/main/database/database-manager.ts`：连接生命周期、路径、状态、初始化和关闭。
- `src/electron/main/database/database-errors.ts`：内部数据库错误原因，不向 Renderer 暴露细节。
- `src/electron/main/database/database-types.ts`：迁移契约。
- `src/electron/main/database/migration-runner.ts`：迁移排序、兼容性检查、事务和回滚。
- `src/electron/main/database/migrations.ts`：当前初始迁移。
- `src/electron/main/main.ts`：接入启动和退出生命周期。
- `tests/database/*`：初始化、迁移、回滚、兼容性和 Renderer 边界测试。

## 实际验证

- Node `v24.18.0` 可加载 `node:sqlite`，`DatabaseSync` 和 `StatementSync` 存在。
- TypeScript 类型检查：通过。
- Lint：通过。
- 数据库测试：3 个文件、7 项通过。
- 全量测试：8 个文件、135 项通过。
- 生产构建：通过。
- 现有 Electron 开发模式 smoke：通过。
- 现有 Electron `--file` smoke：通过；这些 smoke 验证数据库接入后主窗口仍能启动、页面渲染、IPC 和页面安全断言保持正常，但没有直接断言数据库文件内容。
- Vite 既有 config loader 扩展名警告仍存在。

## 未验证和风险

- 用户提供的 Electron 内嵌 Node `24.22.0` 与本地探测到的普通 Node `24.18.0` 不一致；本地 Electron CLI 专用探测 harness 未能在 `app.whenReady()` 前进，已删除该不可靠临时脚本，未将其结果计为通过。
- 当前真实 Electron smoke 间接验证 Main 接入后的窗口启动，但正式打包环境、安装路径和用户数据升级尚未验证。
- `DatabaseSync` 是同步 API；当前只用于短初始化和迁移。未来长查询或大批量操作需要重新评估 Worker。
- 初始迁移只建立迁移基础表和版本标识，尚未建立 Agent、ModelConfig、RunRecord 等业务表。
- 数据库初始化失败时当前策略是记录固定原因并不创建主窗口；尚未提供专门的启动错误 UI。
- 现有 `DATABASE_ERROR` 已准备复用，但当前没有数据库业务 IPC，因此尚未有 Renderer 端数据库错误路径。

## 验收边界

本报告不宣称 Phase 2-A 已人工验收完成，也不宣称 Agent CRUD、Repository、Service 或 SQLite 业务持久化已经实现。
