# 10 次子进程残留注入矩阵（Job Object，PASS）

**判定：** 隔离级 `PASS`；**不是** Electron 生命周期、C1 或 A3 验收。
**matrixId：** `w20m-straggler-mwgc5z8h`
**参数：** 10 次；每次在父进程已分配 Job Object 后，再派生一个长期运行的孙进程。
**结果：** 10/10 `PASS`；每次分配后 `active=1`，派生子进程后 `activeBefore=2`，终止 Job Object 后 `activeAfter=0`。

## 1. 这证明了什么

- 目标父进程分配 Job Object 后，其新派生的子进程继承该 job；
- `terminate()` 关闭 job 后，父/孙活动进程计数归零；
- 每次运行保留父/孙 PID 与分配/终止前后的活动计数，可复核。

## 2. 不能证明什么

- 不是 Electron `Main` 生命周期；父/孙都是测试用 `node -e` 进程；
- 孙进程是在分配**之后**派生，不能证明分配前已存在/已逃逸的后代；
- `ActiveProcesses=0` 是活动计数，不是逐 handle 证明；不能证明 breakaway 子进程一定被捕获；
- 单机、管理员环境；不覆盖普通用户、安装包/asar、真实 Electron 子进程。
- 不覆盖数据库损坏生命周期矩阵，也不构成 C1/A3 通过。

## 3. 复核

```text
node scripts/isolation/job-object-straggler-matrix.mjs \
  --repeats=10 --output=docs/evidence/w2-0/w20m-straggler-20261114a
```

实现：`scripts/isolation/job-object-straggler-matrix.mjs`；测试：`scripts/isolation/job-object-straggler-matrix.test.mjs`（2 次）与 `electron-windows-job-object.test.mjs` 的派生子进程用例。原始临时根保留，不清理。

**结论：** 子进程残留注入矩阵已补到 Job Object 层 10/10；仍不能替代 Electron 生命周期内的残留注入，也不能关闭 C1。