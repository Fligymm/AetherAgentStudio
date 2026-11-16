# Windows 发布与签名策略（未签名默认）

**状态：** 用户决定**暂不购买正式代码签名证书**；本轮采用**未签名安装包 + SHA-256 校验清单**，已于 **2026-11-15 人工验收通过**并发布 **v0.1.0**。正式签名保留为未来可选能力，默认关闭。  
**范围：** 构建/发布签名策略；不改变 IPC、权限、Agent Runtime 或 C1/B4 门禁。

## 1. 发布策略

- 默认生成未签名 NSIS；
- 用 `release/SHA256SUMS.txt` 校验文件完整性；
- 发布说明必须明确“未签名 / 未知发布者”；
- 不使用自签名证书冒充公共信任签名；
- 未来可通过环境变量启用正式签名，无需改代码。

详细实现见 [Windows 签名策略](WINDOWS_SIGNING_POLICY.md)。

## 2. 发布准备状态

已准备 `release/v0.1.0/`：

- `AetherAgentStudio-Setup-0.1.0.exe`
- `AetherAgentStudio-Setup-0.1.0.exe.blockmap`
- `SHA256SUMS.txt`（2 项，验证通过）
- `RELEASE_NOTES.md`
- `release.json`

发布说明见 [v0.1.0 release notes](releases/v0.1.0.md)。

**已执行：** PR #15 合并（`cbda4d8`）、tag `v0.1.0`、GitHub Release 创建与资产上传。

## 3. 未签名发布流程

1. 代码冻结：提交、推送分支、PR/CI、合并（需明确批准）；
2. 构建：`npm run build:installer`；
3. 验证：
   - 安装器/应用 `Get-AuthenticodeSignature` = `NotSigned`；
   - `npm run verify:checksums` = OK；
   - VM 标准用户安装、启动、卸载/重装（本轮已做过安装/启动）；
4. 记录 SHA-256、大小、证据；
5. 发布：GitHub Releases（需明确批准）；上传安装器 + `SHA256SUMS.txt`；
6. 发布说明写明：未签名、SHA-256 校验方式、SmartScreen 可能出现未知发布者警告。

## 4. 当前证据

- [签名策略证据](evidence/signing-policy/README.md)
- 安装器：0.1.0，123,735,648 B，SHA-256 `a887f4a66082189f7dffd1268be1ce8255782d4e66d861ffee3e3c693ab76565`
- 安装器/应用：`NotSigned`
- SHA256SUMS：4 项，验证 OK，篡改检测 OK
- VM：Win11 标准用户安装 74 文件并启动成功

## 5. 未来正式签名（可选）

启用条件：

```powershell
$env:AAS_CODE_SIGNING = '1'
$env:CSC_LINK = 'C:\secure\codesign.pfx'
$env:CSC_KEY_PASSWORD = '<secret>'
npm run build:installer
```

或证书库：

```powershell
$env:AAS_CODE_SIGNING = '1'
$env:CSC_NAME = '<certificate subject/thumbprint>'
```

若请求签名但没有配置证书，构建会**失败关闭**，不会静默产出未签名包。

未来可选供应商（当前不采购）：

- Azure Artifact Signing：Public Trust 不覆盖中国大陆主体；
- TrustAsia/DigiCert/VSign：国内服务商，需报价和身份审核；
- WoSign 等国内 CA：需先验证 Windows 信任链和 SmartScreen；
- 自签名：仅本地测试，不用于发布。

## 6. 发布执行记录

- 未购买/申请证书；
- 未签名；
- 已提交、合并 PR #15、创建 tag `v0.1.0` 并发布 GitHub Release；
- 未改变 C1/A3/B3/B4 结论。

## 7. 门禁

`A3 = ACCEPTED（per-user NSIS；未签名）`；`C1 = FAIL（冻结）`；B3 Runtime Gate CLOSED；B4 未开放。  
未签名不改变 A3 的安装形态验收，但发布说明不得暗示已获得公共信任签名。