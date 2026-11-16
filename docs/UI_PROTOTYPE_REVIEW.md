# Phase 2A UI 原型开发记录

日期：2026-10-21。状态：代码与自动化检查已交付，待人工验收。

后续专项说明：下文记录的 Preload 版本桥接问题已在同日专项任务中修复，
具体根因、变更和真实 Electron 回归结果见 `PRELOAD_DIAGNOSTIC.md`。
保留下文作为 UI 原型任务当时的实际检查记录。

“Phase 2A”仅为本次工作标识；实际属于正式《开发任务书.md》的
Phase 1 UI 原型子任务，不改变正式阶段规划。

## 范围和视觉

- 石墨色工作台、薄荷绿品牌色、浅蓝焦点色、琥珀警告色、粉红危险色。
- 固定侧栏、紧凑信息层级、页面分隔带、最大 8px 卡片圆角。
- 颜色、字体、字号、行高、间距、边框、圆角、阴影、动效集中在 Tokens。
- CSS 媒体查询与会话开关均支持减弱动效。
- 图标采用 Lucide；品牌 SVG 随应用打包，不依赖远程媒体。
- 使用 React 本地状态导航，不额外引入路由库；重载回到 Overview。

## 文件与职责

- `src/renderer/App.tsx`：页面组合、当前页面与会话设置状态。
- `src/renderer/app/AppShell.tsx`：应用布局、页脚、跳转链接、页面切换焦点。
- `src/renderer/app/routes.ts`：七页导航标识、名称、图标和类型。
- `src/renderer/app/useAppInfo.ts`：现有版本 IPC 的加载、Schema 验证、错误脱敏、重试和无桥接状态。
- `src/renderer/components/SidebarNav.tsx`：语义导航、选中态。
- `src/renderer/components/ui.tsx`：Button、PageHeader、Card、EmptyState、StatusBadge、
  FormField、LoadingState、ErrorState。
- `src/renderer/features/dashboard/OverviewPage.tsx`：品牌、原型状态、功能入口、活动空状态。
- `src/renderer/features/agents/AgentsPage.tsx`：Agent 空状态、禁用创建、Models 导航。
- `src/renderer/features/runs/RunsPage.tsx`：历史空状态、Agents 导航。
- `src/renderer/features/models/ModelsPage.tsx`：配置空状态、计划供应商、禁用添加。
- `src/renderer/features/tools/ToolsPage.tsx`：注册空状态、禁用注册、Security 导航。
- `src/renderer/features/security/SecurityPage.tsx`：计划安全边界、审批空状态、禁用审批。
- `src/renderer/features/settings/SettingsPage.tsx`：会话密度、减弱动效、存储占位和版本状态。
- `src/renderer/assets/aether-mark.svg`：原创本地品牌标识。
- `src/renderer/styles.css`：样式导入入口。
- `src/renderer/styles/tokens.css`：集中式 Design Tokens。
- `src/renderer/styles/globals.css`：全局布局、组件状态、响应式与可访问焦点样式。
- `tests/renderer.test.tsx`：8 项 UI 测试，保留原有 2 项 IPC 测试。
- `package.json` / `package-lock.json`：图标及测试依赖和锁定版本。
- `docs/UI_PROTOTYPE_REVIEW.md`：本次实际开发、检查及待验收记录。

## 实际命令结果

改动前基线：

- `npm run typecheck`：退出码 0。
- `npm run lint`：退出码 0。
- `npm test`：退出码 0，1 个文件、2 项测试通过。
- `npm run build`：退出码 0，renderer 与 Electron TypeScript 产物生成。

改动后首轮：

- 类型检查发现测试查询使用了不支持的 `exact` 参数，已修正。
- 1 项键盘测试发现页内按钮导航后焦点落到 body，已统一按页面变化转移焦点。
- 首轮 Lint、构建通过。未删除用例或降低检查标准。

修正后完整重跑：

- `npm run typecheck`：退出码 0。
- `npm run lint`：退出码 0。
- `npm test`：退出码 0，2 个文件、10 项测试通过。
- `npm run build`：退出码 0；renderer 主 JS 约 321.08 kB，gzip 98.27 kB。

新增 UI 测试覆盖七页渲染、导航选中态、空状态、禁用业务入口、
键盘 Tab/Enter/Space 与标题焦点、会话设置不持久化、IPC 错误与重试、
加载状态、无效 IPC 数据和无桌面桥接状态。

## 图形验证与限制

- 浏览器自动化实际逐页检查 390×844、960×640、1280×820；21 次页面检查无横向溢出。
- 浏览器截图检查桌面 Overview、窄屏 Overview、Settings；本地品牌资源加载正常。
- Windows 图形工具实际观察到 Electron 的 Aether Agent Studio 窗口及 Overview。
- 受限环境的 `npm run dev` 因 Electron 二进制目录 ACL 被沙箱拒绝而失败；
  获准在非受限环境重跑同一命令后窗口显示。未执行 ACL 修改，未关闭 Electron 沙箱。
- Electron 中显示 Version unavailable；现有 preload 桥接没有提供应用信息。
  原有 preload 为依赖 ESM import 的输出且启用了 sandbox，可能涉及现有 preload
  构建方式，但未读取 DevTools 诊断证实具体根因，不将推测当作确定结论。
- 本轮不修改主进程、preload、共享 IPC 或相关构建方式；桥接修复需独立授权。
- 图形观察由代理执行，不等同用户人工验收；完整 Electron 七页交互及生产打包未验收。

## 新依赖

- 运行时：`lucide-react`，统一可复用图标。
- 开发：`@testing-library/react`、`@testing-library/user-event`、
  `@testing-library/jest-dom`、`jsdom`，用于真实 DOM 组件、交互和可访问性断言。
- 未新增路由、状态管理、模型、数据库或 Runtime 依赖。

## 未实现与下一步

没有实现 SQLite、持久化、模型接入、密钥管理、Agent 创建编辑、Runtime、
工具执行、真实审批、审计。没有静态运行指标或虚构成功操作。
Settings 仅在当前 React 会话生效，重载复位。
界面文案原为英文；2026-11-15 已新增 zh-CN 显示适配层，生产构建默认中文，测试环境保持英文以复用既有断言。

建议人工核验七页、最小窗口、键盘操作及视觉风格；独立排查既有
preload/版本桥接链路后，再安排后续已授权的业务阶段。
正式任务书未修改，未提交、推送、重置或清理 Git。
