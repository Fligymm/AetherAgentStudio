# Preload 版本桥接专项诊断

日期：2026-10-21。状态：修复与自动化验证已执行，待人工审查。
保留此前未提交的 UI 工作；不修改正式开发任务书。

## 根因与证据

修复前实际运行 `electron . --enable-logging=stderr`：

```text
Unable to load preload script: D:\AetherAgentStudio\dist-electron\electron\preload\preload.js
SyntaxError: Cannot use import statement outside a module
```

- 该路径上的文件确实存在，不是文件缺失。
- package.json 为 `type: module`，Electron TypeScript 使用 NodeNext，
  原构建输出保留 `import { contextBridge, ipcRenderer } from 'electron'`
  与对共享 Schema 的相对 import。
- 当前 `sandbox: true` 的 Preload 以受限脚本执行，产物没有完成适配，
  在第一条 import 处失败，未执行 contextBridge 暴露。
- Renderer 因而进入 `unavailable`，并非 IPC handler 返回无效版本。
- 影响开发和生产 Electron 窗口；浏览器没有 Preload，本来就不应有桥接。

相关构建隐患：

- 原 `dev` 不构建 Electron，干净工作区可能没有入口，已有工作区可能加载旧产物。
- 原 renderer 生产 HTML 的 `/assets/...` 不适用于当前 `loadFile`；
  修复桥接后仍可能白屏，因此一并将 Vite base 改为相对路径。

## 契约核对

- 全局 API：`window.aether.getAppInfo()`，无参数。
- Preload 调用：`ipcRenderer.invoke('app:get-info')`。
- Main：同名 handler 在 app.ready / createWindow 之前注册。
- 返回：`{ name: string, version: string }`；
  name 长度 1–100，version 长度 1–30。
- Main 构造返回值时、Preload 收到返回值时、Renderer 读取时均通过 appInfoSchema。
- API 名称、通道、参数及数据形状一致，没有发现命名不匹配。
- 原 Renderer 手写同形类型现改为共享 AetherAPI，桥接字段可选，
  准确表示浏览器预览环境。
- 本轮未增加 IPC 通道或 Renderer 权限。

## 最小修复及文件职责

- `vite.preload.config.ts`：利用现有 Vite 打包单文件 CJS；
  内联共享 Schema 与 Zod，只外置 Electron；无需新增依赖。
- `src/electron/main/main.ts`：加载同目录 `preload.cjs`；
  Main 本身仍为 ESM。
- `src/electron/preload/preload.ts`：保留原 Schema 校验和最小暴露，
  通过 `satisfies AetherAPI` 保持编译期契约。
- `src/shared/ipc.ts`：新增共享 AetherAPI 类型。
- `src/renderer/env.d.ts`：复用共享类型，将浏览器桥接标为可选。
- `package.json`：新增 `build:electron`；dev 先构建 Electron；
  build 同时生成 renderer、Main 和适配沙箱的 Preload。
- `vite.config.ts`：`base: './'`，支持生产 file URL 资源加载。
- `tsconfig.json`：将新 Vite 配置纳入类型检查。
- `tests/preload.test.ts`：真实打包后在受限 VM 执行产物；
  只允许 require('electron')，验证 API、通道、有效返回、
  非法字段/长度拒绝与 IPC 失败传播，5 项测试。
- `scripts/electron-smoke.mjs`：独立真实 Electron 图形冒烟脚本，
  不属于应用入口，不向 Renderer 暴露测试 API。
- `docs/UI_PROTOTYPE_REVIEW.md`：追加原桥接问题已在后续专项修复的说明。

仍保持 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
没有修改 ACL，没有关闭安全警告。

## 实际验证

四项命令全部退出码 0：

- `npm run typecheck`
- `npm run lint`
- `npm test`：3 个测试文件，15 项通过，未删除原测试。
- `npm run build`：包括 Main 编译、Preload CJS 打包及 renderer 构建。

图形冒烟命令：

```powershell
.\node_modules\.bin\electron.cmd scripts/electron-smoke.mjs --enable-logging=stderr
.\node_modules\.bin\electron.cmd scripts/electron-smoke.mjs --file --enable-logging=stderr
```

两项退出码均为 0，均创建真实 BrowserWindow 并加载实际 Main 入口：

- 开发 URL 为 `http://127.0.0.1:5173/`。
- file 分支 URL 为 `file:///D:/AetherAgentStudio/dist/renderer/index.html`。
- 没有 preload-error；IPC 结果与 Main 的 `app.getVersion()` 相同。
- 实际渲染 Aether Agent Studio 标题，本地图像与样式加载通过。
- 暴露 API 仅含 getAppInfo；Renderer 的 require 和 process 均为 undefined。
- 实际 webPreferences 的三个安全开关符合原配置。

注意：file 测试仅在测试进程设置 app.isPackaged 来选择真实 loadFile 分支；
不是生成或安装正式包。脚本直接作为入口时 app.getVersion() 为 Electron 的
44.9.0，测试按真实值断言，没有伪造应用版本。

另以正常 `electron .` 启动项目并通过 Windows 图形工具读取窗口，
侧栏实际显示 `v0.1.0`，证明 Renderer hook 已收到应用版本。
未将该次观察描述为用户人工验收，也未声称 Settings 已逐项人工验证。

浏览器预览实际检查：window.aether 为 undefined，Settings 正确展示
Desktop details unavailable；这不是 Electron 桥接回归。

冒烟脚本首次因 ESM 入口顶层等待 app.ready 而超时，已将等待移入异步函数，
使入口模块可以完成求值；修正后重跑开发与 file 分支均通过。

## 已知限制

- 尚无安装包配置，本次不证明安装包启动或安装、卸载行为。
- Electron 仍报告既存 Insecure Content-Security-Policy 警告；
  本次未扩大到 CSP 专项加固，不能据此宣称整体安全验收通过。
- 一次冒烟退出时出现 GPU state invalid 日志；断言与退出码通过，
  尚无证据表明它影响版本桥接，不通过修改 GPU/沙箱开关规避。
- 原 app:get-info handler 尚无调用方来源限制；本次只修复构建与加载，
  不将契约校验误称完整 IPC 授权。后续安全专项应审查 sender/frame 约束。
- 开发启动会先构建 Electron，但不提供 Main/Preload 的热重载；
  修改这两处需重新运行 dev。
- 图形验证需要允许 Electron 正常启动的环境；此前受限执行环境的 ACL
  问题不属于这次 ESM 桥接根因，未修改系统权限。

未提交或推送 Git。
