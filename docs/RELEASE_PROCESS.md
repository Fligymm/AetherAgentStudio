# Release Process

**状态：** 流程文档；当前发布仍为 unsigned，除非明确提供签名证书。

## 1. 版本与前置

1. 更新 `package.json` version；
2. 更新 CHANGELOG / PROJECT_STATUS；
3. 确认 `main` CI（verify + isolation）通过；
4. 确认 B4/Stage 门禁状态与验收证据对应。

## 2. 构建

```powershell
npm ci
npm run build:installer
```

产物：

```text
release/Aether Agent Studio Setup <version>.exe
release/win-unpacked/
release/SHA256SUMS.txt
```

默认策略：

```text
AAS_CODE_SIGNING=0
```

即：unsigned build，`signAndEditExecutable=false`。

## 3. 签名发布

只有提供签名身份时才允许签名构建：

```powershell
$env:AAS_CODE_SIGNING = '1'
$env:CSC_LINK = 'C:\secure\aether.pfx'
$env:CSC_KEY_PASSWORD = '<secret>'
npm run build:installer
```

要求：

- PFX/密码只放在受保护环境或 CI Secret；
- 不写入仓库、日志、普通数据库；
- 无证书时脚本拒绝“请求签名但产出 unsigned”的情况；
- 签名后重新生成并校验 `SHA256SUMS.txt`。

## 4. 安装验收

在**非沙箱普通 Windows 用户**上：

1. 安装到自定义目录；
2. 首次启动，确认 Stage 默认 0；
3. 升级安装，确认 v10/v11 数据迁移与已有 Agent 可读；
4. 验证 Stage 1 授权/撤销/workspace 元数据工具；
5. 卸载，确认用户数据保留策略符合预期。

当前环境限制：Codex/DSH 沙箱下 Electron GUI 启动被拒绝，因此安装包运行验收必须在普通桌面会话完成。

## 5. 回滚

- 保留上一个已签名 installer + SHA256；
- 迁移失败时不得自动降级数据库；恢复需备份；
- 安装包和发布记录必须保留人工 sign-off。

## 6. 禁止

- 不把 unsigned 构建声称为签名发布；
- 不在缺少签名身份时伪造签名；
- 不绕过 CI 或人工验收直接发布。