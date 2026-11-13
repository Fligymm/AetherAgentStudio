# 架构基线

2026-10-28 Phase 4.5 内部契约更新见 [TRUST_BOUNDARY_HARDENING.md](TRUST_BOUNDARY_HARDENING.md)。下文 Phase 4 的普通上下文构造、旧风险例外及独立审批审计提交描述为历史基线，由该更新取代；仍等待人工验收。

状态：架构基线。B1/B2 的实际实现与验收进度以[开发台账](实时任务开发记录.md)和最新代码为准，本文不表示所有阶段已实现。

## 技术决策

- 桌面容器：Electron；渲染层：React + TypeScript；构建：Vite。
- 主进程负责窗口、IPC、存储、模型适配和权限入口；Renderer 只负责 UI 和受限 API 调用。
- 共享层放置类型、Zod Schema 和协议，不放置 Node 专属能力。
- 应用服务、Runtime、Policy、Tool Registry、Audit 和 Repository 分层，禁止 UI 直接调用基础设施。
- SQLite 通过 Repository 与版本化迁移访问；密钥只保存安全存储引用。
- Phase 2-A 基础设施使用 Main 进程内置 `node:sqlite`，数据库位于 `userData/data/aether.sqlite`；Renderer 不接触连接。
- Phase 3 已建立 Main 侧 Tool Registry、Policy Engine、受控执行入口和可替换审计接口；当前不接入 Renderer IPC 或 SQLite 持久化。
- B2-3 已建立 Models UI → Preload → `provider:test-connection`/`provider:cancel-test` → Main 协调器 → `ProviderConnectionService` 的最小连接测试链路；请求只含 `modelConfigId`，结果只含固定公开投影和错误码。
- B2-4 已建立 Models UI → Preload → `model:create`/`model:update`/`model:delete` → Main `ConfigurationService` → Repository 的模型配置写入链路；写入使用严格 Schema、可信 sender 和 `expectedVersion`，删除受凭据绑定及 Agent 引用保护。
- B2-5a 建立 Models UI → Preload → `credential:save`/`credential:delete` → Main `CredentialService` → `CredentialStore` + Repository 引用更新的凭据链路。密钥只由 Main 写入受保护存储，业务库仅存引用；响应仅含公开模型与绑定状态，Provider 连接测试复用同一存储实例。
- B2-5b 使用临时 SQLite + `FileCredentialStore` 验证保存、重启、替换和解绑；目标字段变化仍只清除绑定，不自动删除旧密文。该测试使用测试用可逆变换，不代表真实 `safeStorage` 已验证。
- B2-6 在公开模型投影中增加只读布尔 `credentialBound`：Main 根据内部引用计算，绑定/替换为 true，解绑或目标变化为 false；Models UI 只展示布尔状态，不接收引用或密钥。
- B2-7 增加独立 Electron `safeStorage` Smoke：父脚本创建临时工作区 profile 和一次性随机测试密钥，两个探针进程分别执行 `CredentialService.save` 与跨进程 `CredentialService.delete`，验证真实 OS 加密、密文不含明文、绑定/解绑状态和幂等解绑。该链路不启动 Renderer/窗口，不读取用户 profile，不发网络请求。
- B2-8 建立一次性模型调用链路：Models UI → Preload → `model:invoke`/`model:cancel-invocation` → Main `ModelInvocationCoordinator` → `ModelInvocationService` → Provider 适配器 → 有界 POST。请求只含保存的 `modelConfigId` 和最大 4096 字符提示；结果只含最大 16384 字符文本、`truncated`、Provider/模型、耗时和完成时间。Main 负责端点准入、按需凭据、120 秒超时和取消；不流式、不调用工具、不持久化提示词/响应。该链路不包含 B3/B4。B2 收口另以真实 Electron 生产 `file:` 分支、可运行打包目录（`resources/app`，`app.isPackaged=true`）、实际 Models UI 和本机 Ollama 验证该链路；不是安装器/asar/签名产物。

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

Phase 3 的工具安全闭环目前是可信 Main 服务层接口，尚未接通 Agent Runtime、审批 UI、工具定义持久化或实际业务工具。

## Phase 4 内部服务

状态：实现及自动化验证中，等待人工审查；不表示阶段验收完成。

- `ApprovalService` 与 `AuditRepository` 复用 `DatabaseManager` 和 `DatabaseRepository`，迁移 v2 增加 `tool_approvals`、`tool_audit_events`，保留 v1 名称与 checksum。
- 可信 Main 调用者显式构造 `PolicyEngine(registry)`、`ApprovalService(manager, policy)`、`AuditRepository(manager)`，再构造 `ToolExecutor(registry, policy, audit, approvals)`。没有隐式内存审计回退；`MemoryAuditSink` 仅用于显式测试注入。
- 当前未在应用启动时注册业务工具或实例化工具调用链；这些是已实现、可测试的内部接口，非 Renderer 可调用能力。
- Policy 校验注册工具、参数、权限及既有风险规则，只返回 `require_approval`，不接受 `context.approvals`。Executor 创建审批后返回 `requestId` 与 `approvalId`，可信 Main 审批方调用 `resolve`，重试需携带两个 ID。
- 身份上下文由可信 Main 调用者提供；agent 审批必须有稳定 `agentId`。目前不存在可信 Runtime 身份签发或 Renderer 审批 IPC，未来不得直接转发 Renderer 的 `actor`、`agentId`、`permissions`。
- 状态机为 `pending -> approved | denied | expired`、`approved -> consumed | expired`，终态不可恢复。过期在读取、处理和消费时惰性持久化；无需后台定时器。`resolvedAt` 记录审批决定时间（挂起过期时记录过期处理时间），`consumedAt` 独立记录消费时间，`expiresAt` 为授权截止时间。
- 参数先经过工具 Zod Schema 规范化，再对有界 JSON 的递归排序结果作 SHA-256；仅持久化哈希。权限集合、actor、agentId 和策略版本构成另一个绑定哈希。两次规范化结果不一致时拒绝执行；Schema 应为确定性、无副作用函数。
- 消费使用单个带状态、工具、请求、参数、上下文、策略版本及有效期条件的 `UPDATE`，只有 `changes === 1` 才授权。条件同时检查调用时钟及 SQLite 当前时间，避免等待写锁后使用旧时间授权。SQLite 对跨连接写入串行化；不存在先检查后无条件消费的窗口。
- 每次审批/审计写入各自独立提交。迁移沿用每版本 `BEGIN IMMEDIATE` 事务；DDL、版本记录和 `user_version` 同时回滚。消费、工具执行与审计之间不是一个事务。
- 审计支持按请求 ID、事件时间及插入顺序查询，单次最多返回 1000 条；尚无分页、保留期、按工具/时间筛选 API。存储事件 UUID、风险、策略、原因码、审批和执行状态，以及可选的非敏感主体标识；不保存自由文本输入输出，摘要统一为占位内容（最长 240）。

失败契约和后续 IPC 前置条件见 `SECURITY.md` 的 Phase 4 部分。
