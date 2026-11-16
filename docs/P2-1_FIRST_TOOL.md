# P2-1 首个零副作用工具报告

**状态：** 代码/测试/证据完成；**阶段未验收、未提交**。  
**授权：** 用户“推进P2-1”并选择 A（`text.normalize`）；仅作为 **B3 Runtime Gate 的单工具例外**，不解除门禁。  
**门禁：** `C1 = FAIL`、`A3 = NOT PASSED`、B3 Runtime Gate 仍 CLOSED（单工具例外）、B4 未开放。

## 1. 工具契约

| 项 | 内容 |
|---|---|
| id / name | `text.normalize` / `Normalize text` |
| 类型 | `kind: 'sync'`，确定性纯函数 |
| 输入 | `{ text: string, lowercase?: boolean }`；`text` 1..4096；拒绝 C0 控制字符、纯空白 |
| 输出 | `{ text: string }`；1..8192 |
| 行为 | 去首尾空白；连续空白折叠为单空格；可选 ASCII/Unicode `toLowerCase()` |
| 权限 | `requiredPermissions: []` |
| 风险/审批 | `riskLevel: 'low'`；`requiresApproval: false` |
| 副作用 | 无文件、网络、模型、Shell、凭据、直接数据库写入、剪贴板、子进程；运行时仍写 Audit/Journal |
| `projectOutput` | 重新解析输出 Schema，只返回 `{ text }` |

同步工具**不可抢占**；`timeoutMs` 可传入但不会中断已开始的 sync run。异步取消/超时合同由 P0-2 的 `tool-cancellation.test.ts` 覆盖。

## 2. 注册与入口

- `src/electron/main/tools/builtin/text-normalize.ts`：定义与 `registerBuiltinTools`。
- `src/electron/main/startup.ts`：生产启动使用 `createToolRuntime(manager, { builtins: true })`，因此 Main/IPC 的 `tool:list`/`tool:execute` 可见此工具。
- `createToolRuntime(manager)` 默认仍为空，避免测试或非生产装配意外获得工具。
- **只注册这一个工具**；无第二个工具、无执行 UI。
- Tools 页通过已有 `listTools` 只读展示 catalog，不提供执行按钮；执行路径仍是 Main 的 `tool:execute` handler。

## 3. 安全与审计

- Renderer 仍为**零权限、零审批**身份；工具不需要权限，因此可调用，但**没有扩大任何权限**。
- 真实 `createToolExecuteHandler` 测试确认：renderer 无法提交 context，handler 使用 `event.sender` 作为 owner，Main 签发零权限 context。
- 成功路径审计：`ALLOWED` → `EXECUTED`；Journal：`committed`，结果为 `{ text }`。
- 未知工具：`POLICY_ERROR` / `invalid`，不创建 journal。
- 需要权限的测试工具：`MISSING_PERMISSION` / `denied`，不创建 journal。
- 非法输入（纯空白、C0 控制字符）：`INVALID_PARAMETERS` / `invalid`。
- 重复 requestId：不同输入返回 `REQUEST_CONFLICT`；相同输入返回 `replayed: true`，不重复执行。
- 审计/Journal 失败仍按既有 fail-closed 路径处理；本工具没有额外旁路。

## 4. 测试与验证

- 新增 `tests/tool-text-normalize.test.ts` **6 项**：
  - 唯一 catalog、零权限/零审批/low；
  - 真实 IPC handler 成功 + Audit + Journal；
  - 重复 requestId 冲突/重放；
  - 未知工具/非法输入 fail-closed；
  - 缺权限工具 denied；
  - `timeoutMs` 接受、sync 完成后 cancel 为 `not_found`。
- 更新 `tests/main-startup.test.ts`：生产启动 catalog 为 `text.normalize`。
- 更新 `tests/renderer.test.tsx`：Tools 页只读展示/无执行按钮。
- 全量单元：**49 文件 / 964 项** 通过。
- 两套 typecheck、lint：退出 0。
- P0-2 异步取消/超时合同仍由既有测试覆盖，P2-1 不声称同步工具可抢占。

## 5. 限制

- 本工具是同步纯函数；不能验证“执行中取消/超时”；该限制已在生命周期 review 与文档中声明。
- “真实 IPC”指**真实 handler + 真实 runtime + 真实 SQLite journal/audit**，不是 Electron renderer→preload 的实际传输；未启动完整 UI 调用。
- 工具输出是可包含用户输入文本的规范化结果，Journal 会保存该结果（≤8 KiB）；不得把秘密作为工具输入。Audit 不保存原文。
- 未做人工验收；未注册第二个工具；未开放 B4/Runtime/工具编排。
- `A3` 仍 NOT PASSED、`C1` 仍 FAIL；P2-1 不改变这些结论。

## 6. 复现

```powershell
npx vitest run tests/tool-text-normalize.test.ts tests/main-startup.test.ts tests/renderer.test.tsx
npm run typecheck
npx tsc -p tsconfig.electron.json --noEmit
npm run lint
```

**人工验收：未进行。** 本报告不构成阶段完成。