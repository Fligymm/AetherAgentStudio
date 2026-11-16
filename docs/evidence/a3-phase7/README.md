# A3 / Phase 7 Win11 VM 安装器证据（2026-11-15）

结果：**PASS_NSIS_STANDARD_USER_INSTALL_MATRIX**；用户已于 2026-11-15 **人工验收通过**，接受 **per-user NSIS 安装形态**（A3 = ACCEPTED）。**C1 仍 FAIL（冻结）**；正式签名已决定暂不采购，采用未签名 + SHA-256 策略。

## 环境

| 项目 | 观察 |
|---|---|
| 虚拟化 | Oracle VirtualBox 7.2.22 |
| Guest | Windows 11 (64-bit)，VM `AAS` |
| 用户 | `aas\fligymm` |
| 管理员 | **否**（`elevated=false`） |
| 网络 | VM 配置为 NAT；guest 可访问 host `10.0.2.2:8123` |
| 宿主 | Windows 11 build 22631 |

## 安装器

- **NSIS**，electron-builder 26.18.0，**未签名**，`perMachine=false`；
- 安装到 `C:\Users\fligymm\AppData\Local\A3NSIS`（每用户自定义目录，不是 Program Files）；
- 安装 **74** 个文件，含 `resources/app.asar`、Electron 运行时和 `Uninstall Aether Agent Studio.exe`；
- 使用**普通用户**安装，无需管理员。

| 版本 | 文件 | 大小 | SHA-256 |
|---|---|---|---|
| 0.1.0 | `release/Aether Agent Studio Setup 0.1.0.exe` | 123,735,648 B | `1E0FE3873729D1DD3DD49082D0E552B491F5FADF4E72BE5149298810851666DE` |
| 0.1.1 | `release/Aether Agent Studio Setup 0.1.1.exe` | 123,735,543 B | `7B9058744EAD4F6BA8F1A8967193FF1FD6303E85A5B5A7D4D25BAE8C938E2744` |

## 结果

| 阶段 | 结果 |
|---|---|
| NSIS 全新安装/启动 | 成功；`app:get-info` 返回 `0.1.0`；74 文件 |
| 中文界面 | `主导航`、`Aether 智能体工作室`；截图 [vm-nsis-installed.png](vm-nsis-installed.png) |
| 升级 | `/S /D=...` 覆盖为 `0.1.1`；同 profile；标记保留 |
| 卸载 | 应用目录删除；profile 与标记保留 |
| 重装 | 74 文件恢复；app `0.1.1` 启动；标记保留 |

标记：`nsis-retained-across-upgrade-uninstall-reinstall`。数据库主文件 4096 B。

## 证据

- [evidence.json](evidence.json)
- [raw posts](raw/)
- [NSIS 安装后中文界面](vm-nsis-installed.png)
- [安装过程截图](vm-nsis-install.png)

## 边界

- 自定义每用户目录，不是 Program Files；未验证桌面/开始菜单快捷方式（构建配置已禁用）；
- 未签名、未发布；
- 升级只是包版本变化，不是 DB schema migration；
- 单次 VM 运行，未做多用户/多机矩阵；
- 未做人工验收；**A3 仍 NOT PASSED（冻结）**，本证据不改变 C1/A3 门禁。