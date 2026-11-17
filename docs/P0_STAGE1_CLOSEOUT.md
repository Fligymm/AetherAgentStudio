# P0 Stage 1 Closeout

**状态：** 代码/测试/本地构建完成；安装包运行验收仍受当前沙箱限制。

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
| 安装/卸载实机验收 | **未完成** | 当前 Codex/DSH 沙箱拒绝 Electron GUI 启动 |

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

- 在普通桌面安装/升级/卸载并运行 Electron；
- 签名发布（无证书）；
- B4 通用门禁开放（保持 CLOSED）。

因此 P0 代码工作可关闭，但“安装包运行验收”必须在非沙箱环境人工完成。