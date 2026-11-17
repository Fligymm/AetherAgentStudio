# Release Process

**状态：** 流程文档；项目决定采用 **unsigned release**，暂不申请 Authenticode 证书（申请困难且成本高）。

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

## 3. Unsigned release policy

当前产品决策：**不进行签名发布**。

- 不申请/购买 Authenticode 证书；
- 发布物明确标注 unsigned；
- 以 `SHA256SUMS.txt` 作为完整性校验；
- 发布说明和安装提示必须告知用户系统可能显示未知发布者；
- 不把 unsigned 构建声称为签名发布。

若未来重新评估签名，需要单独的安全/成本决策和发布流程变更，不与当前 Stage 1 验收绑定。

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