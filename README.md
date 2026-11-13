# Aether Agent Studio

Windows 优先的 AI Agent 桌面应用，目标技术栈为 Electron + React + TypeScript + Vite。

## 当前阶段

截至 **2026-11-13**，工作区已有 Electron + React + TypeScript + Vite 骨架、七页 UI 原型、受控 Preload IPC、SQLite 基础及 Main 内部工具策略、审批和审计服务。部分成果尚未提交；这不是 `main` 已交付功能清单，也不表示各阶段已人工验收。

Agent Runtime、生产工具 IPC 和 Windows 安装包尚未形成产品闭环。B1 已人工验收通过并冻结；已推进到 Agent 读取、更新、删除、历史只读、模型只读列表及设置持久化，创建 IPC 已接入但 UI 创建入口仍禁用。删除要求版本匹配，失败或冲突不改变数据。**B2-1、B2-2、B2-3、B2-4、B2-5a、B2-5b、B2-6、B2-7、B2-8 已人工验收通过；B2 收口本地 Electron/Models UI/本机 Ollama E2E 与可运行打包目录验证已通过并已人工验收；B2 已按已定义范围完成，安装器/asar/签名产物、真实云端、真实用户凭据和发布级端到端验证仍为后续独立范围。**隔离专项仍为 **`C1 = FAIL`、B3 关闭**；新增证据/进程树/清理准备模块不代表真实运行或停止证明已经验证。

B1 收口修复已补齐 Agent 删除的服务层、IPC/Preload 与 Renderer 回归。B2-1 建立 Provider 连接/错误/凭据契约、端点与 DNS 准入、`safeStorage` 加密文件存储；B2-2 增加固定解析地址的 HTTP(S) 传输、OpenAI-compatible/Ollama 适配器和连接测试服务；B2-3 将连接测试接入 Main IPC、Preload 和 Models UI；B2-4 增加模型配置创建/编辑/删除的严格 IPC、Preload 与 Models UI；B2-5a 增加 `credential:save`/`credential:delete`、Main-only `CredentialService`、共享加密凭据存储实例和密码输入，支持绑定/替换/解绑，业务库只保存引用；以上均已人工验收。B2-5b 用临时 SQLite + `FileCredentialStore` + 测试用可逆变换验证保存、重启读取、替换、解绑和幂等删除，已人工验收；目标变化仍只清除绑定，**不自动删除旧密文**。B2-6 在公开模型投影中增加只读布尔 `credentialBound`，Models UI 显示 “Credential saved”/“No credential saved”，不返回引用、密钥或存储路径；该切片已人工验收。B2-7 新增真实 Electron `safeStorage` 隔离 Smoke：临时 profile、一次性随机密钥，验证保存、跨进程重开、解绑、幂等解绑和密文不含明文；命令为 `npm run test:electron-safe-storage`，该切片已人工验收，PR #4 已合并到 `main`（`bf7a089`），细节见[SafeStorage Smoke](docs/SAFE_STORAGE_SMOKE.md)。B2-8 新增一次性非流式模型调用：严格 `model:invoke`/`model:cancel-invocation`、Main-only 服务与协调器、有界 POST、OpenAI-compatible/Ollama 适配器、Preload 白名单和 Models Prompt 面板；请求只含保存的模型 id 与最大 4096 字符提示，结果只含最大 16384 字符文本、截断标志、Provider/模型、耗时和时间。默认 120 秒超时、同一模型最多一个在途调用、可取消；提示词/响应不持久化。最新 `npm test` 通过：Vitest 36 文件 / 860 项、Node 隔离套件 150 项；B2-8 定向 6 文件 / 139 项、两套无写出类型检查、`npm run lint` 和 `npm run build` 通过。`npm run test:model-invocation:local` 使用本机 `qwen2.5:3b` 真实返回 `AETHER_OK` 并退出 0，不写数据库、不读取真实用户凭据、不调用云端。B2 收口新增 `npm run test:electron-b2-e2e`：真实 Electron Main、构建后的 Renderer/Preload、临时 profile、实际 Models UI 和本机 Ollama，覆盖成功、严格校验、同模型冲突/取消、不可用、畸形响应脱敏、真实 `safeStorage` 测试凭据和未注册发送者拒绝，并确认提示词/响应/明文测试密钥未落盘；E2E 退出 0。另新增 `npm run test:electron-b2-packaged`：复制真实 Electron 发行目录并在 `resources/app` 中加载构建产物，不覆盖 `app.isPackaged`，`packagedRuntime=true`，同一矩阵再次退出 0；它是可运行打包目录，不是安装器/asar/签名产物。全量 lint 已排除未跟踪的 DSH 插件工具目录 `tools/dsh-status-badge/**`，不修改该插件，范围说明见[ESLint 扫描范围](docs/LINT_SCOPE.md)。未验证安装器/asar/签名产物、真实云端、真实用户 profile、发布级端到端或真实 Agent 删除；B2-8 的 [PR #5](https://github.com/Fligymm/AetherAgentStudio/pull/5) 已合并，B2 收口 [PR #6](https://github.com/Fligymm/AetherAgentStudio/pull/6) 已获批准合并；B2-8 与 B2 收口已人工验收通过，B2 按已定义范围完成；安装器/asar/签名产物、真实云端、真实用户 profile 和发布级端到端仍为后续独立范围。详细证据、问题和验收状态见[开发台账](docs/实时任务开发记录.md)，下一步见[开发规划](docs/DEVELOPMENT_PLAN.md)。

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

当前可使用的本地检查（按任务授权；`safeStorage` Smoke 会构建 Electron 产物并写入临时 profile，完成后清理）：

```powershell
npm run typecheck
npm run lint
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.electron.json
npm run test:electron-safe-storage
npm run test:model-invocation:local
```

除已授权的 B2-7 `safeStorage` Smoke 和 B2-8 本机 Ollama Smoke 外，`npm ci`、`npm run dev`、`npm run build:isolation` 和其他 Electron/数据库 Smoke 不是本轮执行许可；`npm test` 与 `npm run build` 仅按当前任务验证范围运行，不自动扩大授权。先阅读[隔离专项](docs/ELECTRON_ISOLATION_B2.md)及[生命周期计划](docs/ELECTRON_LIFECYCLE_ISOLATION_PLAN.md)，确认测试副作用、输出目录和专项授权后再按任务执行；普通构建会写入项目构建目录，不得覆盖既有成果来补造验证证据。
