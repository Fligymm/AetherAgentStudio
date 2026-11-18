# Stage 2 手工验收清单

**状态：** 用户人工验收通过（attestation，无截图归档）；B4 通用门禁保持 CLOSED。

## 前置

- [ ] 使用普通 Windows 桌面会话，不使用 Codex/DSH 沙箱终端；
- [ ] 使用 `release\Aether Agent Studio Setup 0.1.0.exe` 或同 commit 隔离构建；
- [ ] 备份现有 profile；
- [ ] 不使用真实重要文件。

## 1. 开启 Stage 2

1. [ ] 启动应用；
2. [ ] Security → Tool permissions → Stage 选择：
   ```text
   2 — workspace writes
   ```
3. [ ] 出现 restart-required 提示；
4. [ ] 完全退出并重启；
5. [ ] 确认 Stage=2；
6. [ ] Tools 页面出现：
   ```text
   workspace.write-file
   workspace.mkdir
   ```

## 2. 准备 Agent

- [ ] 创建/编辑 `Stage2 Acceptance`；
- [ ] Tool IDs 勾选：
  ```text
  workspace.write-file
  workspace.mkdir
  ```
- [ ] Security 授予：
  ```text
  Allow workspace:write (create-only, per-call approval)
  ```

## 3. 目录创建审批

Console：

```js
const agents = await window.aether.listAgents({ limit: 20 });
const agent = agents.data.items.find(a => a.name === 'Stage2 Acceptance');
const run = await window.aether.startToolRun({
  agentId: agent.id,
  toolId: 'workspace.mkdir',
  input: { path: 'stage2-accept' }
});
JSON.stringify(run, null, 2)
```

- [ ] Run 状态为 `awaiting_approval`；
- [ ] Security 审批卡片显示：
  - `operation: mkdir`
  - `path: stage2-accept`
  - `createOnly: true`
- [ ] 先点 **Deny**，确认：
  - Run `failed`；
  - 目录不存在。
- [ ] 再发起一次，点 **Approve**：
  - Run `succeeded`；
  - 目录创建且只创建一次。

测试目录：

```text
%APPDATA%\aether-agent-studio\agent-workspace\stage2-accept
```

## 4. 文件创建审批

```js
const write = await window.aether.startToolRun({
  agentId: agent.id,
  toolId: 'workspace.write-file',
  input: { path: 'stage2-accept/note.txt', content: 'STAGE2_OK' }
});
JSON.stringify(write, null, 2)
```

- [ ] 审批卡片显示 `path`、`bytes: 9`、`createOnly: true`；
- [ ] Deny 后文件不存在；
- [ ] Approve 后文件内容为 `STAGE2_OK`。

## 5. 覆盖拒绝

- [ ] 再次写同一路径：
  ```js
  await window.aether.startToolRun({
    agentId: agent.id,
    toolId: 'workspace.write-file',
    input: { path: 'stage2-accept/note.txt', content: 'OVERWRITE' }
  });
  ```
- [ ] 审批通过后 Run 应失败，错误为 `WORKSPACE_ALREADY_EXISTS`；
- [ ] 文件内容仍为 `STAGE2_OK`。

## 6. 路径安全

- [ ] `../escape.txt`、绝对路径、`C:\...`、UNC 拒绝；
- [ ] symlink/junction 组件拒绝；
- [ ] 超过 64 KiB 内容拒绝；
- [ ] 无 `workspace:write` 授权时拒绝。

## 7. 撤销授权

- [ ] Security 取消 `workspace:write`；
- [ ] 再执行写入；
- [ ] 期望 `failed / MISSING_PERMISSION`，无新文件。

## 8. 证据

请保存：

- [ ] `workspace.mkdir` awaiting_approval JSON；
- [ ] 审批卡片 preview 截图；
- [ ] Deny 后目录不存在证据；
- [ ] Approve 后目录/文件证据；
- [ ] 覆盖拒绝 JSON；
- [ ] 撤销后 `MISSING_PERMISSION` JSON。

## 9. 边界

- [ ] B4 通用门禁仍 CLOSED；
- [ ] high/critical 工具仍拒绝；
- [ ] 未开放删除、移动、覆盖、网络、shell；
- [ ] 不把 unsigned 构建声称为签名发布。

## Sign-off

| 项 | 结果 | 备注 |
|---|---|---|
| Stage 2 目录创建 |  |  |
| Stage 2 文件创建 |  |  |
| Deny 无副作用 |  |  |
| 覆盖拒绝 |  |  |
| 路径安全 |  |  |
| 撤销授权 |  |  |
| 验收人 |  |  |
| 日期 |  |  |

## Attestation

- 2026-11-18 用户确认 Stage 2 审批/写入验收全部正常。
- 覆盖：Stage 2 设置、workspace:write 授权、mkdir/write-file 审批、Deny/Approve、覆盖拒绝、撤销授权。
- 证据形式：会话内人工确认；未上传截图/日志。
- B4 仍 CLOSED；high/critical 未开放。
