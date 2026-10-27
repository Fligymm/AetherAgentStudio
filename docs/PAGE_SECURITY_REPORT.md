# Electron 页面安全加固记录

日期：2026-10-27。状态：实现及本地验证已执行，等待人工验收。

后续真实 HTTP 重定向、iframe 分层、新窗口及 CSP/HMR 验证见 [ELECTRON_BEHAVIOR_REPORT.md](ELECTRON_BEHAVIOR_REPORT.md)。以下保留此前执行时的历史结果与证据边界，不把后续验证追记为当时已经完成。

## 范围与基线

- 开始时分支 main，HEAD 为 5d271f5；已有 9 个修改文件和 3 个未跟踪项，均保留。
- 本次不接入 SQLite、模型、凭据或工具执行，不变更依赖，不执行提交或推送。
- README、ARCHITECTURE、SECURITY、TEST_PLAN 中早期阶段状态不代表当前实现情况；本记录仅描述页面安全专项。

## 实现

- CSP 在 Vite HTML 转换时写入，位于资源标签之前，同时适用于开发入口及生产 file HTML。
- 生产策略默认拒绝，仅允许自身脚本、样式、图片和字体；连接、frame、object、worker、表单及 base URI 被禁止。
- 开发策略使用每次配置加载生成的随机 nonce，支持 React Refresh 脚本及 Vite 动态样式；仅额外允许自身连接和 ws://127.0.0.1:5173。
- nonce 是每次开发服务器配置加载生成，不是每个 HTTP 响应生成；仅用于本机开发服务，不用于生产。
- 构建禁用资源内联，避免现有 SVG 被转换成不符合策略的 data URL。
- 页面加载前注册 will-navigate、will-frame-navigate、will-redirect；仅允许配置的精确主文档及其 hash，拒绝 query、其他目标及子框架导航。
- setWindowOpenHandler 默认拒绝所有新窗口；外部链接不调用 shell.openExternal。
- webviewTag 显式关闭，webview 附加事件默认拒绝。
- sandbox、contextIsolation 保持 true，nodeIntegration 保持 false。
- 首次加载仍仅由 Main 中固定 loadURL/loadFile 发起；加载失败记录固定消息，不记录目标路径或原始异常。

## 实际验证

- npm run typecheck：通过。
- npm run lint：通过。
- npm test：5 个测试文件、128 项测试通过，其中新增 12 项页面策略/CSP 测试。
- npm run build：通过，包含 tsc -p tsconfig.electron.json。
- git diff --check：通过；Git 提示工作副本 LF 将转换为 CRLF，无空白错误。
- electron scripts/electron-smoke.mjs：通过。
- electron scripts/electron-smoke.mjs --file：通过。
- 两种真实 Electron 模式验证：正常启动、图片/样式加载、CSP 内容、隔离配置、事件注册、hash、刷新后 IPC、Agents 页面切换及既有未登记窗口拒绝断言。
- 首次 --file 验证在 assetsLoaded 断言失败：小 SVG 被 Vite 内联为 data URL；保留断言，禁用资源内联后重建，两种模式均通过。
- Vite 提示配置对未来 native loader 的兼容性警告：page-csp 导入缺少扩展名；当前加载、测试及构建成功，未隐藏该警告。
- file smoke 退出时出现 Chromium GPU 日志，但断言通过且进程退出码为 0；不代表已完成图形环境验收。
- smoke 刷新期间及未登记窗口检查产生 FORBIDDEN 诊断；刷新完成后的合法 IPC 断言通过，未据此认定存在导航漏洞。

## 证据边界与剩余验证

- 纯规则及结构 mock 覆盖允许/拒绝分支、事件绑定和新窗口/webview 默认拒绝。
- 真实 Electron 验证的是正常生命周期、配置存在和上述功能，另已验证下述 Renderer 外部导航结果；未完整执行重定向、子框架、新窗口拒绝的浏览器生命周期检查。
- 尚未验证 frame 销毁时序、HMR 实际热更新、完整 CSP 浏览器执行行为或各种 URL 解析边界；不宣称已证明所有导航时序属性。
- Electron 的导航事件不覆盖 Main 主动调用 loadURL/loadFile；未来新增主动加载入口必须经过同一允许目标检查，不能将事件监听误认为任意加载的统一拦截器。
- meta CSP 不承担 frame-ancestors 保护；本阶段通过 frame-src 和导航策略限制应用内嵌入，不宣称限制任意外部页面嵌入开发服务。
- --file 通过测试桩选择生产分支，未覆盖正式打包、安装或真实 app.isPackaged 环境；smoke 的版本来自 Electron harness，不代表安装包版本。
- 本阶段仍需人工验收，不能据本记录宣布整个 Phase 2 或安全验收完成。

## 追加：真实外部导航结果验证

- 扩展 scripts/electron-smoke.mjs，由实际 Main 创建窗口，完成加载、刷新及正常页面切换后执行导航检查。
- 测试 harness 在 Renderer 调用 location.assign，目标为 https://example.invalid/aether-navigation-smoke；不使用 Main loadURL，也不手动 emit 导航事件。
- 在触发前监听实际 will-frame-navigate 和 did-navigate；必须在 3 秒内观察到匹配目标的主框架导航尝试。
- 等待事件分发结束及额外 500ms 观察期，断言未提交任何新文档、窗口 URL 与尝试前完全一致且主框架不在加载。
- 再通过实际 React 导航切回 Overview，检查标题内容、可见布局、激活页面、图片、样式和成功的 getAppInfo IPC 响应；之后再次检查 URL 和文档提交记录。
- 导航后 URL 保留先前正常 hash：开发为 http://127.0.0.1:5173/#main-content，file 为本地 index.html#main-content。
- 开发及 --file 两次运行均退出 0，observedAttempt 为 true，committedURLs 为空，页面及 IPC 断言通过。
- 本轮重新运行 typecheck、Lint、128 项测试及 build，全部通过；Vite 先前兼容性警告仍存在。
- 该结果仅证明本次外部 Renderer 导航在观察期内被阻止且应用继续工作，不扩大为所有导航生命周期或无限时间保证。
- 排查空白页时发现 5173 无监听；重启 Vite 后，普通浏览器可加载主界面，未记录到控制台 error。浏览器缺少 Electron Preload API，显示 Version unavailable 属于非桌面入口的预期状态；尚不能断言用户原先打开的具体地址或空白原因。
