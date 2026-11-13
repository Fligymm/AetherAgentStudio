# Model Provider 与凭据安全（B2-1..B2-8）

状态：B2-1、B2-2、B2-3、B2-4、B2-5a、B2-5b、B2-6、B2-7、B2-8 已人工验收；B2-8 一次性模型调用已合并到 `main`（PR #5，`5544dc7`），并通过自动验证、本机 Ollama Smoke 与 B2 收口 Electron E2E；**B2-8 与 B2 收口已人工验收通过，B2 按已定义范围完成**。B2-7 真实 `safeStorage` 隔离 Smoke 已通过并已人工验收；PR #4 已合并到 `main`（`bf7a089`）。B2-8 使用真实本机 `qwen2.5:3b` 做过一次固定提示调用，但**不写真实用户凭据、不调用云端、不持久化提示词或响应**；测试与 Smoke 不读取真实用户 profile。公开模型仍只增加布尔 `credentialBound`，不公开引用、密钥或存储路径；目标变更仍只清除绑定，按用户确认**不自动删除旧密文**。安装器/asar/签名产物、真实云端、真实用户凭据和发布级端到端仍属后续独立范围，需单独授权。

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

B2-3 建立最小桌面闭环：

- 共享严格 IPC 请求/响应契约：测试与取消都只接受 `{ modelConfigId }`；
- Main 侧活动测试协调器：同一模型最多一个在途测试，取消通过 AbortSignal 传递；
- Preload 白名单方法及请求/响应校验；
- Models UI 的测试、取消、加载、成功、失败和取消展示，只使用固定公开错误；
- B2-3 本身不新增模型写入、凭据输入或任意 URL 入口；B2-4 另行开放模型配置写入。

B2-4 扩展模型配置管理：

- 创建/更新/删除使用严格 ModelConfig Schema，Renderer 不能提交 `credentialRef`、密钥或额外字段；
- 更新必须携带 `expectedVersion`；删除要求确认并继续受凭据绑定及 Agent 引用保护；
- 凭据输入、绑定、轮换和删除仍不包含，后续由 B2-5a 单独开放。

B2-5a 扩展凭据生命周期：

- 共享严格请求契约：保存只接受 `{ id, expectedVersion, secret }`，删除只接受 `{ id, expectedVersion }`，额外字段拒绝；
- Main-only `CredentialService`：生成新引用、写入受保护存储、以 `expectedVersion` 更新数据库引用；数据库失败清理新密文，旧密文清理失败不回滚成功绑定；
- 解绑先移除数据库引用，再尽力删除密文；无绑定删除为版本化幂等操作；
- 结果只含公开模型与 `credentialBound`，不返回密钥或引用；Preload 与 Models UI 不把密钥放入模型草稿；
- 生产装配与 Provider 连接测试共享同一个 `safeStorage` 存储实例。

B2-5b 硬化：

- 目标字段变化仍只清除数据库绑定；按用户确认**不自动删除旧密文**，保留可恢复性，孤儿密文继续列入已知限制。
- 新增 `FileCredentialStore` + 临时 SQLite 的保存、重启、替换、解绑、幂等删除和加密不可用失败关闭测试；注入测试用可逆变换，不调用真实 `safeStorage`。
- 未新增 Renderer 字段、权限或生产写入路径；测试值不进入 IPC 响应、模型投影或日志。

B2-6 扩展只读状态：

- `PublicModelConfig` 增加布尔 `credentialBound`；Main 投影时根据内部 `credentialRef` 计算，不返回引用或密钥；
- 新建模型为 false；绑定/替换后为 true；解绑、目标字段变化或无绑定为 false；
- 严格公开 Schema、IPC/Preload 响应和 Models UI 同步要求/展示该布尔值，额外字段继续拒绝；
- UI 只显示 “Credential saved”/“No credential saved”，不显示存储路径、引用或错误详情。

B2-7 扩展真实 `safeStorage` 隔离验证：

- 使用工作区临时 profile、真实 Electron `safeStorage` 和一次性随机测试密钥，启动两个探针进程；
- 第一个进程通过生产 `createElectronCredentialStore` + `CredentialService.save` 验证写入和密文不含明文；
- 第二个进程重开同一 profile/SQLite，读取密文并解绑，验证公开 `credentialBound=false`、数据库引用/密文条目消失和幂等解绑；
- 不读取真实用户 profile，不发起网络请求，不写真实用户凭据；测试密钥仅在子进程环境中短暂存在，不进入日志、IPC、数据库或输出。

B2-8 增加一次性非流式模型调用：

- 共享严格契约只允许 `{ modelConfigId, prompt }` 或取消 `{ modelConfigId }`；提示最大 4096 字符，额外字段、空白和控制字符拒绝；
- Main-only `ModelInvocationService` 读取保存配置、端点准入、按需凭据、固定 120 秒超时和 AbortSignal；协调器限制同一模型最多一个在途调用；
- `NodeHttpTransport` 增加有界 POST（请求体最大 64 KiB、精确 `Content-Length`、不跟随重定向）；OpenAI-compatible 调用 `/chat/completions`，Ollama 调用 `/api/chat`；
- 公开结果只含 Provider、模型名、最大 16384 字符文本、`truncated`、耗时和完成时间；不返回原始响应、URL、请求头、引用、密钥或提示词；
- Provider 响应只接受字符串 `message.content`/`choices[0].message.content`，空、畸形、超长或非 2xx 失败关闭；Ollama 不发送凭据；
- Models UI 增加 Prompt 面板、Run/Cancel/Close、固定错误和截断提示；提示词与响应不持久化，响应按文本节点展示。

不包含：

- 流式输出、工具调用、重试、多轮对话/系统提示词管理或对话历史；
- 真实用户 profile/生产凭据写入、真实云端验证（B2-7 只覆盖隔离的真实 OS 加密路径；B2-8 只验证本机 Ollama）；
- 凭据恢复、轮换策略、备份/迁移、OS 凭据库条目隔离；
- 任意 Shell、文件工具、Agent Runtime 或审批 UI。

## 2. 威胁模型

| 威胁 | 当前控制 | 仍未解决 |
|---|---|---|
| SSRF / 访问本机或云元数据地址 | B2-1 词法准入 + DNS 私网/保留地址拒绝；B2-2 传输层直接连接已解析地址，不使用代理，不重新解析 | 网络层路由、操作系统代理、TLS 中间盒；生产部署仍需边界审查 |
| 云端任务被静默切到本地或反向切换 | Provider 类型与端点规则绑定；Ollama 仅回环，云端仅公网 HTTPS；传输层固定本次解析地址 | 用户确认与运行时目标绑定仍属后续 |
| 重定向绕过端点准入 | 传输层不跟随 3xx，适配器将 3xx 映射为 `ENDPOINT_REJECTED` | 无 |
| DNS 重绑定 | 先用 `resolveEndpoint` 解析并校验，再把第一个地址交给 `hostname`；传输层不调用系统 DNS | 单地址无回退；IPv6/多地址策略仍可加强 |
| 凭据进入普通数据库、日志、错误或 Renderer | 业务库只存引用；B2-5a 凭据服务在 Main 写入受保护存储，响应不含密钥/引用；错误固定码 | 同一用户权限下的恶意进程、内存转储、系统级备份 |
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

### B2-3 IPC、Preload 与模型 UI

- `provider:test-connection` 与 `provider:cancel-test` 都使用严格 `modelConfigId` 请求；Renderer 不能提交任意 URL、认证头或密钥。
- Main 在数据库初始化后创建唯一的 `ConfigurationRepository`、`ProviderConnectionService`、`ProviderConnectionCoordinator`；协调器按 `modelConfigId` 保存 `AbortController`。
- 同一模型已有在途测试时返回 `CONFLICT`；取消幂等，只中止对应控制器；即使底层忽略取消并返回成功，协调器也不会把已取消的测试报告为成功。
- IPC 处理器复用可信 sender 校验、严格请求/响应 Schema 和固定错误映射；协调器未装配时失败关闭为 `DATABASE_ERROR`。
- Preload 在调用前校验请求，在返回后校验包装结果；非法响应映射为 `INVALID_RESPONSE`，IPC 拒绝映射为 `IPC_UNAVAILABLE`。
- Models UI 逐模型显示测试/取消按钮、`Testing`/`Connected`/`Failed`/`Cancelled` 状态和固定错误文案；不显示原始异常、响应正文或认证信息。
- B2-3 当时仍不提供凭据输入、真实模型生成或 Runtime；模型配置 CRUD 由 B2-4、凭据生命周期由 B2-5a、一次性生成由 B2-8 分别开放。

### B2-4 模型配置管理 IPC 与 UI

- `model:create`、`model:update`、`model:delete` 使用严格 ModelConfig Schema；创建/更新请求不能包含 `credentialRef`、认证头、密钥或额外字段。
- Main 复用 `ConfigurationService` 和可信 sender 校验；更新必须携带 `expectedVersion`，版本不匹配返回 `CONFLICT`。
- 删除必须确认并携带版本；有凭据绑定或当前/历史 Agent 引用时继续返回 `CONFLICT`，不静默删除。
- Renderer 可编辑名称、Provider、端点、模型名和能力声明；目标（Provider/端点/模型名）变化时服务清除既有凭据引用，避免跨目标复用旧密钥。
- 当前不提供凭据输入、绑定、轮换或删除；因此可创建无凭据模型，但云端连接测试可能因缺少凭据失败。

### B2-5a 凭据生命周期 IPC 与 UI

- 新增 `credential:save`、`credential:delete`；处理器复用可信 sender、严格请求/响应 Schema 和固定错误映射，结果只含公开模型与 `credentialBound`。
- `CredentialService` 不接受 `credentialRef`：引用由 Main 生成，避免调用方指定或复用其他模型的引用。
- 保存顺序为“先写密文、再更新引用”；数据库更新失败时删除刚写入的密文，避免孤儿；旧密文删除失败时保留成功绑定，孤儿不可通过模型引用使用。
- 解绑顺序为“先删引用、再删密文”；密文删除失败不影响解绑结果；没有绑定时按版本校验后幂等返回。
- 目标字段变化仍由 `ConfigurationService` 清除引用；旧密文不会自动删除，B2-5a/B2-5b 均不在该路径上扩大清理权限。
- Models UI 使用独立密码表单；密钥不进入模型草稿，成功/取消后清除，错误只显示固定公开文案。连接测试结果在保存/替换/解绑后重置。
- B2-5a 只使用 `MemoryCredentialStore`；真实 `safeStorage` 写入未在该切片验证。
- B2-5b 使用 `FileCredentialStore` 与测试用可逆变换验证文件持久化/重开，不调用真实 `safeStorage`，不自动删除目标变更后的旧密文。

### B2-5b 凭据文件持久化验证

- 测试用可逆变换仅用于区分明文/密文和验证重开；不提供真实加密强度，不能替代 OS `safeStorage` 验证。
- 持久化测试覆盖文件不出现明文、重启后引用/密文可读、替换后旧条目删除且新条目持久化、解绑后重开无引用/密文、无绑定删除幂等。
- 加密不可用时保存返回 `CREDENTIAL_UNAVAILABLE`，模型版本和绑定不变。
- 目标字段变化仍只清除绑定；旧密文保留，避免不可恢复的隐式删除。该选择由用户确认，孤儿密文是已知限制。

### B2-6 凭据状态可见性

- 公开模型增加 `credentialBound` 布尔值，表示是否存在内部绑定；它不证明密文仍可解密，也不提供引用；
- `projectModelConfig` 只在 Main 内根据引用计算，绑定/替换/解绑结果与列表页保持一致；
- `publicModelConfigSchema` 使用严格对象并要求该字段；含 `credentialRef`、密钥或额外字段的响应仍被拒绝；`modelCredentialResultSchema` 还拒绝内层模型与外层 `credentialBound` 不一致的结果；
- Models UI 只渲染布尔状态；状态刷新来自重新加载的公开列表，不缓存密钥或引用。

### B2-7 真实 safeStorage 隔离 Smoke

- 父脚本创建随机 `credential:<uuid>` 引用和一次性测试密钥，在 `.safe-storage-smoke-*` 临时 profile 中启动两个 Electron 探针；完成后删除 profile。
- 第一个探针确认 `safeStorage.isEncryptionAvailable()`、加解密往返，创建临时 SQLite/模型并调用 `CredentialService.save`；校验公开 `credentialBound=true`、内部引用存在、`credentials.json` 不含明文。
- 第二个探针重新打开同一 profile/SQLite，读取密文并调用 `CredentialService.delete`；校验公开 `credentialBound=false`、数据库引用清除、密文条目消失、再次解绑幂等。
- 父脚本独立检查凭据文件，确认写入和删除阶段都不出现测试密钥；输出含固定布尔标志和跨进程编排所需的临时模型 UUID/版本，不输出密钥、凭据引用、密文或文件内容。
- 边界：不使用真实 `%APPDATA%`/用户 profile，不启动 Renderer/窗口，不发网络请求，不写真实凭据；`npm run test:electron-safe-storage` 是独立命令，不并入 `npm test`。
- 限制：只验证当前 Windows 用户下的 DPAPI 路径；测试密钥仍在子进程环境中短暂存在；未验证打包应用、真实用户 profile、恢复/轮换、OS 凭据库条目隔离或完整端到端流程。详见 [SafeStorage Smoke](SAFE_STORAGE_SMOKE.md)。

### B2-8 一次性模型调用

- Renderer 不能提供 URL、认证头、Provider 类型、模型名、输出 token 数或额外字段；Main 通过 `modelConfigId` 读取保存配置，避免任意目标入口。
- 提示最大 4096 字符，拒绝空/空白和除换行/制表符外的控制字符；提示不写数据库、不写日志、不进入公开错误。
- 默认超时 120 秒；取消通过 Main 协调器的 `AbortSignal` 传递，取消后不报告成功。同一模型最多一个在途调用，重复请求返回 `CONFLICT`。
- 有界 POST：请求体最大 64 KiB，精确设置 `Content-Length`；不跟随重定向。响应仍受 256 KiB 上限约束，输出投影最大 16384 字符并带 `truncated`。
- 端点准入与连接测试一致：Ollama 仅回环，OpenAI-compatible 仅 HTTPS 公网；DNS 解析一次并固定首个地址。
- Provider 解析只接受有界字符串内容；空、畸形、超长和非 2xx 响应失败关闭。Ollama 不发送凭据，OpenAI-compatible 仅在已有绑定时发送 Bearer 头。
- 真实 Smoke 只使用临时模型配置和空凭据存储，调用本机 `qwen2.5:3b` 的固定提示；不写 SQLite、不读取真实用户凭据、不调用云端。输出只含布尔匹配、Provider/模型、耗时和字符数。
- 限制：未验证真实云端、真实用户凭据、安装器/asar/签名产物、流式输出、工具调用或 Agent 运行；输出按 UTF-16 字符截断，不保证字素/Token 边界。详见 [一次性模型调用](MODEL_INVOCATION.md)。

### B2 收口验证

- 新增 `npm run test:electron-b2-e2e`：真实 Electron Main、生产 `file:` 分支、构建后的 Renderer/Preload、临时 profile、实际 Models UI 与本机 Ollama `qwen2.5:3b`。
- 覆盖成功响应、4097 字符/额外字段/非法 id 拒绝、同模型 `CONFLICT`、取消后 socket 关闭并返回 `PROVIDER_CANCELLED`、关闭端口 `PROVIDER_UNAVAILABLE`、畸形响应固定错误且原始正文不进入页面。
- 真实 Windows `safeStorage` 写入一次性测试凭据后，公开结果仅含 `credentialBound=true`，不含引用或明文；删除后解绑。
- 未注册 `BrowserWindow` 的 `invokeModel` 返回 `FORBIDDEN`。
- 退出后扫描临时 SQLite 与凭据文件，提示词标记、响应 `AETHER_OK` 和明文测试密钥均未落盘。
- `npm run test:electron-b2-packaged` 另行复制真实 Electron 发行目录并加载 `resources/app`，不覆盖 `app.isPackaged`；`packagedRuntime=true`，同一矩阵退出 0。它是可运行打包目录，不是安装器/asar/签名产物。
- 两条 E2E 均已退出 0；完整 `npm test`、两套类型检查、Lint、构建通过。120 秒 UI 超时未真实等待，由 50 ms 服务测试覆盖。详见 [B2 收口验证](B2_CLOSURE_VALIDATION.md) 与 [PR #6](https://github.com/Fligymm/AetherAgentStudio/pull/6)（未合并）。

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

实际执行（2026-11-13，Windows，Node 24.18.0）：

```text
npx vitest run tests/model-invocation.test.ts tests/model-invocation-service.test.ts tests/http-transport.test.ts tests/provider-adapters.test.ts tests/preload.test.ts tests/renderer.test.tsx
# 6 files / 139 tests passed

npm test
# unit: 36 files / 860 tests passed
# isolation: 150 tests passed

npx tsc -p tsconfig.electron.json --noEmit   # exit 0
npm run typecheck                            # exit 0
npm run lint                                 # exit 0
npm run build                                # exit 0

npm run test:model-invocation:local
# exit 0; real qwen2.5:3b returned AETHER_OK; responseMatched=true,
# truncated=false, responseChars=9, latencyMs=2193
```

B2-8 新增 34 项测试：契约/协调器 13、服务 9、传输 2、Provider 适配器 5、Preload 2、Renderer 3。完整单元测试从 34 文件 / 826 项增至 36 文件 / 860 项。B2-7 不增加 Vitest 数量，保留独立 Electron 集成 Smoke；B2-8 增加独立真实本机 Ollama Smoke。Node 隔离套件在 B2-8 Main 装配变更后同步补齐 mock import 白名单，稳定工作区下 150/150 通过；该套件会检测运行期间的工作区变化，不能与文档/源码写入并发执行。

`npm run lint` 全量通过：`eslint.config.js` 只将未跟踪的 DSH 浏览器插件目录 `tools/dsh-status-badge/**` 排除出应用范围，不修改该文件或关闭应用规则；`npx eslint src tests` 同样通过。范围理由见 [ESLint 扫描范围](LINT_SCOPE.md)。`git diff --check` 退出 0，仅有既有 LF/CRLF 提示。

B2-2/B2-3/B2-8 测试中的真实 socket 只连接 `127.0.0.1` 的临时 mock server；没有外部 DNS、云端请求、真实凭据。B2-3/B2-4/B2-5a/B2-5b/B2-6/B2-8 的 IPC/UI 测试使用 fake tester、签名结果、`MemoryCredentialStore`/测试用文件存储、mock 服务和 fake bridge，不启动 Electron；B2-6 只断言公开布尔状态，不包含引用或密钥；B2-8 的 UI 测试断言只提交模型 id 与提示、固定错误/取消和响应投影。B2-7 启动两个真实 Electron 探针，但只使用临时工作区 profile、一次性随机密钥和临时 SQLite；它验证真实 `safeStorage` 写入、跨进程重开和解绑，不等于真实用户 profile、打包应用或完整端到端流程。B2-8 的真实 Ollama Smoke 直接调用构建后的 Main 服务/适配器/传输，使用临时模型配置和空凭据存储，不写数据库、不读取用户凭据、不调用云端。B2 收口 E2E 另启动真实 Electron、实际 Models UI 和临时 profile，使用一次性测试凭据与本机 Ollama；打包目录验证还复制真实 Electron 发行目录并加载 `resources/app`（`packagedRuntime=true`），但它不是安装器/asar/签名产物，也不读取真实用户凭据。`FileCredentialStore` 的 Vitest 测试仍使用测试用可逆变换。

## 9. 已知限制与下一步

1. B2-3、B2-4、B2-5a、B2-5b、B2-6、B2-7 已人工验收；B2-6 的公开绑定状态、无引用/密钥返回和 UI 展示均已验收；B2-7 的真实 `safeStorage` 隔离 Smoke 已通过并已验收；B2-8 已合并到 `main` 并通过自动验证、本机 Ollama Smoke 与 B2 收口 Electron E2E，**已人工验收通过**。
2. B2-7 只在隔离 profile 中验证真实 OS 加密路径；真实用户 profile/生产凭据写入、恢复/轮换策略、OS 凭据库条目隔离仍需单独授权。`MemoryCredentialStore` 和测试用文件存储只能证明服务编排/文件格式，不应被解释为生产凭据安全。目标字段变化后旧密文不会自动删除，孤儿条目仍需后续显式清理方案。
3. B2-8/B2 收口只验证本机 Ollama `qwen2.5:3b` 的固定提示路径；真实云端、真实用户凭据、其他本地模型和安装器/asar/签名产物需在用户明确授权后验证。`/models` 探测和 `/chat/completions` 兼容性仍需针对具体服务复核。
4. 流式输出、工具调用、重试、代理、企业 TLS、IPv6 多地址回退和 DNS 重绑定对抗仍需后续安全审查；B2-8 不实现流式或重试。
5. B2-8 与 B2 收口验证均已人工验收通过；B2 按已定义范围完成，未获明确授权不得进入 B3/B4。
