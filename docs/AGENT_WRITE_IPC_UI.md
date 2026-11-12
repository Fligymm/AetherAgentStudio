# B1-15 Agent 写入 IPC/UI

本切片开放受控的 Agent 创建/更新 IPC 契约，其中 UI 仅提供已加载 Agent 的名称和描述编辑：

- `agent:create` 与 `agent:update` 使用共享严格 Schema、可信窗口校验和固定错误映射。
- 更新必须携带 `expectedVersion`；版本冲突或引用校验失败时拒绝，不绕过 Service/Repository。
- UI 不允许修改模型、策略、工具或执行边界，避免借编辑入口扩大权限。
- 当前创建按钮仍禁用，直到模型/策略选择器具备明确的引用来源和确认流程。
- 删除、运行、工具调用、凭据和真实模型请求不在本切片范围。
