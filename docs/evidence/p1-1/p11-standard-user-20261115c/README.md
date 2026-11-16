# P1-1 非管理员与 ACL 证据（2026-11-15）

最终结果：**PASS（仅限本隔离探针；A3 仍未通过）**。机器可读证据见 [evidence.json](evidence.json)。

## 结论

临时标准本地用户（`Users` 组、Medium Integrity、非管理员）在独立副本中成功启动预构建应用：

- DevTools 页面目标出现，正常关闭，退出码 **0**；
- `userData` 可写，SQLite 数据库创建成功（94,208 字节，`PRAGMA integrity_check = ok`），标准用户直接写入探针成功；
- 应用代码目录与 Electron 目录对该用户为 **RX**（只读），不需要写安装目录；
- `userData`/`sessionData` 对该用户为 **M**，无 `Everyone` 的 F/M 授权；
- 未创建 `credentials.json`；未创建文件日志目录。启动日志为 stderr 的 DevTools 行。

## 运行方式

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass `
  -File .\scripts\isolation\standard-user-acl.ps1 `
  -Repository D:\AetherAgentStudio -RootParent C:\Users\Public
```

包装脚本创建临时标准用户，将 `dist`、`dist-electron`、`zod` 与 Electron 发行目录复制到 `C:\Users\Public\aether-p11-<id>`，只对该隔离根设置 ACL，然后以该用户启动 `electron.exe --no-sandbox`。探针通过 `AAS_ELECTRON_ISOLATION` 固定 `userData`/`sessionData`，不触碰真实用户数据。

## 关键证据

| 项目 | 观察 |
|---|---|
| 账户 | `desktop-g4eaacd\aetherp11sb15ade8d` |
| SID | `S-1-5-21-1057037829-2365013125-914412052-1009` |
| 管理员 / 高完整性 | `false` / `false`；Medium / Users = `true` |
| app 目录 ACL | 标准用户 `(OI)(CI)(RX)` |
| Electron 目录 ACL | 标准用户 `(OI)(CI)(RX)` |
| userData / sessionData | 标准用户 `(OI)(CI)(M)` |
| 数据库 ACL | 标准用户 `(I)(M)` |
| 宽泛 ACL | 无 `Everyone` F/M |
| 数据库 | 94,208 字节，`integrity_check = ok`，可写 |
| 页面目标 / 退出 | 已观察到 / `DEVTOOLS_CLOSE_200`，退出码 0 |
| 凭据 / 文件日志 | 未创建 / 未创建 |

## 边界

- 这是**隔离副本**，不是安装包、Program Files、签名发布产物或 asar。
- 临时标准用户与临时 profile，不是真实终端用户；密码未写入证据或日志。
- 单次启动，未做崩溃/重启/ACL 失败注入；因此不能证明失败路径 fail-closed，也不能替代 A3 人工验收。
- 使用 `--no-sandbox`；未验证 Chromium OS sandbox。
- 未执行凭据保存/登录，`credentials.json` 缺失是预期结果；其保护只能说明父目录 ACL 为 M 且无宽泛授权。
- 未修改系统 ACL；只修改隔离根。
- 临时账户、profile 和隔离根已在运行后删除；仓库仅保留本证据。

## 门禁

`A3 = NOT PASSED`、`C1 = FAIL`、B3 Runtime Gate = CLOSED 均未改变。本证据只补“非管理员启动 + 隔离根 ACL + userData/DB 可写”这一项。