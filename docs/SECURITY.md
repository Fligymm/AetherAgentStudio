# 安全基线

2026-10-28 Phase 4.5 加固及残余风险见 [TRUST_BOUNDARY_HARDENING.md](TRUST_BOUNDARY_HARDENING.md)。下文 Phase 4 的 v1 上下文、system 高风险例外及非原子审批生命周期审计描述为历史基线，不再是当前内部接口契约；尚未人工验收。

2026-10-27 页面安全专项实现及证据边界见 [PAGE_SECURITY_REPORT.md](PAGE_SECURITY_REPORT.md)。以下早期设计状态不代表所有控制项仍未实现，也不表示已通过完整安全验收。

Phase 2-A 数据库基础设施实现及边界见 [DATABASE_PHASE2A_REPORT.md](DATABASE_PHASE2A_REPORT.md)。

Phase 3 Tool Registry、Policy Engine、受控执行和审计接口为 Main 侧最小安全闭环；尚未接通 Renderer IPC、审批 UI、Agent Runtime 或持久化审计。

2026-11-12 B2-1、B2-2、B2-3、B2-4、B2-5a、B2-5b 已人工验收；B2-5b 用 `FileCredentialStore` + 临时 SQLite 验证保存、重启、替换和解绑；目标字段变化仍只清除绑定，**不自动删除旧密文**（用户明确选择保留可恢复性），孤儿密文仍是已知限制。B2-6 在公开模型投影中只增加布尔 `credentialBound`，不公开 `credentialRef`、密钥或存储路径，已人工验收。2026-11-13 B2-7 在临时工作区 profile 中使用真实 Electron `safeStorage` 和一次性随机测试密钥，验证保存、跨进程重开、解绑和密文不含明文；不读取真实用户 profile，不写真实凭据，不发起网络请求；B2-7 已人工验收，PR #4 已合并到 `main`（`bf7a089`）。B2-8 增加一次性模型调用（PR #5 已合并到 `main`，`5544dc7`，已人工验收）：Renderer 只提交已保存模型 id 和最大 4096 字符提示；Main 负责端点准入、按需凭据、120 秒超时/取消和有界 POST；结果只返回最大 16384 字符文本、截断标志、Provider/模型、耗时和时间。真实本机 `qwen2.5:3b` Smoke 返回固定 `AETHER_OK`，不写数据库、不读取真实用户凭据、不调用云端。B2 收口新增真实 Electron 生产 `file:` 分支 + 可运行打包目录（`resources/app`，`packagedRuntime=true`）+ 实际 Models UI + 本机 Ollama E2E，覆盖校验拒绝、冲突/取消、不可用、畸形响应脱敏、真实 `safeStorage` 测试凭据、未注册窗口拒绝，并扫描 SQLite/凭据文件确认提示词、响应和明文测试密钥未落盘；它不是安装器/asar/签名产物。全量 Lint 仅排除未跟踪的 DSH 插件工具目录，应用源码仍全量检查。Vitest 仍使用 `MemoryCredentialStore`、`FileCredentialStore`（注入测试用可逆变换）、临时 SQLite 和本机回环 mock/fake tester；B2-8 的 UI 测试使用 mock bridge；真实 `safeStorage` 由独立 Smoke 与 B2 收口 E2E 覆盖，真实模型仅由独立本机 Smoke/E2E 覆盖，均不代表安装器/签名发布级端到端安全验收；B2-8 与 B2 收口均已**人工验收通过**，B2 按已定义范围完成。见 [MODEL_PROVIDER_SECURITY.md](MODEL_PROVIDER_SECURITY.md)、[一次性模型调用](MODEL_INVOCATION.md) 与 [B2 收口验证](B2_CLOSURE_VALIDATION.md)。

状态：安全基线与已实现切片；各阶段完成度以[开发台账](实时任务开发记录.md)为准。

## 默认策略

默认拒绝、最小权限、失败关闭、可审计。模型输出、导入配置、用户路径、URL 和工具结果全部视为不可信输入。

## 必须执行的控制

- IPC 参数使用运行时 Schema 校验，并限制字段、长度和调用上下文。
- 工具只能来自注册表；参数必须校验；审批必须绑定具体工具、参数摘要、目标资源和运行 ID。
- 文件访问按操作类型和允许根目录分别授权，拒绝路径穿越、链接绕过和任意目录扫描。
- 禁止模型修改权限策略；禁止任意 Shell 字符串执行；高风险操作默认拒绝或人工审批。
- API Key 不进入源码、普通数据库字段、日志、错误消息或崩溃报告。
- 云端请求需校验目标地址、协议、重定向和超时；未经用户同意不得把本地任务切到云端。
- 日志脱敏、限长，并保留拒绝、审批、失败和取消事件。

## 安全测试重点

路径穿越、未授权读写、恶意 Schema、未注册工具、审批拒绝绕过、提示词注入、SSRF、IPC 越权、密钥泄漏、超时取消残留。

## 尚未实现

本文件不表示已有安全保证；控制项须在后续实现并由测试和人工审查确认。

## Phase 4 审批与持久化审计

本节是已实现内部接口的契约，仍须人工验收，不改变前述后续控制项的状态。

- 审批仅通过 Main 内部 `ApprovalService.create/resolve/consume` 变更；没有新增 IPC、Preload API、审批 UI 或模型可调用的状态修改入口。审批表不是调用者可写的授权凭证。
- `approved`、`permission`、`approvals` 等额外授权字段被严格上下文/请求 Schema 拒绝；仅凭一个合法 UUID 也不能授权，必须在数据库中存在已批准、未过期、精确匹配绑定的记录。
- 授权绑定请求、工具、规范化参数、actor、agentId、完整权限集合及 `trusted-tools-v1` 策略版本。权限或主体改变需重新申请；策略语义升级须更新版本。现有 critical 默认拒绝、agent high 拒绝的规则不放宽。
- 默认有效期 5 分钟，可信 Main 可配置 1 毫秒到 1 小时。过期判定包含截止时刻。消费后的审批不可恢复，工具失败、进程崩溃或后续审计失败均不会自动重开审批。
- 低风险无副作用操作：执行前审计失败也采用保守拒绝，返回 `AUDIT_UNAVAILABLE`，不降级内存。
- 需审批或更高风险操作：执行前必须写入意图事件；审批消费后还必须成功写入消费事件才能执行。消费后写入失败会烧毁审批但不执行。
- 权限拒绝/非法请求：审计失败仍保持原拒绝/非法结果，并返回 `auditStatus: unavailable`，不能因为审计失败放行。
- 工具调用返回/抛错后的审计失败：返回 `AUDIT_FAILED_AFTER_EXECUTION`、`executionCompleted: true` 和 `auditStatus: unavailable`，不返回数据、不自动重试。这里 completed 仅表示调用尝试已结束，不保证工具成功或没有部分副作用。
- 审计和审批数据库关闭、只读、写入失败均返回固定错误码，不携带 SQL、原始异常、文件路径或堆栈。迁移失败沿用 Manager 的失败状态，不重新建库、不切换内存。
- Audit Repository 严格验证事件字段、枚举原因码、ID 和时间，限制摘要长度为 240；即使显式传入摘要也只保存 `[content omitted]`，不存储原始参数、输出、密码、令牌或敏感文件内容。工具 ID、请求 ID、agentId 必须由可信调用方作为非敏感标识使用，不能用于承载密钥。审批只保存参数与授权上下文哈希；哈希不等同于对低熵敏感参数的加密。
- 当前保证是“单审批至多一次授权尝试”，不是请求全局恰好执行一次。重复创建同一请求的多个审批需各自重新批准；调用方不得在不确定结果后自动重试副作用工具。
- SQLite 状态变更、审计写入、外部工具副作用不具有整体原子性。进程可能在消费后执行前退出，或执行后最终审计前退出；`not_started` 是意图事件，不证明工具最终没有执行。不得由审计缺少终态推断可以重试。
- 测试覆盖 Main 服务双连接竞争，并以 Worker 独立 SQLite 连接验证条件更新原语的真实并行竞争；Worker 测试代码不属于应用工具执行路径，没有新增任意 Shell、动态模块或文件写入工具。

进入受控 IPC 实现前仍需人工审查本阶段，并设计可信 sender/run 身份、审批人的权限和审计、请求配额、工具结果 Schema 与脱敏、Renderer 可读审计投影，以及取消/超时契约。真实副作用工具还需操作级幂等或恢复方案；当前未声称已解决外部副作用与 SQLite 的一致性。
