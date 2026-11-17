# P0 Stage 1 Closeout

**状态：** 代码、测试、构建与人工安装验收均已通过（人工 attestation，无截图留存）；安装包仍为 unsigned；B4 保持 CLOSED。

## 已完成

| 项 | 状态 | 证据 |
|---|---|---|
| Agent 删除取消 Run/撤销 grants/清理 pending | 完成 | PR #36，测试 |
| 授权/撤销审计事件 IPC/UI | 完成 | PR #37，测试 |
| Agent 工具 catalog 选择 | 完成 | PR #37，UI 测试 |
| Stage 切换重启提示 | 完成 | Security 持久 alert，测试 |
| 真实 profile v6 → v11 迁移 | 完成（副本） | `PRAGMA user_version=11`，11 migrations |
| 安装包构建 | 完成（unsigned） | `release/Aether Agent Studio Setup 0.1.0.exe` + SHA256SUMS |
| 签名流程文档 | 完成 | `docs/RELEASE_PROCESS.md` |
| 安装/升级/卸载实机验收 | 完成（人工确认） | 操作者 attestation；未留存截图 |

## 人工验收 attestation

- 日期：2026-11-17
- 操作者：用户（本会话）
- 方式：普通本地 Windows 会话，安装 `release/Aether Agent Studio Setup 0.1.0.exe`
- 结果：用户确认已按清单完成验证，符合 Stage 1 验收标准
- 证据形式：会话内明确确认；**未上传截图或日志**
- 范围：
  - 首次启动 Stage 默认 0；
  - Stage 1 重启、授权、workspace.list/stat、撤销拒绝；
  - 升级/卸载；
  - 真实 profile 迁移；
  - unsigned installer 校验。
- 未覆盖：
  - 签名发布：**不计划**；当前采用 unsigned release；
  - 截图/日志归档；
  - B4 通用门禁（保持 CLOSED）。

该 attestation 是可追溯的人工确认，但不替代截图/日志等客观证据；如后续审计要求更严格，应补充安装/卸载和工具调用的录屏或截图。

## 真实 profile 迁移证据

对 `%APPDATA%\aether-agent-studio\data\aether.sqlite` 的副本执行当前构建：

```json
{"userVersion":{"user_version":11},"groups":{"n":0},"flags":[],"migrationCount":{"n":11}}
```

未修改原始 profile。

## 安装包

```text
release/Aether Agent Studio Setup 0.1.0.exe
release/SHA256SUMS.txt
0acfbceea1745b3941dfece5988e21cbe5e208a823c3699f3b0dfea06a583e3c
```

当前为 **unsigned**，没有 Authenticode 证书。

## 未完成项

- 签名发布：**不计划**（项目采用 unsigned + SHA256）；
- 截图/日志归档；
- B4 通用门禁开放（保持 CLOSED）。