# P1-2 Electron 内残留注入矩阵（2026-11-15）

结果：**PASS_WITH_OBSERVED_CLEANUP_GAP**。机器可读证据见 [evidence.json](evidence.json)。

## 结论

在隔离副本中复制编译后的 Main，并在其后动态 import 一个仅用于测试的探针；探针在 `app.whenReady()` 后注入一种已知残留，在 `before-quit`/`will-quit`/`exit` 记录仍在的对象。

| 变体 | 观察 | 退出 |
|---|---|---|
| control | 无 timer/listener/promise/task；before-quit 全空 | 正常，退出码 0 |
| timer | `setInterval` 在 before-quit 仍 active | 正常，退出码 0；`cleanedByApp=false` |
| listener | `process` 的 `p1-2-residual` listener 仍为 1 | 正常，退出码 0；`cleanedByApp=false` |
| promise | pending Promise 仍未 settle | 正常，退出码 0；`cleanedByApp=false` |
| task | 递归 `setImmediate` 任务仍 active | 正常，退出码 0；`cleanedByApp=false` |
| blocker | `before-quit` 被 `preventDefault()` 阻止 | 无法自然退出；外部 taskkill；**现场保留** |

因此：

- 已知 timer/listener/promise/task **可以被探针检测**；正常 control **没有残留**；
- 生产 Main **没有显式的全局残留清理/检测接口**；四个注入变体的残留一直存在到 before-quit，但 Electron 进程仍以 0 退出；
- 这证明的是**进程边界退出**，不是应用显式清理；不能据此声称生产清理已实现；
- **blocker** 证明 `before-quit` listener 可阻止退出；矩阵超时后强制终止并保留现场。

## 运行方式

```powershell
node scripts/isolation/electron-residue-matrix.mjs
```

矩阵将编译后的 Main、Preload、Renderer、`zod` 和探针复制到 `%TEMP%\aas-p1-2-*`，对隔离根设为 Low Integrity，以 `--no-sandbox --remote-debugging-port=0` 启动真实 Electron；DevTools 关闭页面，超时才按 PID 树终止。

## 现场

- `blocker` 失败现场：`C:\Users\Administrator\AppData\Local\Temp\aas-p1-2-ruUKFs`
- 该目录保留 app/probe、userData/sessionData 与 `evidence/`；`control` 与其他变体的最终证据已写入本目录 JSON（矩阵使用同一隔离根，逐个重置 profile）。
- 由于 blocker 预期失败，矩阵按“失败保留现场”未删除根目录。

## 限制

- 探针只用于测试，不在生产源码中；它只能证明“探针自己检测到残留”，不代表生产 Main 有检测能力。
- 活跃 timer/task/promise 在 `before-quit` 存在，不代表它们能在进程退出后存活；进程边界会结束它们。
- 每个变体单次运行；未做崩溃、重启、并发、长时间运行或真实副作用工具矩阵。
- 使用 `--no-sandbox`、管理员主机、Low Integrity 隔离根；不是 A3 验收，也不改变门禁。
- 未修改生产代码/IPC/preload，未注册工具，未执行真实副作用。

## 门禁

`A3 = NOT PASSED`、`C1 = FAIL`、B3 Runtime Gate = CLOSED 均未改变。本证据只说明：已知残留可被测试探针检测、正常路径无残留、阻塞退出可保留现场；不说明生产 Main 已具备显式清理。