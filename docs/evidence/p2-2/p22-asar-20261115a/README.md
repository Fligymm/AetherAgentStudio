# P2-2 便携 ASAR 数据行为证据（2026-11-15）

结果：**PASS_PORTABLE_ASAR_DATA_BEHAVIOUR**。机器可读证据见 [evidence.json](evidence.json)。

## 摘要

- 生成两个 ASAR：`0.1.0` 与 `0.1.0-upgrade`；均含 renderer、main/preload、最小 `package.json` 和 `zod` 运行时。
- 可运行便携根：Electron 44.9.0 发行目录 + 重命名 `AetherAgentStudio.exe` + `resources/app.asar`。
- 干净 profile 启动成功；`app:get-info().version = 0.1.0`；DB 94,208 字节、integrity ok、`user_version=6`。
- 升级到 `0.1.0-upgrade` 使用同一 profile；版本切换、DB 标记保留。
- 删除便携应用根后 profile/DB 保留；重装后数据/标记恢复。
- 全新 profile 重新初始化，标记不存在。
- ASAR 禁止路径扫描为 0；未打包 tests/docs/scripts/`PAGE_SECURITY.diff`/`.env`/凭据/非 zod 依赖。

## 哈希

- v1: `f24d0e241acb7e50ac852354fade1df3c1e09841189983f0f4587efe3b4b8e83`，4,005,949 B
- v2: `341c573158da4344ea26dee69dd57a57d6667d5afdc350336ec18504b21f2154`，4,005,957 B

## 边界

- **不是** NSIS/MSI 系统安装器；未写 Program Files、注册表、开始菜单、服务或卸载器。
- **未签名**；未发布/上传。
- 升级只替换包版本，不是 DB schema migration。
- 单次运行；临时根/新 profile，不是干净 Windows 机器或真实用户 profile。
- `C1/A3` 未通过；P2-2 是有限范围证据，不代表 Phase 7 完成。

## 复现

```powershell
npm run test:electron-p2-2
```

脚本：`scripts/electron-p2-2-packaging.mjs`；辅助测试：`scripts/electron-p2-2-packaging.test.mjs`。