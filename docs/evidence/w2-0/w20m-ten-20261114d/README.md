# 10 次 / 并发 2 失败记录（第二次尝试，30 s helper 上限）

**判定：** `FAIL`；已被后续 `w20m-ten-20261114e` 的 10/10 PASS 取代，但本记录保留。
**matrixId：** `w20m-mwg6y3lk-jjkm`
**失败 run：** `w20m-mwg6y3lk-jjkm-r2`
**失败码：** `JOB_OBJECT_HELPER_TIMEOUT`
**参数：** 10 次 / 并发 2 / 2 次强制
**时间：** 2026-11-14T09:16:12Z 至 2026-11-14T10:05:36Z

第一次失败（`w20m-ten-20261114c`）后把 helper 启动上限从 15 s 提高到 30 s，仍在 r2 超时。后续定位到并发 Vite 构建占满 CPU 时 PowerShell `Add-Type` 启动会被拖死；修复为串行化 helper 启动和隔离构建，并把上限提高到 60 s。最终 10 次矩阵见 [w20m-ten-20261114e](../w20m-ten-20261114e/README.md)。

本目录只保留聚合失败记录；原始 run 根保留在系统临时目录，不清理、不拼接为 PASS。限制同 W2-0：单机、管理员、Low Integrity、`--no-sandbox`、复制依赖、Job Object spawn 后分配。