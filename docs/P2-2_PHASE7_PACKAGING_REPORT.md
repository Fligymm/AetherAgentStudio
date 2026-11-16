# P2-2 Phase 7 便携 ASAR 与数据行为报告

**状态：** 便携 ASAR 打包与升级/卸载/重装数据行为证据完成；**完整 Phase 7 系统安装器/签名未执行，阶段未验收**。  
**结果：** `PASS_PORTABLE_ASAR_DATA_BEHAVIOUR`。  
**门禁：** `C1 = FAIL`、`A3 = NOT PASSED`、B3 Runtime Gate 仍 CLOSED（仅 P2-1 `text.normalize` 例外）、B4 未开放。

## 1. 结论

在**独立临时根**中生成了可运行的 `resources/app.asar` 便携应用，并验证：

- 干净 profile 启动成功，进入生产 `file:` 分支（packaged 布局），`app:get-info` 返回 `0.1.0`；
- 升级包 `0.1.0-upgrade` 使用同一 profile，版本切换成功，数据库标记保留；
- 删除便携应用根后 profile/数据库保留；重新安装后版本/数据恢复；
- 全新 profile 重新初始化数据库，标记不存在；
- ASAR 仅含 renderer、main/preload、最小 `package.json` 和 `zod` 运行时；未包含 `tests/`、`docs/`、`scripts/`、`PAGE_SECURITY.diff`、`.env`、凭据或非 zod 依赖。

这是 **便携 ASAR 安装/升级/卸载数据行为** 的证据，**不是** NSIS/MSI 系统安装器、Program Files 安装、注册表/开始菜单/服务或签名发布验证。

## 2. 产物与哈希

| 产物 | 大小 | SHA-256 |
|---|---:|---|
| `aether-agent-studio-0.1.0.asar` | 4,005,949 | `f24d0e241acb7e50ac852354fade1df3c1e09841189983f0f4587efe3b4b8e83` |
| `aether-agent-studio-0.1.0-upgrade.asar` | 4,005,957 | `341c573158da4344ea26dee69dd57a57d6667d5afdc350336ec18504b21f2154` |
| Electron | 44.9.0 | — |

便携根由 Electron 发行目录、重命名的 `AetherAgentStudio.exe`、`resources/app.asar` 组成；未生成安装器。

## 3. 数据行为

| 阶段 | 结果 |
|---|---|
| 干净安装/启动 | page 可见；`app.getInfo().version = 0.1.0`；DB 94,208 字节、`integrity_check=ok`、`user_version=6` |
| 写入标记 | 测试在隔离 DB 写入 `p2_2_marker = retained-across-upgrade-uninstall-reinstall` |
| 升级 | 替换 `app.asar` 为 `0.1.0-upgrade`；同一 profile 启动；版本成功切换；标记保留；DB 102,400 字节、integrity ok |
| 卸载（模拟） | 删除便携应用根；profile/DB 保留；标记保留 |
| 重装 | 新便携根 + 升级 asar；同一 profile；版本/标记保留 |
| 全新重装 | 新 profile；DB 重新初始化；标记不存在 |

**契约解释：** 便携应用删除应用文件不等于删除用户数据；`userData` 位于应用根之外，因此保留。真实系统安装器的卸载契约仍需另行验证。

## 4. ASAR 内容检查

- 条目：598（v1/v2 相同数量）。
- 必需文件：`dist/renderer/index.html`、`dist-electron/electron/main/main.js`、`dist-electron/electron/preload/preload.cjs`、`node_modules/zod/*`。
- `package.json` 仅含 `name/version/private/type/main`，无 `scripts`/`dependencies`。
- 禁止路径扫描结果：**0**；已从 `zod` 副本移除 `src/`（其中含大量测试），并拒绝其他 `node_modules`。
- 未包含 `PAGE_SECURITY.diff`、`.env`、`credentials.json`、tests/docs/scripts 或证书文件。
- 这不是完整的密钥扫描、源代码审计或签名验证。

## 5. 运行方式

```powershell
npm run test:electron-p2-2
```

脚本：`scripts/electron-p2-2-packaging.mjs`；辅助测试：`scripts/electron-p2-2-packaging.test.mjs`（3 项）；新增 dev dependency：`@electron/asar@4.3.2`。`npm run test:electron-p2-2` 先跑 3 项 helper，再执行打包/数据行为矩阵；隔离套件 **198/198**、单元 **49 文件/964 项**、两套 typecheck、lint 均通过。

## 6. 未执行 / 限制

- **未构建 NSIS/MSI 安装器**；未写 Program Files、注册表、开始菜单、服务或系统卸载器。
- **未签名**；未发布/上传；签名与发布需另行批准。
- 升级仅替换包版本，未执行新的数据库 schema migration；`user_version` 保持 6。
- 单次运行；未覆盖真实终端用户 profile、多用户、并发、异常断电、回滚、磁盘满、杀软/EDR。
- “干净安装”是独立临时根/新 profile，不是干净 Windows 机器。
- `C1/A3` 前置结论未通过；P2-2 是用户显式授权下的有限范围验证，不代表 Phase 7 完成。
- 未注册第二工具；P2-1 仍是唯一单工具例外。

## 7. 门禁

`C1 = FAIL`、`A3 = NOT PASSED`、B3 Runtime Gate = CLOSED（单工具例外）、B4 未开放。P2-2 只补便携 ASAR 与数据行为证据，不关闭 Phase 7，也不替代系统安装器/签名/发布验收。