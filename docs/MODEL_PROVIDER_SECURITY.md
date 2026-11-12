# Model Provider 与凭据安全（B2-1 / B2-2）

状态：B2-1 与 B2-2 代码及自动测试已实现，等待人工验收。B2-2 的测试只使用 fake transport 和本机回环 mock server；**不发起真实云端或本地模型请求，不读取或写入真实凭据，不接 IPC/UI**。通过自动测试不等于 B2 或产品阶段验收。

## 1. 范围

B2-1 建立安全原语：

- 共享连接测试请求/结果、Provider 失败分类、公开错误映射、凭据引用与密钥格式；
- Main 侧端点准入：词法规则、DNS 解析、私网/保留地址拒绝、Ollama 回环限制；
- 凭据存储接口、内存实现、加密文件实现和 Electron `safeStorage` 适配；
- 负向测试与安全边界文档。

B2-2 建立实际连接路径：

- `NodeHttpTransport`：固定到已解析地址的 HTTP(S) GET，不重新解析主机名；
- `OpenAiCompatibleProvider`：`GET <base>/models`；
- `OllamaProvider`：`GET <base>/api/tags`；
- `ProviderConnectionService`：按 `modelConfigId` 读取配置、执行端点准入、读取 `credentialRef`、注入密钥、调用适配器并投影结果；
- 超时、取消、禁止重定向、TLS 默认校验、响应大小和 Schema 校验。

不包含：

- 真实模型生成、流式输出、工具调用、重试或对话历史；
- 模型配置与凭据的绑定、轮换、删除生命周期；
- Renderer IPC、Preload API、模型管理 UI、连接测试按钮；
- 真实云端/本地模型验证、真实凭据写入；
- 任意 Shell、文件工具、Agent Runtime 或审批 UI。

## 2. 威胁模型

| 威胁 | 当前控制 | 仍未解决 |
|---|---|---|
| SSRF / 访问本机或云元数据地址 | B2-1 词法准入 + DNS 私网/保留地址拒绝；B2-2 传输层直接连接已解析地址，不使用代理，不重新解析 | 网络层路由、操作系统代理、TLS 中间盒；生产部署仍需边界审查 |
| 云端任务被静默切到本地或反向切换 | Provider 类型与端点规则绑定；Ollama 仅回环，云端仅公网 HTTPS；传输层固定本次解析地址 | 用户确认与运行时目标绑定属于 B2-3/后续 |
| 重定向绕过端点准入 | 传输层不跟随 3xx，适配器将 3xx 映射为 `ENDPOINT_REJECTED` | 无 |
| DNS 重绑定 | 先用 `resolveEndpoint` 解析并校验，再把第一个地址交给 `hostname`；传输层不调用系统 DNS | 单地址无回退；IPv6/多地址策略仍可加强 |
| 凭据进入普通数据库、日志、错误或 Renderer | 业务库只存引用；仅服务层读取并注入认证头；结果不含密钥；错误固定码 | 同一用户权限下的恶意进程、内存转储、系统级备份 |
| 凭据文件被篡改/损坏 | 严格 JSON/版本/base64 校验；解密失败、加密不可用均失败关闭，不重置文件 | 文件删除导致凭据丢失；恢复/轮换流程 |
| Provider 返回超大、畸形或恶意响应 | 传输层 256 KiB 上限；JSON + Zod 形状校验；错误不包含响应正文 | 流式响应、压缩炸弹、复杂嵌套 JSON 的 CPU/内存预算 |
| TLS 被降级或证书错误被忽略 | 使用 `https.request`，不设置 `rejectUnauthorized: false`；SNI 使用原始主机名 | 尚无真实 HTTPS 集成测试；证书/代理/企业 TLS 检查待后续 |
| 原始 Provider 响应/URL/密钥泄漏 | 公开结果只含 provider、模型名、延迟、检查时间；错误映射固定码 | 适配器/服务仍需持续代码审查 |

## 3. 端点准入

`resolveEndpoint` 的执行顺序：

1. 复用 `isPermittedModelEndpoint`：拒绝非 ASCII、反斜杠、百分号、查询串、片段、userinfo、点段、云端 IP 字面量和非 HTTPS 云端地址；Ollama 只接受 `localhost`、`127.0.0.1`、`[::1]` 且根路径。
2. 对主机名做 DNS 解析，要求至少一个地址，且地址必须是合法 IPv4/IPv6。
3. 云端：所有解析地址必须是公网地址；混合公网/私网也拒绝。Ollama：所有地址必须是回环地址。
4. 返回 URL、规范化主机名和已解析地址，供传输层固定连接目标。

## 4. DNS 固定传输

`NodeHttpTransport` 的约束：

- 只接受 `HostAddress[]` 且地址必须是合法 IP；主机名字符串会被拒绝，避免二次 DNS；
- 连接使用 `addresses[0]`；`Host` 头保留原始 `url.host`；HTTPS 的 SNI 保留原始主机名；
- `agent: false`，不读取环境代理，不复用连接；
- 不实现任何 3xx 跟随；3xx 原样返回给适配器拒绝；
- 支持 `AbortSignal` 取消和请求级超时；
- 响应累计超过 256 KiB 立即失败；
- TLS 使用默认证书校验，不关闭 `rejectUnauthorized`；
- 所有底层 socket/TLS/超时错误映射为固定 `HttpTransportError`，不保留原始错误。

限制：只使用第一个地址，没有 Happy Eyeballs、重试或跨地址回退；没有真实 HTTPS 服务器的自动测试；生产代理、企业 TLS 和网络中间盒仍需专项验证。DNS 解析和凭据存储读取没有调用方可控的独立 deadline，仍受操作系统/存储实现超时约束；当前超时只覆盖实际 HTTP(S) 请求。

## 5. Provider 适配器与连接测试服务

- `OpenAiCompatibleProvider` 请求 `<base>/models`，设置 `Accept`、`User-Agent`，仅在存在凭据时设置 `Authorization: Bearer ...`；不发送 chat/completions。
- `OllamaProvider` 请求 `<base>/api/tags`，不发送认证头。
- 状态映射：401/403 → `AUTH_FAILED`；3xx → `ENDPOINT_REJECTED`；429/5xx → `PROVIDER_UNAVAILABLE`；其他非 2xx → `PROVIDER_UNAVAILABLE`。
- 响应必须为 JSON 对象：OpenAI 要求 `data` 数组，Ollama 要求 `models` 数组；否则 `RESPONSE_INVALID`。不要求配置的模型名一定出现在列表中，避免别名/代理造成误判。
- `ProviderConnectionService` 只接受 `{ modelConfigId }`；从 Main 侧配置仓库读取 `ModelConfig`，按 `baseUrl`/`providerType` 做端点准入，读取 `credentialRef`，校验密钥格式后注入适配器。
- 延迟只测量适配器调用；结果 `{ providerType, modelName, latencyMs, checkedAt }` 不含 URL、密钥或原始响应。
- 缺少模型 → `NOT_FOUND`；缺少凭据 → `CREDENTIAL_UNAVAILABLE`；私网/混合 DNS → `ENDPOINT_REJECTED`；超时 → `PROVIDER_TIMEOUT`；取消 → `PROVIDER_CANCELLED`；畸形响应 → `PROVIDER_RESPONSE_INVALID`。

当前没有 IPC/Preload/UI，也没有把该服务接入应用启动流程；这些属于 B2-3。

## 6. 凭据存储

- 引用格式：`credential:<lowercase-uuid>`；语法合法不代表调用者拥有该引用。
- 业务数据库只保存引用；`model_configurations.credential_ref` 不保存密钥。
- `FileCredentialStore` 使用 `{ version: 1, entries }` JSON，条目值为 `safeStorage` 密文（base64）。
- 文件默认位于 Electron `app.getPath('userData')/credentials.json`；目录 `0o700`、文件 `0o600`（Windows ACL 仍需发布阶段复核）。
- 缺失文件视为空；损坏、版本不支持、非法 base64、解密失败、系统加密不可用均失败关闭，不自动清空或覆盖。
- 写入采用同目录临时文件 + rename；同一实例内串行化，避免并发丢失更新。
- 密钥不得进入日志、错误消息、IPC 响应、源码或普通数据库字段。
- `ElectronSafeStorageEncryption` 只在 Main、`app` ready 后创建；`safeStorage` 不可用时拒绝读写。

限制：`safeStorage` 提供 OS 级静态加密，不等同于 Windows Credential Manager 的条目隔离；同一用户权限的恶意程序、内存转储、系统备份仍可能读取。后续应评估 OS 凭据库、DPAPI 作用域、备份/迁移和轮换策略。

## 7. 公开错误

新增固定公开错误码：

- `ENDPOINT_REJECTED`：端点不合规、DNS/IP 策略拒绝或收到 3xx；
- `CREDENTIAL_UNAVAILABLE`：凭据不存在于受保护存储、解密失败或系统加密不可用；
- `PROVIDER_AUTH_FAILED`：Provider 拒绝凭据；
- `PROVIDER_UNAVAILABLE`：网络/DNS/Provider 暂不可用；
- `PROVIDER_TIMEOUT`：超时；
- `PROVIDER_CANCELLED`：调用方取消；
- `PROVIDER_RESPONSE_INVALID`：响应不符合预期 Schema 或超过大小限制。

Main 内部 `ProviderFailureCode` 到公开错误码的映射是固定的；原始异常、URL、密钥、认证头和 Provider 响应正文不得进入公开错误。

## 8. 自动验证

实际执行（2026-11-12，Windows，Node 24.18.0）：

```text
npx vitest run tests/http-transport.test.ts tests/provider-adapters.test.ts tests/provider-connection-service.test.ts
# 3 files / 39 tests passed

npm run test:unit
# 31 files / 768 tests passed

npx tsc -p tsconfig.electron.json --noEmit   # exit 0
npm run typecheck                            # exit 0
```

B2-2 新增 39 项：传输 8、适配器 16、连接服务 15。B2-1 的 77 项仍通过；完整测试从 729 增至 768。

`npm run lint` 全量执行被工作区中既有的未跟踪文件 `tools/dsh-status-badge/lib/client.js` 阻断（2 个既有错误，非本切片代码）；对 B2-1/B2-2 源文件和测试执行 `npx eslint` 通过。`git diff --check` 退出 0，仅有既有 LF/CRLF 提示。

B2-2 测试中的真实 socket 只连接 `127.0.0.1` 的临时 mock server；没有外部 DNS、云端请求、真实凭据或真实模型。

## 9. 已知限制与下一步

1. B2-3 再接 IPC/Preload/UI：只允许 `modelConfigId`，连接测试结果不暴露密钥；Renderer 不提供任意 URL。
2. 模型管理 UI 需要凭据输入、替换/删除、错误提示和“测试连接”按钮；凭据生命周期仍需单独设计。
3. 真实本地 Ollama/云端兼容服务需在用户明确授权后做人工验证；当前 `/models` 探测可能不适合所有兼容服务，需准备替代探测策略。
4. 流式输出、工具调用、重试、代理、企业 TLS、IPv6 多地址回退和 DNS 重绑定对抗仍需后续安全审查。
5. 在完成 B2-3 和真实人工验证前，不得宣称 B2 完成，不得进入 B3/B4。