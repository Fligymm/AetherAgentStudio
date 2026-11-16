# A3 / Phase 7 安装器验证记录（已人工验收）

**状态：** 用户已于 2026-11-15 **人工验收通过**，接受 **per-user NSIS 安装形态**；随后决定**暂不购买正式代码签名证书**，采用**未签名安装包 + SHA-256 清单**。  
**结论：** **A3 安装形态 = ACCEPTED（用户人工验收）**；**C1 仍 FAIL（冻结）**；**Phase 7 = 未签名发布策略**。

## 1. 安装器与 VM

- VM：VirtualBox 7.2.22，Windows 11，VM `AAS`；
- 用户：`aas\fligymm`，标准用户，`elevated=false`；
- 安装器：electron-builder 26.18.0 NSIS，未签名，`perMachine=false`；
- 安装路径：`C:\Users\fligymm\AppData\Local\A3NSIS`（每用户自定义目录）；
- 安装文件：74 个，含 Electron 运行时、`resources/app.asar`、卸载器；
- 构建方式：本地 electron-builder + npmmirror 的 NSIS 工具缓存；`TEMP/TMP` 改到短路径后编译成功。

**安装器哈希：**

| 版本 | 路径 | 大小 | SHA-256 |
|---|---|---|---|
| 0.1.0 | `release/Aether Agent Studio Setup 0.1.0.exe` | 123,735,648 B | `1E0FE3873729D1DD3DD49082D0E552B491F5FADF4E72BE5149298810851666DE` |
| 0.1.1 | `release/Aether Agent Studio Setup 0.1.1.exe` | 123,735,543 B | `7B9058744EAD4F6BA8F1A8967193FF1FD6303E85A5B5A7D4D25BAE8C938E2744` |

> `npm run build:installer` 现已使用 `scripts/electron-build-installer.mjs`（本地缓存/npmmirror、短 `TEMP`）。重新生成的 0.1.0 为 123,735,563 B / `CD639CB5626627F81C3926226A2D3DB358CBD6C80744F390EDC5A198DEF00651`，已单独做 74 文件全新安装验证；完整矩阵使用上表先前构建。

## 2. 已执行

- NSIS 全新安装 + 启动：`0.1.0`，74 文件；
- 中文界面：`主导航` / `Aether 智能体工作室`；
- 升级：同目录 `/S /D=...` 覆盖为 `0.1.1`，同 profile，标记保留；
- 卸载：`Uninstall Aether Agent Studio.exe /S` 删除应用目录；profile/标记保留；
- 重装：74 文件恢复，`0.1.1` 启动，标记保留；
- 证据：[evidence.json](evidence/a3-phase7/evidence.json) / [README](evidence/a3-phase7/README.md) / [中文界面截图](evidence/a3-phase7/vm-nsis-installed.png)。

## 3. 人工验收结论

- 用户人工验收**通过**；
- 接受 **per-user NSIS 安装**作为本阶段安装形态；
- 因此 **A3 安装形态验收 = ACCEPTED**；
- 不再要求本阶段补 Program Files/per-machine；快捷方式/ACL 作为后续发布强化项，不阻断本次验收；
- **C1 控制面仍未通过**，A3 验收不等于 C1 关闭。

## 4. 签名/发布策略

用户决定暂不购买正式代码签名证书：

- 默认未签名 NSIS；
- 生成 `release/SHA256SUMS.txt` 并验证；
- 发布说明明确未签名/可能未知发布者；
- 不使用自签名冒充正式签名；
- 保留 `AAS_CODE_SIGNING=1` + 证书环境变量的可选正式签名路径；
- 未提交/推送/发布。

详见 [Windows 签名策略](WINDOWS_SIGNING_POLICY.md) 与 [签名策略证据](evidence/signing-policy/README.md)。

## 5. 门禁

`A3 = ACCEPTED（用户人工验收；per-user NSIS）`、`C1 = FAIL（冻结）`、`B3 Runtime Gate = CLOSED（仅 text.normalize）`、`Phase 7 = 未签名发布策略`、`B4 未开放`。

本文件是安装形态验收记录；C1 仍未通过。