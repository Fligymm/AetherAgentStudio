# Codex 阶段任务

最后核对：2026-11-14。当前状态以[开发台账](实时任务开发记录.md)为准；2026-11-14 复核后的可执行任务队列、流程与准入见[任务推进书](任务推进书.md)，下一步拆分及验收条件见[开发规划](DEVELOPMENT_PLAN.md)。本文件保留早期路线供追溯，不再作为“尚未初始化工程”的现状说明。

## 当前执行顺序

最新任务 B2 收口验证：PR #5 已合并到 `main`（`5544dc7`），B2-8 已人工验收通过；用户已批准合并 PR #6，并确认 B2 收口人工验收通过。新增 `npm run test:electron-b2-e2e`，以真实 Electron Main 入口、构建后的 Renderer/Preload、临时 profile 和实际 Models UI 连接本机 Ollama `qwen2.5:3b`；覆盖成功、4097 字符/额外字段/非法 id 拒绝、同模型 `CONFLICT`、取消、关闭端口不可用、畸形响应脱敏、真实 Windows `safeStorage` 测试凭据、未注册窗口 `FORBIDDEN`，并确认提示词/响应/明文测试密钥未落盘。另新增 `npm run test:electron-b2-packaged`，在真实 Electron 发行目录的 `resources/app` 中加载构建产物，不覆盖 `app.isPackaged`，`packagedRuntime=true`，同一矩阵退出 0；它是可运行打包目录，不是安装器/asar/签名产物。E2E/打包目录验证均退出 0；完整 `npm test` 36 文件 / 860 项 + 隔离 150 项、两套类型检查、Lint、构建通过。安装器/asar/签名产物，真实云端与真实用户凭据未验证；[PR #6](https://github.com/Fligymm/AetherAgentStudio/pull/6) 已获批准合并，B2 收口已人工验收通过，见 [B2 收口验证](B2_CLOSURE_VALIDATION.md)。不自动进入 B3/B4。

B2-7：新增真实 Electron `safeStorage` 隔离 Smoke。临时工作区 profile + 一次性随机测试密钥；第一个进程通过生产凭据存储和 `CredentialService.save` 验证密文写入，第二个进程重开同一 SQLite/profile 读取并解绑，验证 `credentialBound=false`、数据库引用/密文消失和幂等解绑。`npm run test:electron-safe-storage` 退出 0；不读取用户 profile、不发网络请求、不写真实凭据。已人工验收，见 [SafeStorage Smoke](SAFE_STORAGE_SMOKE.md)。

B2-6 更新：公开模型 `credentialBound` 和 Models UI 状态展示已**人工验收通过**；绑定/替换为 true，解绑或目标变化为 false；响应不返回引用、密钥或存储路径。新增 1 项 Renderer 测试并扩展共享/服务/IPC/持久化断言；定向 6 文件 / 252 项、完整 34 文件 / 826 项、两套类型检查、构建和目标 ESLint 通过。

Lint 范围修正：`npm run lint` 的 `eslint .` 扫描到未跟踪的 DSH 浏览器插件 `tools/dsh-status-badge/lib/client.js`，因其使用宿主提供的 `window` 全局和有意不读取异常的 `catch` 而报 2 个错误。仅将该具体工具目录从应用 lint 范围排除，保留未知文件、不关闭应用规则；全量 `npm run lint` 和 `npx eslint src tests` 均通过。范围说明见 [ESLint 扫描范围](LINT_SCOPE.md)。

B2-5b 更新：`FileCredentialStore` 持久化验证已**人工验收通过**；覆盖保存、重启读取、替换、解绑、幂等删除和加密不可用失败关闭。目标变化仍只清除绑定，不自动删除旧密文。

B2-5a 更新：凭据保存/替换/删除的 Main IPC、Preload 白名单与 Models UI 已实现并**人工验收通过**。新增 Main-only `CredentialService`，业务库只保存 `credential:<uuid>` 引用；结果只返回公开模型和 `credentialBound`，不返回密钥或引用。仅用 `MemoryCredentialStore` 和临时 SQLite 测试，未写真实凭据；新增 17 项测试，完整 33 文件 / 822 项通过。

最新任务 B2-4：接入模型配置创建/编辑/删除的 Main IPC、Preload 白名单与 Models UI。复用 Main-only `ConfigurationService`，请求使用严格 Schema 和 `expectedVersion`；删除要求确认并继续受凭据绑定及 Agent 引用保护。UI 只编辑名称、Provider、端点、模型名和能力声明，不提供凭据输入；目标变更会清除既有凭据引用。新增 9 项测试，完整 32 文件 / 805 项、两套类型检查通过；B2-4 已人工验收，见 [模型设置边界](MODEL_SETTINGS_UI.md)。

最新任务 B2-3：将已验收的 Provider 连接测试服务接入 Main IPC、Preload 与 Models UI。新增 `provider:test-connection`/`provider:cancel-test`、按 `modelConfigId` 的活动测试协调器、严格请求/响应校验、逐模型测试/取消状态和固定错误展示；Renderer 不能提交 URL、认证头或密钥。新增 28 项测试，完整 32 文件 / 796 项、两套类型检查通过；`npx eslint src tests` 通过，全量 Lint 仍被既有未跟踪工具文件阻断。未提供凭据输入/生命周期、未发起真实云端/本地模型请求，B2-3 已人工验收，见 [安全边界](MODEL_PROVIDER_SECURITY.md)。

最新任务 B2-2：实现 Provider 适配器与连接测试服务。新增固定解析地址的 HTTP(S) 传输、OpenAI-compatible `/models` 与 Ollama `/api/tags` 适配器、按 `modelConfigId` 编排的连接测试服务，覆盖禁止重定向、超时/取消、响应大小与 Schema 校验、凭据注入和固定错误映射。新增 39 项定向测试，完整 31 文件 / 768 项、两套类型检查通过；全量 Lint 被既有未跟踪工具文件阻断。B2-2 已人工验收；此后 B2-3 接入 IPC/UI。

最新任务 B2-1：建立模型 Provider 安全基础。新增共享连接测试/错误/凭据契约、Main 侧端点与 DNS 准入（公网 IPv4/IPv6 拒绝私网/保留地址，Ollama 仅回环）、凭据存储抽象与 Electron `safeStorage` 加密文件实现。新增 77 项定向测试，完整 28 文件 / 729 项、两套类型检查和 Lint 通过。未发起真实模型请求、未写真实凭据、未接 IPC/UI；B2-1 已人工验收通过，见 [安全边界](MODEL_PROVIDER_SECURITY.md)。

最新任务 B1-17：实现 Agent 删除确认与版本保护。删除必须匹配当前版本，在单事务内先删除历史快照再删除当前定义；失败或冲突不改变数据。UI 使用明确确认后才调用删除，并在成功后刷新列表。本轮补齐服务层、IPC/Preload 和 Renderer 删除测试，完整 25 文件 / 631 项通过，两套类型检查和 Lint 通过。B1 到此冻结，待最终人工验收。

B1-16 更新：完成 Agent 写入后的最小 UI 收口。保存成功后重新加载当前筛选页，确保版本和名称/描述来自持久化结果；保存失败或版本冲突时保留编辑内容并显示统一错误提示。范围冻结，不新增高级编辑、批量操作或运行能力。待最小复核与人工验收。

B1-15 更新：B1-14 已通过人工验收后，新增 Agent 创建/更新受控 IPC 与最小编辑 UI。写入入口复用 AgentService、严格 Schema、可信 sender 和 `expectedVersion` 冲突保护；UI 仅允许编辑名称与描述，创建、删除、运行、工具调用和凭据仍关闭。25 文件 / 620 项测试、两套类型检查和 Lint 通过，B1-15 待人工验收，见 [Agent 写入 IPC/UI](AGENT_WRITE_IPC_UI.md)。

B1-14 更新：模型只读列表及设置初始化/版本化更新 UI 已通过人工验收。设置通过 Main/Preload 白名单持久化，更新必须携带 `expectedVersion`；模型写入、凭据、连接测试和真实请求仍未开放，见 [模型与设置 UI](MODEL_SETTINGS_UI.md)。

最新任务 B1-13：B1-12 最小复核通过后，接入 Agent 历史版本只读 IPC/UI。新增 1 项渲染测试，完整 619 项通过，两套类型检查和 Lint 通过，待人工审查。未开放历史恢复、写入或运行，见 [历史 UI 边界](AGENT_HISTORY_UI.md)。

最新任务 B1-12：B1-11 人工审查通过后，补充 Agents 只读搜索与下一页分页。新增 1 项渲染测试，完整 618 项通过，两套类型检查和 Lint 通过，待人工审查。写入、历史和运行能力仍未开放，见 [搜索分页边界](AGENT_READ_UI_SEARCH.md)。

最新任务 B1-11：B1-10 人工审查通过后，接入 Agents 只读 UI 与状态处理。新增 1 项渲染测试，完整 617 项通过，两套类型检查和 Lint 通过，待人工审查。创建/编辑/复制/删除/运行仍未开放，见 [UI 边界](AGENT_READ_UI.md)。

最新任务 B1-10：B1-9 人工审查通过后，接入 `agent:list`/`agent:get` 只读 IPC 与 Preload 严格校验。新增/更新验证后完整 616 项通过，两套类型检查与 Lint 通过，待人工审查。未运行真实 Electron、未开放写入或运行入口，见 [IPC 边界](AGENT_READ_IPC.md)。

最新任务 B1-9：B1-8 人工审查通过后，实现 Agent 指定版本复制及名称/描述搜索。新增 7 项测试，完整 615 项通过，两套类型检查和 Lint 通过，待人工审查。未装配生产入口或 Renderer API，见 [实现说明](AGENT_COPY_SEARCH.md)。

最新任务 B1-8：B1-7 人工审查通过后，实现版本/凭据/当前与历史引用保护的模型删除，Main-only，未装配生产入口。新增 8 项测试，完整 608 项通过，两套类型检查与 Lint 通过，待人工审查。没有删除真实数据、Agent 历史或密钥，见 [安全删除边界](SAFE_MODEL_DELETION.md)。

最新任务 B1-7：B1-6 人工审查通过后，新增不可变代码策略目录、显式 Main 引用适配及版本不匹配拒绝。新增 7 项测试，完整 600 项通过，两套类型检查与 Lint 通过，待人工审查。未装配生产解析器、未新增迁移或权限入口，见 [策略目录边界](POLICY_CATALOG.md)。下一步明确安全删除契约。

最新任务 B1-6：B1-5 最小复核未发现阻断问题，继续补齐 Main-only Agent/历史有界分页（1–20 条）。新增 5 项测试，完整 593 项通过，两套类型检查与 Lint 通过，待人工审查。未新增迁移、IPC、删除或真实运行；下一步明确可信策略目录与版本语义，见 [实现说明](AGENT_PERSISTENCE.md)。

最新任务 B1-5：B1-4 已由用户人工审查通过；新增 Agent 当前定义/历史快照原子持久化及 v5 增量迁移，17 项新测试，完整单元测试 588 项通过。B1-5 待人工审查；策略解析默认拒绝，无生产目录装配，下一次真实启动会尝试 v5，见 [实现边界](AGENT_PERSISTENCE.md)。未运行真实应用或推送。

最新任务 B1-4：补齐模型有界分页列表及公开投影，新增 4 项测试，完整单元测试 571 项通过，两套类型检查和 Lint 通过，待人工审查。没有新增迁移、IPC、删除或真实运行；下一步明确 Agent 策略引用与历史事务后再实施，见 [持久化范围](CONFIGURATION_PERSISTENCE.md)。

最新任务 B1-3：模型/设置 Main-only 持久化及 v4 迁移已实现，待人工审查；见 [实现与边界](CONFIGURATION_PERSISTENCE.md)。下一步明确 Agent 策略引用/历史事务和数据层剩余接口，尚不接真实模型或生产工具 IPC。

当前状态：**B1 已人工验收通过并冻结；B2-1、B2-2、B2-3、B2-4、B2-5a、B2-5b、B2-6、B2-7、B2-8 已人工验收通过；B2 收口本地 Electron/可运行打包目录/本机 Ollama E2E 已通过并已人工验收**（完整 `npm test` 36 文件 / 860 项 + 隔离 150 项、两套类型检查、构建、Lint 通过；B2-7 `npm run test:electron-safe-storage`、B2-8 `npm run test:model-invocation:local`、`npm run test:electron-b2-e2e` 与 `npm run test:electron-b2-packaged` 退出 0）。B2 已按已定义范围完成；安装器/asar/签名产物、真实云端/真实用户凭据仍属后续独立范围，不得进入 B3/B4。上述 B1-15/16/17 条目中的“待人工验收”是当时历史状态，不代表当前结论。

历史切片：B1-1 的 Agent 业务契约与有界 JSON 草稿校验见 [契约说明](AGENT_CONTRACTS.md)；B1-2 的 [模型配置与设置契约](MODEL_SETTINGS_CONTRACTS.md)及其后的增量迁移、Main-only Repository/Service 已按专项文档实施。C1/B3 状态不变。

1. P0：复核隔离准备接口的授权语义和根进程身份校验；保持 C1 FAIL、B3 关闭。
2. P0：为未提交成果建立可追溯基线，按最小任务明确隔离验证授权与人工验收。
3. P1：B1/B2-1..B2-8 已人工验收通过；B2 收口已完成本机 Electron/Ollama 与可运行打包目录 E2E，并已人工验收。安装器/asar/签名产物、真实云端、真实用户凭据和完整发布级端到端仍需单独授权，不自动进入 B3。
4. P1：产品 Phase 3 双模型与安全凭据，再推进 Phase 4 Agent 创建；均以单独任务授权为准。
5. P0 接入门槛：身份、超时取消、停止证明、审计/副作用一致性满足验收后，才接入 Phase 5/6 Runtime 与工具审批。
6. P2：核心闭环及安全验收后安排 Windows 安装包和归档。

阶段按原始任务书 Phase 0–8 编号；安全专项同名阶段只作为专项证据，不折算产品完成度。以上是规划，不授权执行受限实验或进入新阶段。

## 早期路线存档

以下“本次”“下一阶段”和禁止事项是 Phase 0 任务的历史范围，不是当前任务状态，也不推翻现有专项限制。

### Phase 0：文档基线与首次提交准备

完成 README、AGENTS、架构/安全/测试文档、目录规划、忽略规则、文档一致性审查和首次提交清单。不得初始化工程、安装依赖、编写可运行应用、执行构建或测试，也不得实现业务功能。

### Phase 1：最小可运行工程初始化

初始化并锁定 Electron + React + TypeScript + Vite 最小工程；安装并锁定依赖；配置开发脚本、TypeScript、Lint、测试和构建；验证主进程、preload、renderer 的最小安全边界；交付可复核命令结果。UI 原型及设计系统仍按既有 Phase 1 规划逐步展开。

### 早期后续顺序

1. 基础 UI 壳与设计令牌。
2. SQLite Repository 与迁移。
3. Provider 接口、云端/Ollama 连接测试。
4. Agent Schema、CRUD 与版本。
5. Runtime、工具注册和审批闭环。
6. 安全强化、审计、Windows 打包和发布验收。

每阶段开始前检查 Git 和文档；每阶段结束后运行对应测试并等待人工验收。不得自动跳入下一阶段。
