# 测试计划

Phase 4.5 的隔离策略、边界用例和实际执行记录见 [TRUST_BOUNDARY_HARDENING.md](TRUST_BOUNDARY_HARDENING.md)；自动测试通过不等于人工验收。

2026-10-27 页面安全专项实际执行结果见 [PAGE_SECURITY_REPORT.md](PAGE_SECURITY_REPORT.md)。以下保留的早期状态描述不是当前测试执行结果。

Phase 2-A 数据库测试结果见 [DATABASE_PHASE2A_REPORT.md](DATABASE_PHASE2A_REPORT.md)。

状态：分层测试策略。2026-11-12 已执行 B2-5a 定向测试（4 文件 / 134 项）和完整 Vitest（33 文件 / 822 项）；B2-5a 新增凭据生命周期、共享 IPC、Preload 和 Renderer 回归，仅使用 `MemoryCredentialStore` 与临时 SQLite，不写真实凭据。B2-1/B2-2/B2-3/B2-4 已人工验收；B2-5a 待人工验收。完整 `npm test` 重跑通过：Vitest 33 文件 / 822 项、Node 隔离套件 150 项；首次运行因并行文档/分支编辑触发 `WORKSPACE_CHANGED`，结束编辑后的重跑为有效结果。早期 Phase 1/构建/真实 Electron 记录不代表当前执行范围。

## 分层

- 单元：Schema、状态机、路径校验、策略判定、错误分类和数据映射。
- 集成：IPC、Repository/SQLite、Provider、Runtime、Tool Registry、Policy 和 Audit 协作。
- 端到端：启动、创建 Agent、模型连接测试、运行、审批、取消、查看记录。
- 安全：路径穿越、越权、恶意导入、工具参数污染、提示词注入、SSRF 和密钥脱敏。

## 质量门槛

提交前应运行类型检查、Lint、相关测试和生产构建；关键权限路径必须有回归测试；发布前不得有未处理的严重安全问题，且必须在干净 Windows 环境验证安装和启动。

## Phase 1 验证

建立最小 Electron + React + TypeScript + Vite 后，验证开发启动、类型检查、Lint、单元测试和生产构建。当前环境仅确认 Node/npm/Git 版本，未执行这些项目命令。
