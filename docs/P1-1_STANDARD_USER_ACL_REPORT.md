# P1-1 非管理员与 ACL 证据报告

**状态：** 代码/脚本/测试/证据完成；**阶段未验收**。  
**门禁：** `A3 = NOT PASSED`、`C1 = FAIL`、B3 Runtime Gate = CLOSED（均未改变）。  
**证据：** [p11-standard-user-20261115c](evidence/p1-1/p11-standard-user-20261115c/README.md) / [evidence.json](evidence/p1-1/p11-standard-user-20261115c/evidence.json)。

## 1. 结论

在本机隔离根中，临时标准本地用户（`Users` 组、Medium Integrity、非管理员）成功启动了预构建应用：

- 页面目标出现并通过 DevTools 正常关闭，退出码 **0**；
- `userData` 对标准用户可写，SQLite 数据库创建成功，`PRAGMA integrity_check = ok`，标准用户直接写入探针成功；
- 应用代码目录和 Electron 目录对标准用户为 **RX**，不需要写安装目录；
- `userData`/`sessionData` 为标准用户 **M**；无 `Everyone` 的 F/M 授权；
- 未创建 `credentials.json`，未创建文件日志目录；启动日志仅为 stderr 的 DevTools 行。

这是 **P1-1 探针级 PASS**，不是 A3 通过，也不等于安装包/Program Files/真实终端用户验收。

## 2. 方法与隔离边界

1. 以管理员启动一次性包装脚本，创建名称随机的临时标准用户，加入 `Users`；密码随机生成且不写入输出、证据或日志。
2. 将 `dist`、`dist-electron`、`zod` 与 Electron 发行目录复制到 `C:\Users\Public\aether-p11-<id>`；不构建安装包，不写 Program Files，不触碰真实用户数据。
3. 仅对隔离根设置 ACL：管理员/SYSTEM 完全控制；标准用户对 `app`、`electron` 为 RX，对 `userData`、`sessionData`、证据目录为 M。未修改系统目录 ACL。
4. 以标准用户运行 `electron.exe --no-sandbox`，通过 `AAS_ELECTRON_ISOLATION` 固定 `userData`/`sessionData`；等待 `DevToolsActivePort` 与 `file:` 页面目标，随后 `/json/close`，超时才按 PID 树终止。
5. 应用退出后检查数据库完整性/可写性、数据库与目录 ACL、凭据文件是否存在、文件日志目录是否存在。

## 3. 结果

| 检查 | 结果 | 说明 |
|---|---|---|
| 非管理员 | **PASS** | `admin=false`、`highIntegrity=false`、`mediumIntegrity=true`、`usersGroup=true` |
| 应用代码只读 | **PASS** | app 目录标准用户 `(OI)(CI)(RX)` |
| Electron 只读 | **PASS** | electron 目录标准用户 `(OI)(CI)(RX)` |
| userData 可写 | **PASS** | `(OI)(CI)(M)` |
| sessionData 可写 | **PASS** | `(OI)(CI)(M)` |
| 无宽泛 ACL | **PASS** | app/electron/userData/sessionData 均无 `Everyone` F/M |
| 数据库存在 | **PASS** | 94,208 字节；`integrity_check = ok` |
| 数据库可写 | **PASS** | 标准用户创建/删除探针表成功；数据库 ACL `(I)(M)` |
| 页面目标 | **PASS** | `pageSeen=true`；关闭原因 `DEVTOOLS_CLOSE_200` |
| 干净退出 | **PASS** | `forced=false`；退出码 0 |
| 凭据文件 | 观察到不存在 | 未执行凭据保存/登录；`credentials.json` 未创建 |
| 文件日志 | 观察到不存在 | 启动日志仅在 stderr；`logDirectoryPresent=false` |

机器可读字段与 ACL 原文见 [evidence.json](evidence/p1-1/p11-standard-user-20261115c/evidence.json)。

## 3.1 验证命令

- `npm run test:isolation`：**194/194** 通过（含本夹具的 4 项辅助测试）。
- `npm run test:unit`：**48 文件 / 957 项** 通过。
- 两套 `tsc --noEmit`：退出 0。
- `npm run lint`：退出 0。
- `git diff --check`：退出 0。

为让 P0-2 的 Main 导入在隔离测试中可加载，`electron-main-paths.test.mjs` 补齐了 `tool-ipc`/`startup` mock 与 `webContents.once`；这是测试夹具适配，不改生产逻辑。

## 4. 解释

- 应用启动与数据库初始化不要求管理员权限；在本次隔离副本中，标准用户即可完成首次建库/迁移。
- 应用代码和 Electron 目录可以只读；应用没有向自身安装目录写入的硬依赖（至少首次启动路径如此）。
- `userData` 是实际写入点；数据库文件继承 `(I)(M)`，与目录 ACL 一致。
- 无 `Everyone` F/M 说明隔离根没有把写权限广播给所有交互用户；这是隔离夹具的 ACL，不是系统级 ACL 策略。
- 没有 `credentials.json` 是因为没有执行凭据保存；不能据此证明凭据文件落盘后的 ACL，只能说明父目录为 M 且未发现更宽泛授权。日志同理，当前仅 stderr。

## 5. 未覆盖 / 限制

- 不是安装包、asar、Program Files 或签名发布产物；安装目录 ACL 用的是隔离副本的模拟只读目录。
- 临时标准用户 + 临时 profile，不是真实终端用户或真实用户数据。
- 只运行一次；未做崩溃、重启、并发、升级/卸载或多账户矩阵。
- 使用 `--no-sandbox`；未验证 Chromium OS sandbox。
- **未注入 ACL/数据库失败**，因此本次没有 fail-closed 现场；失败路径由既有启动/数据库测试覆盖，但不等同于标准用户 ACL 失败注入。
- 未做凭据保存/登录，未验证凭据加密与日志脱敏。
- 未进行人工验收；A3 仍为 **NOT PASSED**。

## 6. 清理

运行后临时标准用户、profile、隔离根和 `C:\Users\Public` 下的临时目录均已删除；仓库只保留本报告与 `docs/evidence/p1-1/p11-standard-user-20261115c/`。未修改 `PAGE_SECURITY.diff`、`tools/` 或生产代码。

## 7. 复现

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass `
  -File .\scripts\isolation\standard-user-acl.ps1 `
  -Repository D:\AetherAgentStudio -RootParent C:\Users\Public
```

脚本：`scripts/isolation/standard-user-acl.ps1`、`scripts/isolation/electron-standard-user-acl.mjs`；辅助测试：`scripts/isolation/electron-standard-user-acl.test.mjs`（4 项）。