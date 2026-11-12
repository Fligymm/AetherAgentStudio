# B1-14 模型与设置 UI/IPC

本切片接入模型只读列表和设置持久化的最小桌面闭环：

- Renderer 只能通过 Preload 白名单调用 `model:list`、`settings:init` 和 `settings:update`。
- 设置初始化由 Main 侧配置服务读取；更新必须携带 `expectedVersion`，成功后以服务端返回的版本覆盖本地状态。
- 页面显示加载、桌面不可用、失败和保存中状态，不展示原始异常。
- 模型仍为只读展示；新增模型、凭据、连接测试和真实模型请求不在 B1-14 范围。
- 设置更新逐字段保存，冲突或失败时保留当前已保存值并提示用户。

B2-3 更新：在已验收的 Provider 连接测试服务之上，Models 页面增加逐模型“测试连接/取消”，只通过 Preload 提交 `modelConfigId`，展示加载、成功、固定错误和取消状态；不新增模型写入或凭据输入。新增 28 项测试后，完整单元测试为 32 文件 / 796 项，执行 `npx eslint src tests` 通过；B2-3 已人工验收。

B2-4 更新：Models 页面增加模型配置创建、编辑和删除。请求经 `model:create`/`model:update`/`model:delete` 进入 Main，使用严格 Schema、可信 sender 和 `expectedVersion`；删除要求确认，受凭据绑定和 Agent 引用保护。表单只编辑名称、Provider、端点、模型名和能力声明，不提供凭据输入；Provider/端点/模型名变化会清除既有凭据引用。新增 9 项测试，完整 32 文件 / 805 项；B2-4 已人工验收。

B2-5a 更新：每个模型增加独立的 “Credential” 操作，打开密码输入表单，经 `credential:save` 绑定或替换，经 `credential:delete` 解绑；移除前要求确认。请求携带 `expectedVersion`，结果只更新公开模型和绑定提示。密钥不进入模型草稿，输入框使用 `type="password"`，成功或取消后关闭并清除；错误只显示固定公开文案。新增 3 项 Renderer 测试，完整 33 文件 / 822 项；B2-5a 已人工验收。

B2-5b 更新：模型编辑未新增可见字段；Provider、端点或模型名变化仍只清除绑定，不自动删除旧密文（按用户确认保留可恢复性）。本轮验证 `FileCredentialStore` 保存、重启、替换和解绑，不改变 Renderer 权限或密钥返回。新增 3 项测试，完整 34 文件 / 825 项；B2-5b 已人工验收。

B2-6 更新：模型列表在端点下方显示 “Credential saved” 或 “No credential saved”，来源是公开模型布尔 `credentialBound`，不显示引用、密钥或存储路径。绑定/替换、解绑和目标变化后由刷新后的列表更新状态；新增 1 项 Renderer 测试，完整 34 文件 / 826 项；B2-6 待人工验收。

验证（B1-14 历史）：`npm run test:unit`（25 文件、620 项）；`npm run typecheck`；`npx tsc -p tsconfig.electron.json --noEmit`；`npm run lint`。
