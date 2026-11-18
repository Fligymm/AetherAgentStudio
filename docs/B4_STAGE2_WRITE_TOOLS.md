# Stage 2 Write Tools (foundation)

**状态：** 工具定义、approval v2、preview、审批消费+journal 单事务、Stage 2 flag（0/1/2）、默认关闭的注册已完成；真实 Stage 2 人工验收未做；B4 仍 CLOSED。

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

当前仅在 `stage >= 2` 启动时注册；Stage 2 启用还需要：

1. approval-binding v2 已接入（迁移 v12 过期旧 v1 审批）；
2. approval 消费与 journal intent 单事务（已实现）；
3. 每调用 requestId（runtime 使用 runId 或独立 requestId）；
4. stage flag 支持 2（已实现）；
5. 审批 preview 已实现；
6. 真实桌面验收（未完成）。

## 测试

`tests/stage2-write-approval.test.ts` 覆盖审批创建、preview、approve 后创建、deny 不创建、跨 run 绑定拒绝、journal committed。

`tests/workspace-write.test.ts` 覆盖：

- create-only；
- dry-run；
- 已存在拒绝；
- traversal/absolute/missing parent；
- symlink；
- 64 KiB；
- recursive mkdir；
- registry 定义（medium、approval、workspace:write）。