# B2-7 真实 safeStorage 隔离 Smoke

## 目的

用真实 Electron `safeStorage`（Windows DPAPI）验证生产 `ElectronSafeStorageEncryption` + `FileCredentialStore` + `CredentialService` 的写入、跨进程重开和解绑路径。该 Smoke 使用一次性测试密钥，不读取用户凭据，不访问网络，不启动 Renderer 或真实数据库 Smoke。

## 命令

```powershell
npm run test:electron-safe-storage
```

命令先构建 Electron Main/Preload，再执行 `scripts/electron-safe-storage-smoke.mjs`。父进程生成随机引用和测试密钥，启动两个隔离的 Electron 探针进程；输出含固定布尔标志和跨进程编排所需的临时模型 UUID/版本，不输出密钥、凭据引用或密文。

## 隔离与数据边界

- 使用工作区内的临时 profile `.safe-storage-smoke-*`，设置 `app.setPath('userData', profile)` 和 `--user-data-dir`；完成后在 `finally` 中递归删除。
- 测试密钥是随机生成的一次性值，仅通过子进程环境变量传入；不会写入源码、日志、普通数据库或响应。SQLite 仅保存 `credential:<uuid>` 引用，凭据文件只保存 `safeStorage` 密文。
- 不读取真实 `%APPDATA%`/用户 profile，不发起真实本地或云端模型请求，不创建窗口。
- 测试 harness 显式移除 `ELECTRON_RUN_AS_NODE`，避免 Electron 被当作 Node 启动；探针使用 `--no-sandbox` 仅用于该测试进程，不代表生产窗口的安全设置。

## 覆盖流程

1. 第一个 Electron 进程创建临时 SQLite 和模型，调用 `CredentialService.save`；校验公开 `credentialBound=true`、内部引用存在、`safeStorage` 加解密往返和密文文件不含明文。
2. 第二个 Electron 进程重新打开同一 profile 和数据库，读取密文并调用 `CredentialService.delete`；校验公开 `credentialBound=false`、数据库绑定清除、密文条目删除、再次删除为幂等空操作。
3. 父进程独立读取凭据文件，确认写入阶段和删除阶段都未出现测试密钥；删除后引用和条目均不存在。

## 结果（2026-11-13）

```text
ok: true
available: true
encryptedAtRest: true
reopenedInNewProcess: true
unbound: true
idempotentUnbind: true
absentAfterReopen: true
sameProfile: true
```

命令退出 0；用户于 2026-11-13 确认 B2-7 人工验收通过。该结果证明真实 Windows `safeStorage` 可完成上述路径，不代表真实用户凭据、真实模型请求、打包应用或完整 Electron 端到端流程已验证。

## 已知限制

- 只验证 Windows 当前用户环境下的 DPAPI 路径；其他平台需在对应 OS 凭据后端可用时单独验证。
- 测试密钥仍在子进程环境变量中短暂存在；这是测试 harness 的边界，不适用于真实用户密钥传递。
- 使用工作区临时 profile，而非用户 profile；失败或被强制终止时可能留下临时目录，需要人工清理。
- 未验证凭据轮换策略、恢复、旧密文清理、OS 凭据库条目隔离、真实账号权限或 Renderer 端到端流程。
- 该 Smoke 通过并已人工验收，但不改变 B2 的总体验收状态；真实模型验证另行授权。