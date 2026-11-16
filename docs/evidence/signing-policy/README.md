# Windows 签名策略调整证据（2026-11-16）

结果：**未签名构建 + SHA-256 清单 + VM 安装/启动 = PASS**；用户已于 **2026-11-15 人工验收通过**。  
正式代码签名默认关闭；未生成/使用自签名证书。已发布 v0.1.0 GitHub Release。

## 构建

- 命令：`npm run build:installer`
- 策略：`AAS_CODE_SIGNING` 未设置 → unsigned
- 安装器：`release/v0.1.0/AetherAgentStudio-Setup-0.1.0.exe`
- 大小：123,735,648 B
- SHA-256：`a887f4a66082189f7dffd1268be1ce8255782d4e66d861ffee3e3c693ab76565`
- `Get-AuthenticodeSignature`：**NotSigned**
- `release/win-unpacked/Aether Agent Studio.exe`：**NotSigned**

## SHA-256 清单

- 生成：`npm run checksums`
- 验证：`npm run verify:checksums` → `SHA256SUMS OK (4 files)`；发布暂存清单 `release/v0.1.0/SHA256SUMS.txt` 为 2 files，独立验证 OK
- 独立 `Get-FileHash` 与清单一致；
- 篡改副本后哈希变化：`tamperDetected=true`；
- 清单格式：GNU `sha256sum` 兼容。

见 [SHA256SUMS.txt](SHA256SUMS.txt)。

## 可选签名路径

- `AAS_CODE_SIGNING=1` 且无 `CSC_LINK`/`WIN_CSC_LINK`/`CSC_NAME` 时，构建在开始前失败（exit 1），不会静默生成未签名包；
- 提供证书后，脚本会以 `signAndEditExecutable=true` 交给 electron-builder，应用和安装器按配置签名；
- 本轮没有证书，未执行签名。

## VM

- Windows 11 / VirtualBox 7.2.22；
- 标准用户 `aas\fligymm`，非管理员；
- NSIS 静默安装到 `%LOCALAPPDATA%\A3FINAL`；
- 安装 74 文件；安装器/应用均 `NotSigned`；
- 应用启动成功（截图 [vm-final-app.png](vm-final-app.png)）。

## 边界

- 未签名包会有未知发布者/SmartScreen 警告；
- SHA-256 只证明完整性，不证明发布者；
- 已发布到 GitHub Releases：[v0.1.0](https://github.com/Fligymm/AetherAgentStudio/releases/tag/v0.1.0)；
- CI 仅设置 unsigned 环境，不构建安装器。

原始证据：[evidence.json](evidence.json)、[raw](raw/)。