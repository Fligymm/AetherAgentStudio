# Windows 构建与签名策略

**状态：** 默认 **未签名**；正式代码签名改为可选、显式启用。用户已于 **2026-11-15 人工验收通过**本轮“默认未签名 + SHA-256”策略。  
**范围：** 仅构建/发布签名策略；不改变 IPC、权限、Agent Runtime 或安全门禁。

## 1. 决策

Aether Agent Studio 为个人 Electron Windows 桌面项目，当前主要用于软件著作权、简历展示、本地开发/测试和演示，不以 Microsoft Store 或面向公众的大规模商业分发为目标。

因此：

- 默认**不要求**正式 Authenticode 证书；
- 默认生成**未签名** Windows 安装包；
- 用 **SHA-256 清单**校验发布文件完整性；
- 保留未来通过环境变量接入正式 OV/EV/云签名的能力；
- 不使用自签名证书冒充受 Windows 公共信任的正式签名。

## 2. 签名类型

| 类型 | 当前策略 | 说明 |
|---|---|---|
| 应用主程序 `Aether Agent Studio.exe` | 默认不签 | electron-builder 的 `win.signAndEditExecutable=false` 阻止签名和资源编辑 |
| NSIS 安装器/卸载器 | 默认不签 | 未配置证书时不触发 Authenticode |
| Microsoft Store / MSIX | 未使用 | 本项目不通过 Store 分发 |
| SHA-256 校验清单 | 始终生成 | 完整性校验，不是发布者身份签名 |

## 3. 默认未签名构建

```powershell
npm run build:installer
```

默认行为：

- `AAS_CODE_SIGNING` 未设置或为 `0`；
- `CSC_IDENTITY_AUTO_DISCOVERY=false`；
- electron-builder 以 `--config.win.signAndEditExecutable=false` 运行；
- 生成 `release/Aether Agent Studio Setup <version>.exe`；
- 生成并验证 `release/SHA256SUMS.txt`；
- 若环境中误设了证书变量，也不会自动签名。

CI 在 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) 中显式设置：

```yaml
AAS_CODE_SIGNING: "0"
CSC_IDENTITY_AUTO_DISCOVERY: "false"
```

## 4. 可选正式签名

只有显式设置以下变量才启用：

```powershell
$env:AAS_CODE_SIGNING = '1'
$env:CSC_LINK = 'C:\secure\codesign.pfx'       # 或 WIN_CSC_LINK
$env:CSC_KEY_PASSWORD = '<secret>'             # 不要写入仓库/日志
npm run build:installer
```

或使用证书库条目：

```powershell
$env:AAS_CODE_SIGNING = '1'
$env:CSC_NAME = '<certificate subject/thumbprint>'
npm run build:installer
```

行为：

- 若 `AAS_CODE_SIGNING=1` 但没有任何签名身份（`CSC_LINK`/`WIN_CSC_LINK`/`CSC_NAME`），构建在开始前失败，**不会静默生成未签名包**；
- 设置后 electron-builder 以 `--config.win.signAndEditExecutable=true` 运行；
- `CSC_IDENTITY_AUTO_DISCOVERY` 默认转为 `true`；
- 应用主程序和安装器由 electron-builder 按配置签名；
- SHA-256 清单在签名完成后生成，因此校验值对应最终发布文件。

**安全要求：**

- PFX、密码、令牌 PIN 不提交 Git、不写日志、不放进普通配置；
- 使用受保护的文件路径和 CI Secret；
- 若证书泄露，立即吊销并重新签发；
- 自签名只允许本地测试，必须标注“不受公共信任”。

## 5. SHA-256 校验清单

生成：

```powershell
npm run checksums
```

验证：

```powershell
npm run verify:checksums
```

`build:installer` 会自动执行生成 + 验证。

清单格式为 GNU `sha256sum` 兼容：

```text
<64-hex-sha256>  <filename>
```

覆盖 `release/` 下的 `.exe` 和 `.blockmap` 发布文件；不包含 `SHA256SUMS.txt` 自身。验证器会检查：

- 清单格式；
- 重复条目；
- 文件缺失/多出；
- 实际 SHA-256 与清单一致。

也可用 PowerShell 独立核对：

```powershell
Get-FileHash -Algorithm SHA256 'release\Aether Agent Studio Setup 0.1.0.exe'
Get-Content 'release\SHA256SUMS.txt'
```

注意：**SHA-256 只能证明文件未被改动，不能证明发布者身份**。要证明发布者，需要正式 Authenticode 签名。

## 6. 验收判定口径

- **代码修改完成**：脚本/配置/CI 已修改；
- **构建通过**：`npm run build:installer` 退出 0，安装器存在；
- **测试通过**：`verify:checksums`、未签名检查、VM 安装/启动等命令通过；
- **人工验收**：由用户确认发布策略与产物；本轮不代替人工验收。

## 7. 明确不做

- 不生成或使用伪造发布者证书；
- 不将自签名描述为公共信任签名；
- 不因未签名而修改 IPC、权限、Runtime、审计或安全策略；
- 不执行提交、推送、发布，除非另有明确授权。