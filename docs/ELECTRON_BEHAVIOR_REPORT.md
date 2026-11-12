# 页面安全：真实 Electron 行为验证

日期：2026-10-27。状态：新增测试通过，建议进入人工最终验收；不代表已验收完成。

## 范围

- 开始时 main，HEAD 为 5d271f5；保留所有既有修改及 PAGE_SECURITY.diff。
- 本轮仅新增测试代码、fixture 和报告，不修改页面策略、CSP、Main、Preload 或业务实现。
- A 项沿用此前 electron-smoke.mjs 的开发/file 外部导航通过记录，本轮不重复执行该任务。
- 实际执行环境为已安装 Electron 44.9.0，开发服务位于 127.0.0.1:5173。

## 执行方式

先确保已有构建产物与源码一致。开发测试要求现有 Vite 监听 127.0.0.1:5173。

```powershell
node scripts/run-page-security.mjs
node scripts/run-page-security.mjs --file
```

Node runner 启动真实 Electron，并在 Electron 退出后删除本轮 profile。请使用 runner，不直接启动内部 electron-page-security.mjs。

开发模式使用现有 Vite；不会启动、停止或更改预览服务。独立 HTTP fixture 仅监听 127.0.0.1 的操作系统分配端口；不访问外部网站。

## 真实 Electron 结果

### A：外部主框架导航

引用 PAGE_SECURITY_REPORT.md 中上一轮真实 Renderer location.assign 验证：尝试已观察到，无外部文档提交，URL 保持可信，渲染、交互及 IPC 正常。本轮未重新运行，不将历史结果冒充本轮结果。

### B：HTTP 302

- 使用独立、无 Preload 的 BrowserWindow，安装原有 installPagePolicy，可信目标为测试服务 /entry。
- /entry 首先返回正常页面；测试切换为 302 并由 Renderer reload 可信地址，避免在重定向前被非可信入口检查直接拒绝。
- 真实 will-redirect 指向 /redirect-destination，defaultPrevented 为 true。
- 拒绝后最终 URL 保持 /entry；目标无文档提交，服务未收到 /redirect-destination 请求。
- 恢复正常入口响应后重新加载，标题为 Local security fixture。
- 首次修正后开发运行端口为 53926，file 运行端口为 59639；两个运行均通过。补充 iframe 非预期错误断言后再次执行，开发端口为 50577，file 端口为 59061，两轮仍退出 0。
- 提交记录中的 /entry 是恢复加载产生，不是被拒绝目标的提交。恢复使用测试 harness 主动加载，仅作为健康检查，不声称覆盖 Renderer 导航授权。

### C：iframe 分层

- CSP 窗口：HTTP 响应使用原有 pageCsp() 的生产策略。观测到 frame-src securitypolicyviolation 及 ERR_BLOCKED_BY_CSP（-30），目标无请求/提交，主框架不变。
- 此窗口未观察到对应 will-frame-navigate，因此不将 CSP 拒绝当作导航处理器通过。
- 导航窗口：隔离测试页不设置 CSP，保持 sandbox/contextIsolation 和禁用 Node；安装原有 installPagePolicy。
- 实际子框架 will-frame-navigate 的 isMainFrame 为 false、defaultPrevented 为 true；目标无请求/提交，主框架与标题不变。
- 两种应用运行模式均通过。无 CSP 仅存在于独立测试窗口，未修改应用策略。
- 当前覆盖 iframe 首次导航，不覆盖所有已有子框架重导航、销毁及竞态生命周期。

### D：新窗口

- 实际应用 Renderer 带用户手势语义调用 window.open，返回 null。
- 同步观察 browser-window-created、web-contents-created、did-create-window，三项创建记录均为空。
- 窗口集合未新增，WebContents 无新增 ID，主窗口 URL 不变。
- 后续应用标题可见，图片/样式加载成功，原有 getAppInfo IPC 返回成功。
- 开发及 file 两种运行均通过。并非以监听器存在或返回 null 单独判定。

### E：CSP 与 HMR

- 将 scripts/fixtures/page-security 的测试源码复制到工作区下随机临时目录。
- 在真实应用的可信开发页面中动态加载该副本，不改生产组件或原有可信目标；测试组件单独挂载并在结束时卸载。
- 通过浏览器实际 CSP 执行检查，未带 nonce 的内联测试标记脚本被阻止，出现 script-src-elem/inline 违规，标记未执行。
- 原应用图片与样式正常；临时组件动态 CSS 的计算颜色为 rgb(20, 120, 60)。
- Chromium DevTools 网络观察记录 HMR WebSocket 地址 ws://127.0.0.1:5173/、101 握手以及 connected/update 消息。
- 修改临时 React 组件和 CSS 后，可见标记从 before-update 变为 after-update，颜色变为 rgb(160, 30, 70)。
- 点击计数 Count 1 在热更新后保留，did-navigate 提交记录为空，更新后原应用 IPC 成功。
- 只有主动内联标记检查产生预期 CSP 违规，未记录正常加载/HMR 的其他 CSP 违规。
- 不记录 WebSocket URL 的认证 query 或原始帧内容。
- 开发运行通过；file 运行明确记录 HMR 不适用，不将其记为通过。
- 这是测试组件副本的 React Refresh/CSS 热更新验证，不宣称遍历全部业务组件。

## 本轮执行结果

- node scripts/run-page-security.mjs：退出 0；redirect、iframeCsp、iframeNavigation、popup、hmr 通过，failures 为空。
- node scripts/run-page-security.mjs --file：退出 0；前四项通过，hmr 为不适用，failures 为空。
- npm run lint：通过。
- npm run typecheck：通过。
- npm test：5 个测试文件、128 项通过。既有 EventEmitter 用例仍明确标记为结构 mock，未作为真实生命周期证据。
- node --check 两个新增脚本：通过。git diff --check：通过，仅有既有 LF/CRLF 提示。
- 本轮未重建：只修改测试及报告，复用上一轮构建产物；本轮不宣称重新验证生产构建。
- Vite 既有配置导入扩展名警告仍存在，没有隐藏或修改。

## 失败记录与 harness 修正

1. 最初内部脚本使用顶层异步初始化，未正常进入 Electron ready 流程，60 秒 watchdog 失败。改为同步设置 profile、异步 run 函数入口；未改应用实现。
2. 首次 Lint 因 URL 未显式导入失败；已补导入，随后 Lint 通过。
3. 首次完整行为运行中，新窗口集合检查失败：之前销毁的 fixture WebContents ID 在观察期内消失，但创建事件均为空、window.open 返回 null。修正为严格断言没有新增 ID，并保留创建事件断言，不再要求已销毁对象必须保留。
4. 同次运行清理失败：Electron 尚未退出时删除 profile 的 DIPS 文件，Windows 返回 EBUSY。新增 Node runner，在 Electron 退出后清理；两次最终运行均打印 profile 已删除。

以上为测试 harness 问题，现有证据未表明应用安全策略缺陷；未自行修改安全策略。

## 清理状态与剩余风险

- 两次最终运行均确认测试窗口关闭、HTTP 服务关闭、临时组件副本删除，父 runner 确认各自 profile 删除。
- 保留用户已有的 Vite 预览服务，未将其视为本轮临时资源停止。
- 首次失败运行留下 C:\Users\Administrator\AppData\Local\Temp\aether-page-security-HbyVPs。已确认其为目录；后续针对该确切目录的清理命令被执行环境策略拒绝，未绕过限制或改用其他工具删除。因此该历史残留尚未清理，不能声称所有历史临时文件均已删除。
- 实际证据覆盖本次固定输入、有限超时和观察期，不证明任意输入、任意时间或所有生命周期行为。
- 未验证：正式打包/安装、frame 销毁竞态、既有 frame 重导航、重定向多跳及完整业务页面 HMR。
- file 模式通过测试桩选择生产加载分支，不等同正式 app.isPackaged 环境；IPC 版本为 Electron harness 版本。
- 建议进入页面安全专项人工最终验收；验收时记录该历史临时目录清理情况及上述未覆盖范围，不据此开始 SQLite 集成。

## 本轮修改文件

- scripts/run-page-security.mjs
- scripts/electron-page-security.mjs
- scripts/fixtures/page-security/Probe.tsx
- scripts/fixtures/page-security/probe.css
- scripts/fixtures/page-security/mount.tsx
- docs/ELECTRON_BEHAVIOR_REPORT.md
- docs/PAGE_SECURITY_REPORT.md（追加本轮报告入口，保留历史记录）
