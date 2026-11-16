# C1 人工验收记录

**日期：** 2026-11-16（Asia/Shanghai）  
**结论：** **C1 = PASSED / ACCEPTED（人工验收）**  
**验收人：** 用户

## 用户确认

> 核对完毕  
> 接受 app-owned 资源清理 + 进程边界证据  
> 确认

## 接受的范围

- 审计/日志与 effect 控制面：
  - effect 前 `ALLOWED` 与 `intent` 同事务；
  - 完成/失败审计与 journal 同事务；
  - 审计失败回滚 journal，保留 `intent`。
- C1-only、默认关闭的 Main-only `c1.effect`：
  - 固定 `<userData>/c1-effects`；
  - `c1:effect` 权限；
  - 取消/超时/迟到完成；
  - 文件自动对账，不重放。
- 真实证据：
  - 真实文件 effect；
  - 真实子进程 `process.exit(7)` 崩溃恢复；
  - 真实并发 2 Electron：**2/2 PASS**；
  - Job Object preassign 完整 lifecycle：**1/1 PASS**。
- 清理范围：**app-owned 资源清理 + 进程边界证据**（用户明确接受）。

## 接受的限制

1. 任意未注册的 timer/listener/promise/task 没有生产全局清理；接受以 app-owned 清理和进程边界证据作为 C1 范围。
2. `c1.effect` 是固定目录的 C1 证据工具，默认不注册；不是通用文件/网络 effect 工具。
3. C1 证据运行在管理员/Low Integrity 隔离夹具，不等同于普通用户生产环境或 A3 安装形态验收。
4. **B3 Runtime Gate 未整体解除**：默认仅 `text.normalize`；`c1.effect` 仅 C1 环境显式启用。
5. **B4 未开放**；A3 已单独人工验收（per-user NSIS）。

## 证据

- [C1 补齐进展](C1_CLOSURE_REPORT.md)
- [C1 人工复核清单](C1_ACCEPTANCE_CHECKLIST.md)
- [Job Object 预分配 lifecycle](evidence/w2-0/w20m-preassign-20261116d/matrix-summary.json)
- [真实并发 2](evidence/w2-0/w20m-overlap-concurrent-20261116e/matrix-summary.json)
- 单元：**53 文件 / 985 项**；C1 生产 effect 7/7；真实 effect 夹具 8/8；matrix 5/5；Job Object 4/4。
- typecheck、Electron main typecheck、Lint、Build：通过。

## 门禁

- **C1 = PASSED（人工验收，接受上述范围/限制）**
- **A3 = ACCEPTED（per-user NSIS）**
- **B3 Runtime Gate = CLOSED**（默认仅 `text.normalize`；`c1.effect` 仅 C1 环境显式启用）
- **B4 = 未开放**
- v0.1.0 未签名发布不受影响

本记录只关闭 C1；不代表 B4、通用生产工具面或 Runtime 审批门禁开放。