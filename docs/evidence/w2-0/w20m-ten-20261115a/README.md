# 被工作区变更中止的矩阵尝试（无效证据）

**判定：** `INVALID / NOT USED`；不作为 C1/A3 或矩阵证据。

**matrixId：** `w20m-mwg4cmwu-1cqv`
**命令参数：** `--repeats=10 --concurrency=2 --force-runs=2`
**失败时间：** 2026-11-14T08:03:31Z 至 2026-11-14T08:04:31Z

r1/r2 均在构建/运行期间检测到项目工作区变化，固定失败码 `WORKSPACE_CHANGED`。原因是矩阵运行期间代理仍在编辑仓库文件；工作区保护按设计拒绝并保留失败记录。

- 本目录的 `matrix-failure.json` 保留原样；
- 该次结果不参与判定、不拼成 PASS，也不覆盖；
- 有效但失败的 10 次/并发 2 尝试是 [w20m-ten-20261114c](../w20m-ten-20261114c/README.md)；最终 10/10 PASS 是 [w20m-ten-20261114e](../w20m-ten-20261114e/README.md)（并发仅 worker 级）；
- 教训：隔离矩阵运行期间不得编辑工作区；后续运行已遵守。

限制同 W2-0：单机、管理员、Low Integrity、`--no-sandbox`、DevTools/Job Object 关闭、复制依赖；不构成验收。