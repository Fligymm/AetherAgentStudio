# 中文显示语言（zh-CN）说明

**状态：** 生产默认中文；测试环境保持英文。

## 实现

- `src/renderer/i18n-zh.ts` 是**显示层适配器**：在 React 渲染后翻译文本节点、`aria-label`、`placeholder`、`title`、`alt` 及原生 `confirm` 消息。
- `index.html` 使用 `lang="zh-CN"`；生产 `main.tsx` 安装适配器。
- 测试环境（`import.meta.env.MODE === 'test'`）默认不安装，既有的英文断言保持不变；`tests/i18n-zh.test.ts` 与 `tests/renderer.zh.test.tsx` 直接验证中文适配。
- 动态值保留：`Version 3 · Model ...` → `版本 3 · 模型 ...`，`1 loaded` → `1 个已加载`，`Connected in 12 ms.` → `已连接 · 12 毫秒。`
- 用户内容（Agent 名称/描述、模型名称/端点、响应 `<pre>`、表单输入值）不翻译；相关节点显式标记 `data-no-translate` 或跳过。
- 原生删除/移除凭据确认框通过包装 `window.confirm` 翻译。

## 覆盖

导航、页面标题、空状态、按钮、表单标签/占位符、错误消息、状态徽章、工具目录、模型/凭据/提示词面板、设置页、安全页、确认框。

## 限制

- 这是**显示层适配器**，不是完整的 key-based i18n；新增文案需要同时更新 `i18n-zh.ts` 字典。
- Agent 模板的输入内容（名称、描述、系统提示词）是模板数据，填入表单的值仍为英文；模板下拉标签/描述已翻译。若要求模板内容也中文，应单独迁移模板数据并处理持久化兼容。
- 不翻译用户数据、模型响应或技术标识。
- 不改变业务逻辑、IPC、权限、审计或存储；不构成阶段验收。

## 验证

- `tests/i18n-zh.test.ts`：5 项（静态/动态/用户内容/DOM/observer）。
- `tests/renderer.zh.test.tsx`：1 项（中文 shell、导航、概览、工具目录）。
- 全量单元 51 文件/970 项；build、typecheck、lint 通过。