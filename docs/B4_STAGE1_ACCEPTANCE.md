# B4 Stage 1 打包模块验收证据

**状态：** 自动化打包目录 Main 模块冒烟通过；**不是** Electron UI/安装包/人工验收，B4 通用门禁仍为 CLOSED。

## 证据命令

```text
npm run test:electron-b4-stage1
```

脚本：

- `scripts/b4-stage1-packaged-smoke.mjs`
- `scripts/b4-stage1-probe.mjs`

它从 `dist-electron`、zod 组装最小 packaged-directory app，在临时 profile 中执行编译后的数据库、grants、ToolRuntime 与 workspace metadata 工具。

## 本次证据

见 `docs/B4_STAGE1_PACKAGED_SMOKE_EVIDENCE.json`：

- migration v11 / stage flag = 1；
- grant `workspace:read` 后 `workspace.list`/`stat` 成功；
- 无 grant 与撤销后均为 `MISSING_PERMISSION`；
- 文件内容未出现在输出；
- 只返回元数据。

## 仍未覆盖

- Electron 窗口/IPC/UI 真实点击；
- 安装包、签名、升级；
- Stage 1 人工 sign-off；
- approval-binding v2 / Stage 2。

## Approval-binding v2 范围

- 已新增 approval-binding-v2 纯函数 scaffolding 与测试；未接入 ApprovalService，未新增 binding_version 迁移。
- 正式启用需 Stage 2 迁移、旧 pending/approved 审批失效处理和 ToolExecutor 事务改造。

上述完成前不得宣布 B4 Stage 1 验收完成或开放通用工具门禁。