# 10 次 Electron 启动数据库损坏矩阵（PASS，启动层）

**判定：** 启动 fail-closed 探针 `PASS`；**不是**完整隔离构建/Job Object/journal 生命周期，也不是恢复/对账或 C1/A3 验收。
**matrixId：** `w20m-db-lifecycle-mwger63v`
**参数：** 10 个 case，6 种损坏模式（文本、全零、SQLite 文件头、确定性伪随机、有效库截断、目录各覆盖；前四种各 2 次）。
**结果：** 10/10 `failClosed=true`；全部在启动阶段以 `Database initialization failed: OPEN_FAILED` 退出，未留下存活 PID，数据库文件内容/目录类型不变。

## 1. 做法

每个 case：

1. 从当前 `dist-electron`/`dist` 复制一份独立应用根，建立独立 `userData`/`sessionData`，降低完整性以允许 Electron 写入；
2. 在 `userData/data/aether.sqlite` 写入损坏内容（`directory` 则在数据库路径建立目录）；
3. 用真实 `electron.exe` 启动 Main，不预先打开窗口；
4. 等待进程在 30 s 内退出；检查固定日志、进程不存在、数据库字节哈希未变；
5. `DevToolsActivePort` 仅作为**浏览器进程级**记录；它不能证明窗口是否存在，故不参与 PASS 判定；窗口未创建由 Main 启动顺序和 `OPEN_FAILED` 提前 `app.quit()` 保证，仍属代码级推断。

## 2. 不能证明什么

- 不是每 case 重新执行隔离源码构建；每个根是**当前构建产物副本**；
- 没有 Job Object、隔离 journal、工作区 digest 或停止分类；
- 不证明损坏后的恢复/重建/人工对账；
- 不证明 Renderer/IPC/UI 行为；`DevToolsActivePort` 存在不等于窗口存在；
- 管理员 + `--no-sandbox` + 低完整性夹具；不覆盖普通用户/安装包；
- 不是 C1/A3 通过依据，人工验收未进行。

## 3. 复现

```text
npm run build
node scripts/isolation/electron-database-startup-matrix.mjs \
  --repeats=10 --output=docs/evidence/w2-0/w20m-db-lifecycle-20261114a
```

实现：`scripts/isolation/electron-database-startup-matrix.mjs`。原始应用根保留在临时目录，不清理。

**结论：** 10/10 证明“Electron Main 在六类数据库损坏下均以 `OPEN_FAILED` 提前退出且不留下存活进程、不改写损坏文件”；它补上了数据库层矩阵未启动 Electron 的缺口，但不能替代完整生命周期矩阵或 C1/A3。