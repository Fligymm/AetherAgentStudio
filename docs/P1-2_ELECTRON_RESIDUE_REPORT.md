# P1-2 Electron 内残留注入矩阵报告

**状态：** 脚本/测试/证据完成；**阶段未验收**。  
**结果：** `PASS_WITH_OBSERVED_CLEANUP_GAP`（检测、正常对照、阻塞退出现场均成立；生产显式清理未观察到）。  
**证据：** [evidence.json](evidence/p1-2/p12-residue-20261115a/evidence.json) / [证据 README](evidence/p1-2/p12-residue-20261115a/README.md)。

## 1. 目标与方法

在预构建应用的**隔离副本**中，将测试探针动态 import 到编译后的 Main 入口；探针在 `app.whenReady()` 后注入一种已知残留：

- `timer`：`setInterval`；
- `listener`：`process` 上的自定义 listener；
- `promise`：永不 settle 的 Promise；
- `task`：递归 `setImmediate`；
- `blocker`：`before-quit` 中 `preventDefault()` 的 listener（失败/现场保留对照）；
- `control`：不注入。

探针在 `before-quit`、`will-quit`、`exit` 写快照；外部矩阵通过 DevTools 正常关闭页面，超时才按 PID 树强制终止。**没有修改生产源码、IPC、preload 或工具注册**；探针只存在于隔离副本与 `scripts/isolation/`。

## 2. 结果

| 变体 | before-quit 残留 | 退出 | 分类 |
|---|---|---|---|
| control | 无 | 0 | `CONTROL_CLEAN` |
| timer | `active=true` | 0 | `RESIDUAL_DETECTED_AT_QUIT`；`cleanedByApp=false` |
| listener | `count=1` | 0 | 同上 |
| promise | `pending=true` | 0 | 同上 |
| task | `active=true` | 0 | 同上 |
| blocker | `blockerPrevented=true` | 强制终止（exit 1） | `BLOCKED_QUIT_SCENE_RETAINED` |

矩阵：`detectionPass=true`、`controlPass=true`、`blocker=true`、`cleanupPass=false`，整体 `PASS_WITH_OBSERVED_CLEANUP_GAP`。

## 3. 解释

1. **检测**：测试探针在 before-quit 仍能看到 timer/listener/promise/task，说明这些注入对象没有被 Main 显式清理。
2. **正常路径**：control 无任何残留，正常关闭退出码 0。
3. **退出**：四个残留变体均以 0 退出。这是 Electron 进程边界结束进程的结果，不是应用显式清理；不能把“进程退出”当成“清理已实现”。
4. **失败现场**：blocker 的 `before-quit` 被 listener 阻止，矩阵超时后 taskkill，保留隔离根与探针证据。
5. **生产检测能力**：生产 Main 没有全局残留 registry/清理 API；本探针是测试夹具，不能证明生产 Main 能检测或清理未注册的 timer/promise。

## 4. 验证与证据

- 探针/分类辅助测试：**4 项**（`electron-residue-matrix.test.mjs`）。
- 全量隔离套件：**198/198**（P1-2 新增 4 项；其余既有）。
- 全量单元：**48 文件 / 957 项**。
- 两套 typecheck、lint、`git diff --check`：退出 0。
- 证据 JSON 含每个变体的 `armed`、`before-quit`、`will-quit`、`exit`、`stderrTail`、分类。
- blocker 现场保留：`C:\Users\Administrator\AppData\Local\Temp\aas-p1-2-ruUKFs`（隔离根，含 app/probe/evidence/profile；未删除）。

## 5. 限制

- 单次/每变体；无崩溃、重启、并发、长时间或真实副作用工具矩阵。
- 探针检测 ≠ 生产清理；活跃 handle 在 before-quit 存在 ≠ 进程退出后仍存活。
- 使用管理员主机、`--no-sandbox`、Low Integrity 隔离根；不是普通用户、安装包或 A3 验收。
- 未修改生产代码；未注册工具；未执行真实文件/网络/模型副作用。
- 失败现场保留是临时目录；仓库仅保留 JSON/README/报告。

## 6. 门禁

`A3 = NOT PASSED`、`C1 = FAIL`、B3 Runtime Gate = CLOSED 不变。P1-2 只补“残留可被测试探针检测、正常路径无残留、阻塞退出保留现场”；**不**说明生产 Main 已显式清理，也不关闭 A3/C1。

## 7. 复现

```powershell
node scripts/isolation/electron-residue-matrix.mjs
```

脚本：`scripts/isolation/electron-residue-matrix.mjs`、`scripts/isolation/electron-residue-probe.mjs`；测试：`scripts/isolation/electron-residue-matrix.test.mjs`。