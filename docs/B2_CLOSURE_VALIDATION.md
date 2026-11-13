# B2 收口验证

状态（2026-11-13）：**本地 Electron 生产文件分支 + 可运行打包目录 + 真实本机 Ollama 的收口验证通过；用户已批准合并 PR #6，并确认 B2-8 与 B2 收口人工验收通过**。本文件只记录已执行证据；安装器/asar/签名产物、真实云端和真实用户凭据仍未验证，属于后续独立范围。

> 计数说明（2026-11-14）：本文记录的 150 项 Node 隔离测试是 PR #6 合并时的基线；PR #9 合并后当前为 161 项。当前数字以[任务推进书](任务推进书.md)与[台账](实时任务开发记录.md)为准。

## 1. 基线与范围

- `main` 基线：`5544dc7`（PR #5 合并提交，合并时间 2026-11-13T03:28:15Z）。
- PR #5：`MERGED`，合并提交 `5544dc7`；B2-8 代码已进入 `main`。
- 收口分支：`codex/b2-closure-validation`；[PR #6](https://github.com/Fligymm/AetherAgentStudio/pull/6) 已创建并获用户批准合并；最新提交/合并状态见 PR 页面。
- 本轮只增加验证脚本和文档，不改变生产调用路径，不进入 B3/B4。
- 目标：验证 Renderer → Preload → Main IPC → `ModelInvocationService` → Provider 的真实 Electron 路径，并覆盖成功、校验失败、并发冲突、取消、不可用、畸形响应脱敏、凭据存储隔离和未注册窗口拒绝；另验证真实打包目录而不是仅覆盖 `app.isPackaged`。

## 2. 执行的验证

### 2.1 单元、集成与隔离

```powershell
npm test
# Vitest: 36 files / 860 tests passed
# Node isolation: 150 tests passed

npm run typecheck
npx tsc -p tsconfig.electron.json --noEmit
npm run lint
# all exit 0
```

B2-8 定向测试仍为 6 文件 / 139 项；完整单元测试数量与合并前一致。GitHub `main` 的 `Verify` 运行 `43359175830` 为 `success`。

PR #6 首轮 CI 及重跑均在既有 `tests/trust-boundary.test.ts:489` 的 1001 条审计记录测试上触发 Vitest 默认 5 秒超时；该测试本地约 0.5–1.4 秒，属于慢环境时序问题。已将该测试显式超时设为 15 秒，不改变断言或产品代码；打包目录验证提交 `6cf17c6` 的最终 `Verify` 运行 `43364052622` 成功（1m48s）。

### 2.2 真实 Electron + 本机 Ollama

命令：

```powershell
npm run test:electron-b2-e2e
```

该命令先执行 `npm run build`，再启动真实 Electron Main 入口，使用临时 profile、构建后的 `dist/` 与 `dist-electron/`，并加载生产 `file:` 分支。随后通过实际 Models UI 发起一次提示，同时连接本机 `127.0.0.1:11434` 的 `qwen2.5:3b`。

实测固定标志：

```json
{
  "ok": true,
  "productionFileBranch": true,
  "realOllama": true,
  "uiResponseMatched": true,
  "responseChars": 9,
  "responseTruncated": false,
  "validationRejected": true,
  "conflictRejected": true,
  "cancelSettledAsCancelled": true,
  "providerUnavailableMapped": true,
  "malformedBodyRedacted": true,
  "credentialBound": true,
  "credentialPlaintextNotProjected": true,
  "unregisteredSenderForbidden": true,
  "promptMarkerPersisted": false,
  "responsePersisted": false,
  "plaintextCredentialPersisted": false,
  "temporaryProfile": true
}
```

覆盖细节：

- **真实成功路径**：Models UI 中选择已保存的 Ollama 模型，输入有界提示，真实返回 `AETHER_OK`；响应文本 9 字符，未截断。
- **严格校验**：通过真实 preload 调用提交 4097 字符提示、带额外字段请求和非法模型 id，均在 IPC 边界被拒绝为 `VALIDATION_ERROR`。
- **并发冲突**：对同一模型同时发起两个请求，第二个返回 `CONFLICT`。
- **取消**：取消在途请求后，挂起的 loopback provider socket 关闭，首个请求最终为 `PROVIDER_CANCELLED`，而不是成功或超时。
- **不可用**：指向已关闭的 loopback 端口时映射为 `PROVIDER_UNAVAILABLE`。
- **畸形响应脱敏**：loopback mock 返回 `SECRET_PROVIDER_BODY`，UI 只显示固定文案 `The model provider returned an invalid response.`，页面不出现原始响应。
- **凭据**：通过真实 Windows `safeStorage` 保存一次性测试密钥后，公开结果只显示 `credentialBound=true`；`credentialRef` 和明文密钥均未投影；删除后解除绑定。
- **未注册窗口**：另一个未注册的 `BrowserWindow` 加载同一页面后调用 `invokeModel`，返回 `FORBIDDEN`。
- **不持久化**：退出后扫描临时 profile 中的 SQLite 文件，提示标记和 `AETHER_OK` 均不存在；凭据文件不包含明文测试密钥。
- **超时**：120 秒 UI 超时未做真实等待；确定性的 `ModelInvocationService` 50 ms 本地无响应测试覆盖 `PROVIDER_TIMEOUT`，取消路径另有真实 socket 覆盖。

脚本：

- `scripts/electron-b2-e2e-smoke.mjs`：外层 Electron 进程、临时 profile、Ollama 可用性检查、超时/清理、结果与落盘证据断言。
- `scripts/electron-b2-e2e-probe.mjs`：真实 Main 入口、loopback mock、Models UI 驱动和固定标志输出。
- `scripts/b2-e2e-evidence.mjs`：SQLite/凭据文件的有界落盘证据扫描。
- `scripts/b2-e2e-ollama.mjs`：本机 Ollama 与模型可用性检查。

### 2.3 可运行打包目录

命令：

```powershell
npm run test:electron-b2-packaged
```

该命令把当前安装的 Electron 发行目录复制到临时根目录，并在 `resources/app` 中放入构建后的 `dist/`、`dist-electron/`、`zod` 和测试探针；随后直接启动复制出的 `electron.exe`（不传入 app 参数），由 Electron 自然加载 `resources/app`。探针确认 `app.isPackaged=true`，再导入真实生产 Main 入口并执行与 2.2 相同的 UI/边界矩阵。

实测固定标志：

```json
{
  "ok": true,
  "packagedRuntime": true,
  "packagedDirectory": true,
  "installer": false,
  "asar": false,
  "signed": false,
  "productionFileBranch": true,
  "realOllama": true,
  "uiResponseMatched": true,
  "responseChars": 9,
  "responseTruncated": false,
  "validationRejected": true,
  "conflictRejected": true,
  "cancelSettledAsCancelled": true,
  "providerUnavailableMapped": true,
  "malformedBodyRedacted": true,
  "credentialBound": true,
  "credentialPlaintextNotProjected": true,
  "unregisteredSenderForbidden": true,
  "promptMarkerPersisted": false,
  "responsePersisted": false,
  "plaintextCredentialPersisted": false,
  "temporaryProfile": true
}
```

边界：

- 这是**真实打包目录运行时**，不是用 `app.isPackaged` 覆盖模拟的普通开发进程；`packagedRuntime=true` 由包内探针确认。
- 包内 `main` 是测试探针，探针再导入真实生产 Main 入口；它不是最终发布包入口。
- 没有生成安装器、asar 归档、签名、更新器或发布产物；`installer=false`、`asar=false`、`signed=false`。

### 2.4 当前 head 最终复核

在收口分支 head `49038af` 上重新执行（该提交相对 `main` 只增加验证脚本、文档和既有测试超时，不改变生产调用路径）：

```powershell
npm test
# Vitest: 36 files / 860 tests passed
# Node isolation: 150 tests passed

npm run test:electron-b2-e2e
# exit 0；productionFileBranch=true、realOllama=true、responseChars=9

npm run test:electron-b2-packaged
# exit 0；packagedRuntime=true、packagedDirectory=true、responseChars=9

npm run test:model-invocation:local
# exit 0；responseMatched=true、truncated=false、responseChars=9、latencyMs=2179
```

`git diff --check main...HEAD` 通过；`git diff --name-status main...HEAD` 显示生产源码未变，改动仅为验证脚本、测试超时和文档。类型检查、Lint、构建此前已在同一代码上通过，本轮 E2E 命令也重新执行了构建。

## 3. 未覆盖与限制

- **安装器/asar/签名产物未验证**：项目没有 electron-builder/electron-packager 依赖或发布脚本；已增加可运行打包目录验证，但不是安装器、asar 或签名产物。
- **真实云端未验证**：没有云凭据或云请求授权；OpenAI-compatible 仅由现有本地 mock 单测覆盖。
- **真实用户凭据/profile 未验证**：使用临时 profile 和一次性测试密钥，不读取或写入真实用户凭据。
- **120 秒真实 UI 超时未等待**：超时映射由确定性服务测试覆盖；E2E 的取消使用真实挂起 socket。
- 未验证流式、工具调用、多轮、Agent Runtime、安装/更新、真实网络故障注入或并发 UI 多窗口。
- B2 整体仍需人工验收；C1 仍为 FAIL，B3 关闭。

## 4. 验收结论

1. 用户于 2026-11-13 批准合并 [PR #6](https://github.com/Fligymm/AetherAgentStudio/pull/6)，并确认 **B2-8 与 B2 收口人工验收通过**。
2. 本文件、`npm test`、`npm run test:electron-b2-e2e` 和 `npm run test:electron-b2-packaged` 构成该验收的执行证据。
3. “可运行打包目录”不等于安装器/asar/签名发布验收；安装器/asar/签名、真实云端/用户凭据和安装包端到端属于后续独立范围，不得把本轮结果扩展解释为上述验证。