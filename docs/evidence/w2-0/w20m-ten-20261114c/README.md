# 10 次 / 并发 2 生命周期矩阵失败记录

**判定：** `FAIL`；不构成 C1 或 A3 验收。后续已由 `w20m-ten-20261114e` 的 10/10 PASS 取代，但本失败记录保留，不删除、不改写为通过。
**matrixId：** `w20m-mwg4kg7y-4f9h`
**运行时间：** 2026-11-14T08:09:36Z 至 2026-11-14T08:59:25Z（约 49 分 49 秒）
**输出：** `docs/evidence/w2-0/w20m-ten-20261114c`（本目录只保存聚合失败记录；原始 run 目录保留在系统临时根）

## 1. 命令与参数

```text
node scripts/isolation/electron-lifecycle-matrix.mjs \
  --repeats=10 --concurrency=2 --force-runs=2 \
  --output=docs/evidence/w2-0/w20m-ten-20261114c
```

| 项 | 值 |
|---|---|
| repeats | 10 |
| concurrency | 2 |
| forceRuns | 2 |
| 失败 run | `w20m-mwg4kg7y-4f9h-r4` |
| 失败码 | `JOB_OBJECT_HELPER_TIMEOUT` |
| 矩阵结果 | 无 `matrix-summary.json`；已写 `matrix-failure.json` |

失败 run 的临时根：

```text
C:\Users\Administrator\AppData\Local\Temp\aas-matrix-lQHk6e\w20m-mwg4kg7y-4f9h-r4
```

该根保留 `.aas-owner.json`、状态记录、隔离构建产物与 `rawEvidence/job-object-helper.ps1`；未清理。

## 2. 含义

- 失败发生在 Job Object supervisor 等待 helper `ready` 的阶段；矩阵按固定失败码拒绝聚合，没有把其他 run 拼成 PASS。
- 并发 2 时 helper 启动超过 runner 设置的 15 s；这是本次并发矩阵暴露的待修复可靠性问题，不是 C1/A3 通过证据。
- 其他 run 目录保留但未作为全绿证据使用；失败后没有用重跑覆盖本目录。
- 当时未取得 `≥10` 次全绿、并发 2 的停止确认证据；后续 `w20m-ten-20261114e` 取得 10/10 PASS，但并发仍只到 worker 级，不能据此宣称 C1 通过。

## 3. 另一次无效尝试

`docs/evidence/w2-0/w20m-ten-20261115a` 的 `WORKSPACE_CHANGED` 失败由运行期间编辑工作区触发；该目录保留，但不作为矩阵证据，也不用于判定。

## 4. 限制

- 单机、管理员账户、Low Mandatory Level 测试根、`--no-sandbox`、DevTools/Job Object 关闭、复制 `zod` 依赖。
- Job Object 分配在 spawn 之后；不能证明分配前无后代逃逸或 breakaway；`ActiveProcesses=0` 不是逐 handle 证明。
- 不覆盖普通用户、安装包/asar、真实依赖解析、数据库损坏生命周期矩阵或子进程残留注入。
- 本记录不含人工验收；不得据此进入 W2-1/B4/Runtime/工具。