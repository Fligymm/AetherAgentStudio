# 测试计划

Phase 4.5 的隔离策略、边界用例和实际执行记录见 [TRUST_BOUNDARY_HARDENING.md](TRUST_BOUNDARY_HARDENING.md)；自动测试通过不等于人工验收。

2026-10-27 页面安全专项实际执行结果见 [PAGE_SECURITY_REPORT.md](PAGE_SECURITY_REPORT.md)。以下保留的早期状态描述不是当前测试执行结果。

Phase 2-A 数据库测试结果见 [DATABASE_PHASE2A_REPORT.md](DATABASE_PHASE2A_REPORT.md)。

状态：分层测试策略。2026-11-13 已执行 B2 收口 Electron E2E：`npm run test:electron-b2-e2e` 在真实 Electron Main、构建后的 Renderer/Preload、临时 profile 和实际 Models UI 中连接本机 Ollama `qwen2.5:3b`，覆盖成功响应、4097 字符/额外字段/非法 id 拒绝、同模型冲突、取消、关闭端口不可用、畸形响应脱敏、真实 Windows `safeStorage` 测试凭据、未注册窗口 `FORBIDDEN`，并扫描 SQLite/凭据文件确认提示词、响应和明文测试密钥未落盘；退出 0。另执行 `npm run test:electron-b2-packaged`：复制真实 Electron 发行目录并在 `resources/app` 中加载构建产物，不覆盖 `app.isPackaged`；`packagedRuntime=true`，同一矩阵退出 0，是可运行打包目录而不是安装器/asar/签名产物。120 秒 UI 超时由 50 ms 服务测试覆盖。B2-8 定向测试（6 文件 / 139 项）和完整 Vitest（36 文件 / 860 项）已执行；B2-8 覆盖严格请求/结果契约、Main-only 服务与协调器、有界 POST、两类 Provider 调用解析/错误/截断、Preload 白名单、Models Prompt 成功/固定错误/取消；另有 `npm run test:model-invocation:local` 使用本机 `qwen2.5:3b` 真实返回 `AETHER_OK` 并退出 0。该单独 Smoke 不读取真实用户凭据、不调用云端，也不代表 B2 收口 E2E 或打包目录验证。完整 `npm test` 通过：Vitest 36 文件 / 860 项、Node 隔离套件 150 项；隔离套件会检测运行期间的工作区变化，需在稳定工作区执行。2026-11-12 已执行 B2-6 定向测试（6 文件 / 252 项）和完整 Vitest（34 文件 / 826 项）；B2-6 覆盖公开模型 `credentialBound` 投影、绑定/解绑/目标变化状态、IPC/Preload 严格字段和 Models UI 状态展示，不返回引用或密钥。B2-5b、B2-6 已人工验收。完整 `npm test` 通过：Vitest 34 文件 / 826 项、Node 隔离套件 150 项。2026-11-13 的全量 `npm run lint` 通过；未跟踪 DSH 插件工具目录按 [ESLint 扫描范围](LINT_SCOPE.md) 排除，`npx eslint src tests` 通过。B2-5b 的文件存储测试仍使用临时 SQLite 和测试用可逆变换，不写真实凭据。B2-7 另行运行 `npm run test:electron-safe-storage`，在临时工作区 profile 中使用真实 Electron `safeStorage` 和一次性随机密钥，验证保存、跨进程重开、解绑和密文不含明文；该 Smoke 退出 0 并已人工验收，但不读取真实用户 profile，不发起网络请求，不代表打包应用或完整端到端流程。目标变更后的旧密文按用户选择保留。早期 Phase 1/构建/真实 Electron 记录不代表当前执行范围。

## 分层

- 单元：Schema、状态机、路径校验、策略判定、错误分类和数据映射。
- 集成：IPC、Repository/SQLite、Provider、Runtime、Tool Registry、Policy 和 Audit 协作。
- 端到端：启动、创建 Agent、模型连接测试、运行、审批、取消、查看记录。B2-7 的 Electron 隔离 Smoke 只覆盖凭据存储/服务与真实 `safeStorage` 跨进程路径；B2-8 的真实 Ollama Smoke 只覆盖 Main 服务/适配器/固定地址传输；B2 收口 E2E 已覆盖真实 Electron 生产 `file:` 分支、Models UI、Preload、Main 和本机 Ollama 的一次性调用；打包目录验证另覆盖真实 `resources/app` 加载与 `packagedRuntime=true`。仍不是安装器/asar/签名产物，也不覆盖 Agent 创建/运行/审批全链路。
- 安全：路径穿越、越权、恶意导入、工具参数污染、提示词注入、SSRF 和密钥脱敏。

## 质量门槛

提交前应运行类型检查、Lint、相关测试和生产构建；关键权限路径必须有回归测试；发布前不得有未处理的严重安全问题，且必须在干净 Windows 环境验证安装和启动。

## Phase 1 验证

建立最小 Electron + React + TypeScript + Vite 后，验证开发启动、类型检查、Lint、单元测试和生产构建。当前环境仅确认 Node/npm/Git 版本，未执行这些项目命令。
