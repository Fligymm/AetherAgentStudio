# 项目缺陷审查与下一阶段推进（2026-11-16）

**审查对象：** `main` 合并 C1（PR #17 / `305d12d`）后的项目状态  
**审查方式：** 当前源码、测试、CI、发布产物和状态文档核对；不新增功能、不改变门禁。  
**阶段 0 进度（2026-11-16）：** 已落地单实例锁（隔离夹具显式 bypass）、CI build/isolation/package dry-run、状态文档同步；隔离双实例 `preassign + overlap` **2/2 PASS**。同 profile 真实双启动 E2E 在当前沙箱因 AppData/Temp 创建锁被拒绝，尚未验证；不得把隔离 bypass 结果当作同 profile 证明。

**结论：** 基础设施与安全控制面已经较完整，C1/A3 已验收；但产品闭环仍未形成，B4/Runtime/Runs 未实现。当前最大风险是 **产品价值未闭环**、**单实例/发布/CI 运行保障不足**、**状态文档漂移**。

## 1. 缺陷清单

### P0：应优先修复

| # | 缺陷 | 证据 | 影响 | 建议 |
|---|---|---|---|---|
| P0-1 | **代码完成，E2E 待补** | `main.ts` 已加锁并有 2/2 单测；隔离夹具显式 bypass；同 profile 真实双启动因当前沙箱 AppData/Temp 锁创建被拒绝而未验证 | 生产同 profile 双启动仍需在普通用户/安装形态验证 | 在真实安装/标准用户环境补双启动 E2E |
| P0-2 | ~~CI 只跑类型检查、Lint、单元测试~~ **已修复** | CI 已加 `npm run build`、Windows isolation contract job、手动 package dry-run | 构建/隔离回归进入 PR gate | 完成（完整 matrix 仍按需） |
| P0-3 | ~~状态文档漂移~~ **已修复** | `PROJECT_STATUS`、README、DEVELOPMENT_PLAN、ARCHITECTURE、C1_CONTROL 已标注当前状态/历史 | 当前结论一致 | 完成 |
| P0-4 | 未签名发布 + 无自动更新 | v0.1.0 `NotSigned`；`package.json` `publish:null`、无 updater；发布手工上传 | SmartScreen 警告；用户无法安全获得修复；发布不可重复 | 先做 SHA/来源校验和自动更新方案评审；正式签名作为独立采购/决策项 |
| P0-5 | 发布/构建无 CI 产物验证 | CI 不运行 `build:installer`；A3 VM 验证为人工 | 安装器回归、文件清单、`asar`、SHA 可能在发布前才暴露 | 增加未签名 installer 构建/SHA/A3 smoke 的定期流水线 |

### P1：产品闭环缺口

| # | 缺陷 | 证据 | 影响 | 建议 |
|---|---|---|---|---|
| P1-1 | **Agent Runtime 不存在** | `DEVELOPMENT_PLAN` 明确“尚无创建 Agent → 运行 → 审批 → 查看结果闭环”；`RunsPage` 为空状态 | 产品目前是配置工作台，不是 Agent 工作台 | 先定义 Run/Event/Turn 状态机，再实现最小运行切片 |
| P1-2 | **B4 审批未接通 UI/IPC** | `SecurityPage` 明确“审批未连接”；`ApprovalService` 存在但无审批队列；B4 关闭 | 任何真实有副作用工具都不能安全执行 | B4 审批 IPC + UI + 审批绑定/过期/取消；先审批后工具 |
| P1-3 | **Run 历史/持久化不存在** | `RunsPage` 仅空状态；无 run 表/仓储/查询 | 无法审计一次任务、无法复现、无法恢复 | 增 Run + RunEvent 迁移、Repository、分页查询；与 runtime 同 PR |
| P1-4 | **生产工具面过窄** | 生产默认只有 `text.normalize`；`c1.effect` 默认关闭；无模型工具调用 | Agent 不能产生业务价值 | 先实现 Runtime→ToolExecutor 的模型工具调用；再按权限引入受限文件/网络工具 |
| P1-5 | **模型调用是一次性非流式** | `MODEL_INVOCATION.md`：一次有界请求、无工具、无多轮 | 无法支撑 Agent 循环、长任务和取消体验 | 在 Runtime 中做多轮/预算/停止条件；流式单独评审 |
| P1-6 | **没有清理/备份/导出** | Settings 文案明确备份/数据库管理不可用；P1-2 残留仅测试探针 | 用户数据无法迁移/恢复；审计数据无保留策略 | 增加备份/恢复、审计导出/保留期；先定义数据分类 |

### P2：工程与运维风险

| # | 缺陷 | 证据 | 影响 | 建议 |
|---|---|---|---|---|
| P2-1 | 单元测试强、Electron E2E 弱 | CI 不跑真实 Electron；B2 E2E 依赖本机 Ollama；C1 隔离矩阵为管理员/Low Integrity | 真实窗口、IPC、打包后行为缺持续回归 | 增加 mock provider 的 Electron E2E；隔离矩阵独立 Windows job |
| P2-2 | 测试覆盖无门槛 | 无覆盖率门槛/报告；`test:isolation` 未进 CI | 新增代码可能绕过关键路径 | 设关键模块覆盖率门槛；至少对 `main/tools/ipc` 做阈值 |
| P2-3 | 无结构化日志/崩溃报告 | 仅 `console.warn`；无 crash reporter/opt-in telemetry | 发布后问题不可诊断 | 本地结构化日志 + 脱敏；崩溃报告需用户 opt-in |
| P2-4 | 审计可篡改/无保留策略 | SQLite 审计行可本地修改；无 hash chain/export/retention | 本地审计证据强度有限 | 明确威胁模型；可选 hash chain、导出、保留策略 |
| P2-5 | SQLite 同步访问 Main | `node:sqlite` 在 Main 同步调用 | 大数据/运行事件会阻塞窗口 | Runtime 事件批量写/队列；长查询分页 |
| P2-6 | 前端文件过大、无路由/错误边界 | `AgentsPage` ~23KB、`ModelsPage` ~20KB；简单 state 切页 | 维护和状态恢复困难 | 拆 feature 组件/hooks；引入路由或页面持久化；加 ErrorBoundary |
| P2-7 | 无依赖/供应链扫描 | 无 Dependabot、`npm audit`、SBOM | 依赖漏洞不可见 | CI 加 audit/SBOM（可容忍已知例外） |
| P2-8 | 未跟踪安全补丁/工具 | `PAGE_SECURITY.diff` 未跟踪；`tools/` 未跟踪且被 Lint 排除 | 证据/补丁边界不清 | 核对 `PAGE_SECURITY.diff` 是否已被当前代码覆盖；删除或归档；明确 `tools/` 归属 |

### P3：C1 已接受但应在后续强化的边界

- `c1.effect` 默认关闭、固定目录、仅 C1 环境；不是通用业务工具。
- C1 预分配 lifecycle 只做了 **1/1**；真实并发 2 使用的是 spawn 后 assign 的矩阵。尚未跑“预分配 + 并发 2 + 重复 N 次”组合。
- C1 的清理范围是用户明确接受的 **app-owned + 进程边界**；任意未注册 timer/listener/promise/task 的全局清理未实现。
- C1 证据使用管理员/Low Integrity 隔离夹具；不等同普通用户/安装形态。
- 这些不是当前 C1 回归，但应作为下一轮强化项，而不是遗忘。

## 2. 当前事实基线

- C1 = PASSED / ACCEPTED（人工验收，app-owned 清理 + 进程边界）
- A3 = ACCEPTED（per-user NSIS）
- B3 Runtime Gate = CLOSED（默认仅 `text.normalize`；`c1.effect` 仅 C1 环境）
- B4 = 未开放
- v0.1.0 未签名发布；PR #17 已合并 `305d12d`
- 单元：53 文件 / 985 项；CI `verify` 通过

## 3. 下一阶段推进内容

### 阶段 0：稳定化（建议先做，1 个短冲刺）

1. **单实例锁**：`requestSingleInstanceLock`、second-instance 聚焦、退出时释放；真实 Electron 双启动测试。
2. **CI 硬化**：新增 `build`、`test:isolation`（Windows job）、installer dry-run + SHA；把 C1 matrix 作为可选 nightly。
3. **文档/状态同步**：更新 `PROJECT_STATUS.json` 的 `updated/phase/next`；把历史 FAIL 段落统一标注；核对 `PAGE_SECURITY.diff`。
4. **发布基线**：未签名 installer 的 CI 产物、SHA、release checklist；暂不做签名采购。

**验收：** 双启动不共享 DB；CI 在 PR 上跑 build/isolation；状态文件与验收记录一致。

### 阶段 1：B4 与最小 Agent Runtime（产品闭环，需明确授权）

建议拆成 4 个 PR，不要一次做完整 Agent：

1. **Run 契约与迁移**：Run、RunEvent、Turn 状态机；最大轮数/预算/停止原因；取消；崩溃恢复。只做 Main 服务层 + 测试。
2. **Runtime 最小循环**：调用 B2-8 一次性模型 → 解析工具意图（暂不执行）→ 写 RunEvent → 结束。先固定单模型、无工具。
3. **B4 审批**：审批队列 IPC/UI；权限/目标/参数绑定；批准/拒绝/过期/消费；审批前不执行工具。以 `text.normalize` 或 test-only 工具做零风险闭环。
4. **Run UI**：Runs 页真实列表/详情/事件时间线/取消/错误；替换空状态。

**验收：** 创建 Agent → 运行一次模型 → 产生持久 Run/Event → UI 可查看；任何工具调用必须经过 Policy + 审批；重启后 Run 可读；取消/超时有终态。

### 阶段 2：首个真实业务工具

- 先做**只读文件/工作区工具**（固定 workspace 根、路径校验、大小限制、只读权限），再做写入；
- 或先做**HTTP GET allowlist**，但必须防 SSRF/重定向/大小限制；
- 每个工具：权限、风险等级、审批策略、取消/超时、审计、journal、清理；
- 不从任意 shell/任意目录开始。

### 阶段 3：发布与可运维性

- 代码签名/自动更新决策（当前未签名策略已接受，但需明确升级路径）；
- 崩溃报告 opt-in、结构化日志、审计导出/保留期；
- 备份/恢复、数据迁移；
- 可访问性、性能、长任务。

## 4. 建议的下一张任务卡

**第一张：P0-1 单实例锁 + P0-2 CI build/isolation**  
理由：成本低、阻断真实用户数据损坏和构建回归；不依赖 B4 授权，可立即做。

**第二张：B4 契约与 Run 迁移**  
需要用户明确授权 B4；这是产品从“配置工作台”变成“Agent 工作台”的第一步。

**不要先做：**
- 不要先扩大量工具；
- 不要先做自动更新/签名采购；
- 不要把 C1 的 test-only 证据当成产品功能。

## 5. 一句话结论

项目控制面和安全基线已达到可继续开发的水平，但**产品闭环仍为空**。下一步应先用 1 个短冲刺修单实例/CI/状态漂移，然后进入 **B4 + 最小 Run/Runtime + Run UI**；在此之前不应宣传“可运行的 Agent 工作台”。