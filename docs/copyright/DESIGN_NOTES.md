# 软件设计说明书（软著辅助材料）

**软件名称：** Aether Agent Studio 智能体工作台软件  
**版本：** V0.1.0  
**著作权人：** 【待填】  
**日期：** 2026-11-18

## 1. 设计目标

提供一个本地运行的 AI 智能体工作台，在用户可控的权限与审批边界内运行模型和工具。

设计原则：

- 默认拒绝；
- 渲染进程零 Node 权限；
- 所有 IPC 参数校验；
- 工具统一经 Registry 与 Policy Engine；
- 高风险操作需要显式审批；
- 审计可追溯；
- 数据本地保存。

## 2. 总体架构

```text
Renderer (React)
  └─ typed preload API
       └─ IPC (validated schemas)
            └─ Main services
                 ├─ Agent / Run services
                 ├─ Model config service
                 ├─ Permission grants
                 ├─ Policy Engine
                 ├─ Approval Service
                 ├─ Tool Runtime / Executor
                 ├─ Execution Journal
                 └─ SQLite repositories
```

- Renderer 不直接访问文件系统、SQLite 或 Shell；
- Preload 只暴露白名单 API；
- Main 负责权限、审批、工具执行和审计；
- SQLite 保存配置、运行、权限和日志。

## 3. 进程与信任边界

### Renderer

- 只渲染 UI；
- 所有输入经过共享 Schema；
- 不持有密钥；
- 不执行系统命令。

### Preload

- contextBridge 白名单；
- 只暴露固定 IPC；
- 不接受任意 channel。

### Main

- 校验 sender；
- 校验 IPC 参数；
- 调用服务层；
- 工具执行前做权限和审批检查。

## 4. 数据模型

主要表：

- `model_configs`
- `agents`
- `runs`
- `run_events`
- `tool_approvals`
- `tool_execution_journal`
- `agent_permission_grants`
- `permission_grant_events`
- `tool_policy_flags`
- `pending_turns`

数据库使用迁移版本管理；当前版本见 `migrations`。

## 5. 工具执行流程

```text
请求工具
  → Registry 查找
  → Policy Engine 决策
  → 需要审批？
      是 → 创建 approval / 等待用户
      否 → 继续
  → 审批消费 + journal intent（单事务）
  → 执行工具
  → 写入结果/审计
```

审批绑定：

- Agent ID；
- Run ID；
- Tool ID；
- 规范化输入摘要；
- scope = call；
- policy version。

## 6. 权限模型

- 权限显式授予；
- 默认拒绝；
- Stage 控制工具注册；
- `workspace:read`：元数据；
- `workspace:write`：创建型写入；
- 高风险工具仍拒绝或审批；
- 权限变更写入审计事件。

## 7. 工作区安全

- 固定根目录；
- 相对路径解析；
- 拒绝绝对路径、`..`、UNC；
- 拒绝符号链接/目录联接；
- 只新建，不覆盖；
- 单文件上限 64 KiB；
- 写入前检查父目录。

## 8. 错误处理

- 工具错误映射为稳定错误码；
- 审批失败默认拒绝；
- 审计失败不返回成功结果；
- 数据库异常关闭 fail-closed；
- 运行状态和事件持久化。

## 9. 可维护性

- 共享 Zod Schema；
- 单元/集成测试；
- 类型检查、Lint、构建；
- 数据库迁移可回放；
- 文档与状态记录。

## 10. 运行环境

- Windows 10/11 x64；
- Electron 44；
- Node.js 24；
- SQLite；
- React 19 + TypeScript + Vite。