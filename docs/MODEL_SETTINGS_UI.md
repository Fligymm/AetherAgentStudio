# B1-14 模型与设置 UI/IPC

本切片接入模型只读列表和设置持久化的最小桌面闭环：

- Renderer 只能通过 Preload 白名单调用 `model:list`、`settings:init` 和 `settings:update`。
- 设置初始化由 Main 侧配置服务读取；更新必须携带 `expectedVersion`，成功后以服务端返回的版本覆盖本地状态。
- 页面显示加载、桌面不可用、失败和保存中状态，不展示原始异常。
- 模型仍为只读展示；新增模型、凭据、连接测试和真实模型请求不在 B1-14 范围。
- 设置更新逐字段保存，冲突或失败时保留当前已保存值并提示用户。

验证：`npm run test:unit`（25 文件、620 项）；`npm run typecheck`；`npx tsc -p tsconfig.electron.json --noEmit`；`npm run lint`。
