# B2-8 一次性模型调用

状态（2026-11-13）：已实现并通过 [PR #5](https://github.com/Fligymm/AetherAgentStudio/pull/5) 合并到 `main`（`5544dc7`），自动验证、本机 Ollama Smoke 与 B2 收口 Electron E2E 通过；**B2-8 与 B2 收口已人工验收通过**。B2 已按已定义范围完成，未进入 B3/B4。B2-7 的 PR #4 已合并到 `main`（合并提交 `bf7a089`）；本文记录其后的 B2-8 变更。

## 1. 范围与边界

B2-8 只增加“对已保存模型发送一次有界文本提示并显示有界文本响应”的最小能力：

- 仅非流式一次性调用；不启动 Agent Runtime，不调用工具，不创建/持久化对话，不重试，不自动切换 Provider。
- 仍由 Renderer 通过严格 Preload 白名单发起；Main 根据 `modelConfigId` 读取保存的模型、端点和凭据引用。
- Renderer 不能提交 URL、认证头、Provider 类型、模型名、输出 token 数或额外字段。
- 支持现有两类 Provider：OpenAI-compatible `POST <base>/chat/completions` 与 Ollama `POST <base>/api/chat`。
- 不新增密钥字段、不把密钥/引用/原始 Provider 响应投影到 Renderer。
- 不包含流式输出、系统提示词管理、多轮上下文、工具调用、真实云端调用验证或 Agent 运行。

## 2. 公共契约

共享实现：[src/shared/model-invocation.ts](../src/shared/model-invocation.ts)。

请求 `modelInvocationRequestSchema`：

- 只允许 `{ modelConfigId, prompt }`，使用 `strictObject`；额外字段拒绝。
- `modelConfigId` 复用现有 UUID Schema。
- `prompt` 最大 `4096` 字符，拒绝空白、空字符串和除换行/制表符外的控制字符。
- 提示词不写入数据库、不进入日志、不出现在公开错误中。

结果 `modelInvocationResultSchema`：

- 只允许 `providerType`、`modelName`、`text`、`truncated`、`latencyMs`、`completedAt`。
- `text` 非空、最大 `16384` 字符；超出时由 Provider 适配器截断并置 `truncated=true`。
- `latencyMs` 为 0–600000 的整数；`completedAt` 使用现有严格 UTC 毫秒时间戳。
- 不包含原始 Provider JSON、URL、DNS 地址、请求头、`credentialRef`、密钥、prompt 或堆栈。

取消请求只接受 `{ modelConfigId }`，结果固定为 `null`。

IPC 通道：

- `model:invoke`：严格请求元组 + 严格公开结果。
- `model:cancel-invocation`：严格取消请求 + `null`。
- Preload 在调用 Main 前验证请求，在返回 Renderer 前验证响应；主进程再次验证 sender 和请求。

## 3. Main 侧实现

- `ModelInvocationService`：读取模型配置、解析端点、按需读取凭据、调用 Provider、执行超时/取消并构造固定投影。
- `ModelInvocationCoordinator`：同一模型最多一个在途调用；重复请求返回 `CONFLICT`；取消通过同一个 `AbortSignal` 传递；取消后即使 Provider 返回成功也不报告成功。
- 默认生成超时为 `120000 ms`，允许测试注入更短超时；普通连接测试仍为 10 秒。
- 端点继续使用现有准入策略：Ollama 仅回环，OpenAI-compatible 仅 HTTPS 公网，DNS 解析一次并固定首个地址。
- `NodeHttpTransport` 扩展为有界 `POST`：请求体最大 64 KiB，自动设置精确 `Content-Length`，不跟随重定向，响应仍受 256 KiB 上限约束。
- Provider 适配器只接受字符串 `message.content`/`choices[0].message.content`；空、畸形、超长或非 2xx 响应按现有固定错误分类失败关闭。
- Ollama 不发送凭据；OpenAI-compatible 仅在已绑定凭据时发送 Bearer 认证头。
- 所有错误映射到现有公开 `ErrorCode`：`ENDPOINT_REJECTED`、`CREDENTIAL_UNAVAILABLE`、`PROVIDER_AUTH_FAILED`、`PROVIDER_UNAVAILABLE`、`PROVIDER_TIMEOUT`、`PROVIDER_CANCELLED`、`PROVIDER_RESPONSE_INVALID` 等。

## 4. Models UI

- 每个模型新增 “Prompt” 入口；一次只打开一个提示面板。
- 面板包含 “Test prompt” 文本域（`maxLength=4096`）、Run prompt、Cancel 和 Close。
- 运行中禁用重复提交和其他模型写操作；可取消；取消只发送模型 id。
- 成功只显示响应文本、耗时和截断提示；失败显示固定公开错误；不显示原始响应、URL 或凭据。
- 提示词和响应只存在于当前 Renderer 内存视图，关闭面板/切换操作后不持久化。
- 响应以 React 文本节点和 `<pre>` 展示，不解释为 HTML；超长响应在面板内滚动。

## 5. 验证记录

2026-11-13 本机执行：

- 定向 Vitest：`tests/model-invocation.test.ts`、`tests/model-invocation-service.test.ts`、`tests/http-transport.test.ts`、`tests/provider-adapters.test.ts`、`tests/preload.test.ts`、`tests/renderer.test.tsx`，6 文件 / 139 项通过。
- 完整 `npm run test:unit`：36 文件 / 860 项通过。
- 两套 TypeScript 检查：Renderer/Shared/Tests 与 Electron/Main/Preload 均通过。
- `npm run lint` 通过；`npm run build` 通过。
- 真实本机 Ollama：`npm run test:model-invocation:local`，模型 `qwen2.5:3b`，固定提示要求只返回 `AETHER_OK`。真实服务/适配器/固定地址传输链路返回 `responseMatched=true`、`truncated=false`、`responseChars=9`、`latencyMs=2193`，命令退出 0。该 Smoke 使用临时模型配置和空凭据存储，不写数据库、不读取真实用户凭据、不调用云端。
- B2 收口 `npm run test:electron-b2-e2e` 退出 0：真实 Electron Main、构建后的 Renderer/Preload、临时 profile、实际 Models UI 和本机 `qwen2.5:3b`，返回 `AETHER_OK`（9 字符、未截断）；并覆盖严格校验、同模型冲突/取消、关闭端口不可用、畸形响应脱敏、真实 `safeStorage` 测试凭据、未注册窗口拒绝及提示词/响应/明文测试密钥未落盘。详见 [B2 收口验证](B2_CLOSURE_VALIDATION.md)。
- B2 收口 `npm run test:electron-b2-packaged` 退出 0：复制真实 Electron 发行目录，在 `resources/app` 中加载构建产物，不覆盖 `app.isPackaged`；`packagedRuntime=true`，同一矩阵通过。该验证是可运行打包目录，不是安装器/asar/签名产物。
- 未执行：真实云端模型、真实用户凭据/profile、安装器/asar/签名产物、流式输出、工具调用、B3/B4。120 秒 UI 超时未真实等待，由 50 ms 服务测试覆盖。

真实 Smoke 命令：

```powershell
npm run test:model-invocation:local
# 收口 E2E（真实 Electron + Models UI + 本机 Ollama）：
npm run test:electron-b2-e2e
# 打包目录验证（真实 Electron resources/app，不是安装器）：
npm run test:electron-b2-packaged
# 可选：
# $env:AETHER_TEST_MODEL = 'qwen2.5:3b'
# $env:AETHER_OLLAMA_URL = 'http://127.0.0.1:11434'
```

## 6. 已知限制

- 生成超时为固定 120 秒；模型冷加载可能接近该值，超出时返回固定 `PROVIDER_TIMEOUT`，当前不提供 Renderer 级超时配置。
- 输出上限按 UTF-16 字符截断，不保证按 Unicode 字素/Token 边界；截断是显式布尔值，不返回 token 使用量。
- 真实 Ollama Smoke 只证明当前 Windows 用户、当前版本、`qwen2.5:3b` 的本地路径；不证明其他模型、代理/防火墙或云端兼容性。
- Renderer UI 单测使用 mock bridge；B2 收口已有真实 Electron 生产 `file:` 分支 E2E 和可运行打包目录验证，但仍不是安装器/asar/签名产物验证。
- 不持久化提示词/响应，因此没有历史、审计内容或重放能力；后续若持久化需重新做数据范围、脱敏和审计设计。
- 不实现流式、系统提示词、多轮、工具调用或自动重试；这些属于后续阶段，需单独授权。

## 7. 验收建议

人工验收时建议：

1. 使用已保存的本地 Ollama 模型打开 Prompt 面板，发送固定短提示，确认响应、耗时和截断提示。
2. 取消一个进行中的本地调用，确认 UI 显示取消且不显示成功响应。
3. 使用错误模型名/停止 Ollama，确认只显示固定错误，不泄露 URL、原始响应或堆栈。
4. 检查关闭面板后提示词/响应不再显示，检查数据库/日志无提示词、响应、密钥或凭据引用。
5. 明确 B2-8 通过不代表真实云端、安装器/asar/签名发布或 B2 整体完成。