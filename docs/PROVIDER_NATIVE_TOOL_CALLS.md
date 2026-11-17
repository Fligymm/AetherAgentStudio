# Provider 原生工具调用（契约 / 适配器 / 服务）

状态（2026-11-17）：**契约、Provider 适配器与 `ModelInvocationService` 投影已实现并有单元测试；有界 `toolChoice` 已支持（OpenAI-compatible 透传，Ollama 明确拒绝）；尚未接入 `AgentRuntimeService` 或 Runtime IPC，未新增生产工具，不代表 B4 通用门禁完成。** 本文只描述本切片。

## 1. 范围与边界

本切片只回答“如何把有界工具声明交给 Provider，并把 Provider 返回的 tool calls 以有界、不可信数据的形式取回”：

- 扩展 Main 内部 Provider 契约与共享模型调用契约。
- OpenAI-compatible 与 Ollama 适配器发送 `tools`、解析 `tool_calls`。
- `ModelInvocationService` 透传 `tools` 与有界 `toolChoice` 并投影 `toolCalls`。
- `toolChoice` 仅支持枚举 `auto | none | required`，且只在具备原生支持的 Provider 上生效；不支持的 Provider 失败关闭。
- **不**执行工具、**不**校验工具参数到具体工具输入 Schema、**不**修改 Agent Runtime、Run/Runtime IPC、Policy Engine、审批或 Tool Registry。
- **不**新增生产工具定义；工具声明由后续 Main 集成方从受信任的 Registry/Policy 侧构造。
- **不**持久化 prompt、响应文本或工具参数；全部仅存在于主进程内存。
- **不**支持流式、自动重试、并行工具调度或 Provider 间切换。

## 2. 共享契约

实现：[src/shared/model-invocation.ts](../src/shared/model-invocation.ts)。

### 2.1 上限

| 字段 | 上限 |
| --- | --- |
| `tools` 数组 | 32 项 |
| `toolChoice` | 枚举 `auto`、`none`、`required`；缺省时保持既有行为 |
| 工具 `name` | 100 字符，匹配 `^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$` |
| 工具 `description` | 1024 字符，非空白，禁止除换行/制表符外的控制字符 |
| 工具 `inputSchema` | JSON 对象，序列化后不超过 8192 字符，嵌套深度不超过 32 |
| `toolCalls` 数组 | 8 项 |
| `toolCalls[].id` | 100 字符，`^[A-Za-z0-9][A-Za-z0-9._:-]*$` |
| `toolCalls[].name` | 与工具 `name` 相同的工具 id 语法 |
| `toolCalls[].arguments` | 原始 JSON 字符串，最长 16384 字符，必须解析为 JSON **对象** |

`tools` 是可选的；省略或为空数组时保持既有纯文本行为。

### 2.2 请求

`modelInvocationRequestSchema` 新增可选 `tools` 与可选 `toolChoice`，仍为 `strictObject`；`modelConfigId` 和 `prompt` 的既有校验不变。

`toolChoice` 校验规则：

- 仅接受 `auto`、`none`、`required`；不支持 OpenAI 的 `function` 命名函数形式，也不支持任意对象值。
- `required` 必须同时提供至少一个 `tools` 项；缺失或空数组时整个请求以 `VALIDATION_ERROR` 拒绝。
- `none` 不需要 `tools`；`auto` 也不需要 `tools`（由 Provider 决定如何处理）。
- 省略 `toolChoice` 时请求与既有版本完全一致，用于向后兼容。

公共 `model:invoke` IPC 使用独立的 `modelInvocationIpcRequestSchema`，**不接受 `tools`，也不接受 `toolChoice`**。因此 Renderer 仍不能提交工具声明或工具选择策略；只有受信任的 Main 调用方（后续 Runtime 集成）可通过 `ModelInvocationService.invoke` 传入 `tools` / `toolChoice`。

### 2.3 结果

`modelInvocationResultSchema` 新增可选 `toolCalls`：

- 无 `toolCalls` 时，`text` 仍必须非空白；既有调用方与 UI 行为不变。
- 有 `toolCalls` 时，`text` 可以为空字符串（部分 Provider 在工具调用时不返回文本）。
- `text` 过长时仍由适配器截断并置 `truncated=true`；`toolCalls` 超限、参数非法或不符合结构时整次响应失败关闭，不做截断修复。
- 结果中只包含字段投影，不含原始 Provider JSON、URL、请求头、凭据、prompt 或错误详情。

## 3. Provider 契约与适配器

实现：[src/electron/main/providers/provider.ts](../src/electron/main/providers/provider.ts)、[provider-adapters.ts](../src/electron/main/providers/provider-adapters.ts)。

- `ProviderInvocationRequest.tools?: readonly ModelToolDefinition[]`
- `ProviderInvocationRequest.toolChoice?: 'auto' | 'none' | 'required'`
- `ProviderInvocationResult.toolCalls?: readonly ModelToolCall[]`
- `ProviderInvocationResult.text` 在存在 `toolCalls` 时可以为空。

### 3.1 OpenAI-compatible

请求体在提供 `tools` 时增加：

```json
{
  "tools": [{
    "type": "function",
    "function": {
      "name": "<tool id>",
      "description": "<bounded text>",
      "parameters": { "type": "object", "...": "..." }
    }
  }]
}
```

`toolChoice` 提供时增加 `"tool_choice": "auto" | "none" | "required"`，字段值原样发送，不做 Provider 侧映射。`toolChoice` 省略时请求体不包含该字段。`required` 而没有 `tools` 时适配器在发送前以 `TOOL_CHOICE_UNSUPPORTED` 失败关闭（共享 Schema 已在服务层拒绝同一组合，这里是纵深防御）。

解析 `choices[0].message`：

- `content` 接受字符串或 `null`；缺失/空白且没有工具调用时按 `RESPONSE_INVALID` 失败。
- `tool_calls` 必须是数组且不超过 8 项；每项只接受 `id?` 与 `function.name` / `function.arguments`。
- `function.arguments` 必须是满足共享 Schema 的 JSON 字符串。
- 无 `id` 时生成主进程本地 `call-<n>` 标识；Provider 的 id 不构成权限或身份依据。
- 额外 Provider 字段被 Zod 剥离，不会进入结果。

### 3.2 Ollama

请求体在提供 `tools` 时使用 Ollama 的 `tools: [{ type, function: { name, description, parameters } }]` 形式。

**不支持 `toolChoice`**：Ollama 原生 `/api/chat` 请求 Schema 没有 `tool_choice` 字段（2026-11-17 核对 `docs.ollama.com/api/chat`：仅记录 `model`、`messages`、`tools`、`format`、`options`、`think`、`stream`、`keep_alive` 等；OpenAI 兼容页也未声明 `tool_choice`）。因此只要调用方提供任意 `toolChoice`（包括 `auto`、`none`），适配器都会在发送请求前以固定 `ProviderFailure('TOOL_CHOICE_UNSUPPORTED')` 失败关闭，不会静默忽略该字段，也不会编造 Provider 行为。`ModelInvocationService` 将该失败映射为公共 `VALIDATION_ERROR`；`toolChoice` 省略时 Ollama 行为完全不变。

解析 `message`：

- `content` 可为字符串或 `null`；空文本仅在有工具调用时合法。
- `message.tool_calls` 最多 8 项；`function.name` 使用同一工具 id 语法。
- `function.arguments` 同时接受 JSON 字符串与 JSON 对象；对象会被序列化为有界字符串，最终仍须通过共享参数 Schema。
- 无 `id` 时生成 `ollama-call-<n>` 本地标识。

## 4. ModelInvocationService

实现：[src/electron/main/services/model-invocation-service.ts](../src/electron/main/services/model-invocation-service.ts)。

- 从已校验的请求中读取可选 `tools` 与可选 `toolChoice`；`tools` 仅在非空时传给 Provider，`toolChoice` 仅在提供时传给 Provider。
- `required` 但无 `tools` 的请求在调用 Provider 前即被共享 Schema 拒绝为 `VALIDATION_ERROR`；`none` 可以在没有 `tools` 时透传。
- 校验 Provider 输出：`text` 长度、`toolCalls` 数量/结构/参数、固定元数据。
- 只投影 `id`、`name`、`arguments` 三个字段；原始 Provider 数据不会被返回；不新增任何 Provider 侧字段到结果。
- 非法 Provider 输出统一映射为 `PROVIDER_RESPONSE_INVALID`，不记录 prompt、参数或原始响应。
- 无工具的调用路径、超时、取消、凭据读取、端点策略与错误映射保持不变。

## 5. 安全边界

- 所有 Provider 返回的字段均视为不可信输入，使用 Zod strict schema、长度上限与固定错误码校验；解析失败即拒绝整次响应。
- `toolCalls[].arguments` 只保证是“有界 JSON 对象文本”，**不保证**符合任何真实工具的 `inputSchema`；执行前必须由 Tool Registry / Policy Engine / 审批流程重新校验。
- Provider 提供的工具调用 `id` 只是本地关联标签，不用于授权、身份、幂等或审批判断。
- `tools` 声明与 `toolChoice` 均来自受信任 Main 调用方；Renderer 的 `model:invoke` IPC 继续拒绝 `tools` 和 `toolChoice`。
- `toolChoice` 不能强制声明之外的工具、不能扩大权限，也不参与 Policy Engine 或审批判断；它只影响 Provider 的生成偏好，且不支持的 Provider 失败关闭。
- 不执行工具、不访问文件系统、不启动 Runtime；本切片不扩大任何工具权限。
- 不持久化 prompt、响应、工具参数或 tool call 标识；无数据库迁移。
- 不记录 prompt、原始 Provider 响应、认证头、凭据或工具参数到日志。
- 请求体仍受 `MAX_HTTP_REQUEST_BYTES`（64 KiB）限制，响应受 256 KiB 限制；过大的工具集合会在传输层失败关闭。

## 6. 已知限制

- 未接入 `AgentRuntimeService`；Runtime 仍使用结构化 JSON 文本工具循环，尚未消费 Provider 原生 `toolCalls`。
- 未新增生产工具，也未验证任何真实 Provider 的原生工具调用或 `tool_choice` 行为；只有 mocked transport 单元测试。
- 不支持流式 tool calls、增量参数拼接、并行工具执行、重试或 Provider fallback。
- `toolChoice` 仅覆盖 `auto | none | required`；不支持 OpenAI 的命名函数选择（`{"type":"function","function":{"name":...}}`），也不做 Provider 能力探测或自动降级。
- Ollama 不支持 `toolChoice`；如需该能力必须显式失败关闭或改用支持的 Provider，不能假定其被接受。
- 不校验工具参数与真实工具 `inputSchema` 的一致性；参数必须在执行边界重新校验。
- 不信任 Provider 的调用 id，也不保证其跨请求稳定；Ollama 缺失 id 时为本地合成。
- 工具集合较大时，即使单项有界，序列化后的请求体也可能超过 64 KiB 传输上限，此时按 Provider 不可用失败关闭。
- 结果只保留最多 8 个工具调用；超限不截断，整次响应失败关闭。
- 仅内存处理，无历史、审计内容或重放能力；若后续持久化需单独做数据范围、脱敏与审计设计。

## 7. 测试覆盖

- `tests/provider-adapters.test.ts`：OpenAI/Ollama `tools` 请求体、文本+工具调用、空文本+工具调用、缺失 id、畸形/超长/超量工具调用、原始字段剥离、无工具请求体兼容；OpenAI `tool_choice` 提供时发送/省略时不变/`required` 无工具失败关闭；Ollama 任意 `toolChoice` 失败关闭且不发送请求。
- `tests/model-invocation.test.ts`：`tools`/`toolCalls` 上限、工具名与描述校验、JSON Schema 边界、空文本规则、`toolChoice` 枚举与 `required` 无工具拒绝、IPC 仍拒绝 `tools` 与 `toolChoice`。
- `tests/model-invocation-service.test.ts`：工具与 `toolChoice` 透传、缺省时不新增字段、`required` 无工具在调用 Provider 前拒绝、Ollama 不支持时映射固定失败、OpenAI mocked transport 端到端投影、非法工具调用映射、凭据/原始数据不外泄。
