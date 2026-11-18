# Stage 2 Write Tools (foundation)

**状态：** 工具定义、安全 helper、approval-binding v2（v12）、审批 preview（v13）已实现；**未注册**、未接 Stage 2 flag、审批消费/journal 尚未单事务；B4 仍 CLOSED。

## 工具 ID

实际工具 ID 必须符合小写工具名语法，因此采用：

```text
workspace.write-file
workspace.mkdir
```

不是 `workspace.writeFile`。UI/文档中的 Stage 2 验收应使用上述 ID。

## 范围

| 工具 | 行为 | 权限 | 风险 | 审批 |
|---|---|---|---|---|
| `workspace.write-file` | 在固定根内新建 UTF-8 文件；`wx`，不覆盖 | `workspace:write` | medium | 逐调用 |
| `workspace.mkdir` | 在固定根内新建目录；不删除 | `workspace:write` | medium | 逐调用 |

限制：

- 固定 `WorkspaceRoot` token；
- 拒绝 absolute/traversal/UNC/控制字符；
- 拒绝 symlink/junction 组件；
- 文件内容 ≤ 64 KiB；
- 父目录必须存在（除非 `recursive` mkdir）；
- 已存在目标一律拒绝；
- `dryRun` 不触碰文件系统；
- 不读取、不删除、不移动、不覆盖。

## 注册

```ts
registerWorkspaceWriteTools(registry, { root })
```

当前**未在** `runtime.ts` / `main.ts` / startup 调用。Stage 2 启用前还需要：

1. approval-binding v2 已接入 Agent 审批路径（迁移 v12 会过期旧 v1 审批）；
2. approval 消费与 journal intent 单事务（未完成）；
3. 每调用唯一 requestId；
4. stage flag 支持 2；
5. 审批 preview（路径/字节数/操作）已实现；
6. 真实桌面验收。

## 测试

`tests/workspace-write.test.ts` 覆盖：

- create-only；
- dry-run；
- 已存在拒绝；
- traversal/absolute/missing parent；
- symlink；
- 64 KiB；
- recursive mkdir；
- registry 定义（medium、approval、workspace:write）。