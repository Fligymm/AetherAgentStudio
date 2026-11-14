# 10 对 Electron 双实例重叠探针（PASS，非完整生命周期）

**判定：** 重叠探针 `PASS`；**不是**隔离生命周期矩阵、Job Object/journal 证明、C1 或 A3 验收。
**matrixId：** `w20m-overlap-mwgdeuss`
**参数：** 10 对、共 20 个 Electron 进程；每对一个独立构建产物副本，各自独立 `userData`/`sessionData`。
**结果：** 10/10 对均为 `overlap=true`、`bothAliveInSameSnapshot=true`、`closed=true`。

## 1. 怎么证明“同时存活”

每一对实例：

1. 从当前 `dist-electron`/`dist` 复制两份独立应用根（`main`、`shared`、`preload`、`renderer`、`zod`），各自创建 `userData`/`sessionData`；
2. 两个 Electron 进程几乎同时 spawn，各自写 `sessionData/DevToolsActivePort`；
3. 两个 DevTools 端口都就绪、两个 `userData/data/aether.sqlite` 都存在后，**只取一次** `captureWindowsProcessSnapshot()`；
4. 该快照中同时包含两个根 PID，才记为 `bothAliveInSameSnapshot=true`；
5. 随后并行通过 DevTools `/json/close` 关闭，两个进程均退出 `code=0`，关闭后快照不再包含两个 PID。

每次数据库均为 4096 字节，说明两个实例都已进入 Main 的数据库初始化路径（不是仅启动空壳）。

## 2. 不能证明什么

- 不是从源码重新构建两次隔离应用；两份根是**当前构建产物的副本**；
- 不覆盖 Job Object 活动进程计数、journal、工作区保护、强制终止或停止分类；
- 不覆盖 Main composition root 或真实工具执行；
- 两实例共享同一仓库路径与同一份构建产物来源，不是两个独立安装；
- 管理员、`--no-sandbox`、测试根降低完整性；不覆盖普通用户、安装包/asar；
- 不是 C1/A3 通过依据；人工验收未进行。

## 3. 复现

```text
npm run build
node scripts/isolation/electron-overlap-probe.mjs \
  --repeats=10 --output=docs/evidence/w2-0/w20m-overlap-20261114a
```

实现：`scripts/isolation/electron-overlap-probe.mjs`。脚本要求 `dist-electron`、`dist/renderer` 与 `electron.exe` 存在，否则固定报 `OVERLAP_BUILD_REQUIRED`。原始双实例根保留在临时目录，不清理。

**结论：** 10/10 对证明“两个 Electron 根可在同一快照中同时存活并各自初始化数据库”；它补强了并发 2 实例的可复核证据，但不能替代完整生命周期矩阵，也不能关闭 C1/A3。