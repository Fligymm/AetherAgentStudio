# A1 最小复核与 A2 输入基线

日期：2026-11-12（Asia/Shanghai）。任务：TRACK-004。范围：A1 当前代码的最小只读复核，以及 A2 工作区成果清单、验证记录和版本证据整理。不修改业务代码，不授予构建、进程实验或清理权限。

## 审查结论

在两个 A1 准备模块、对应测试、最新专项契约及直接调用点的范围内，未发现阻止进入 A2 文档/证据整理的新问题。本轮由同一代理复核先前实现，**不是独立第三方安全审计或人工验收**，不将此结论升级为阶段完成。

- `electron-workspace-protection.mjs`：匹配与拒绝均不授予构建/执行权限；比较结果只表达摘要和变更标记是否一致，未新增批准输入。
- `electron-process-tree-preparation.mjs`：缺失根身份无后代时保持 UNKNOWN；非空根身份必须绑定 rootPid；后代 PID 唯一、不能复用根/根父 PID，每条父链必须抵达根，断链和循环拒绝；输入顺序不影响链检查。
- 所有来源与停止标签均不能生成独立身份/停止证明，执行、终止、清理授权恒 false。
- 检索定义和引用，只发现两个模块及其测试中的调用；没有生产调用点。清理决策仍要求单独授权，其实现本轮未修改。
- 残余边界：纯数据契约不验证 OS 创建身份、真实父子关系、进程停止或来源真实性；输入形状检查不构成恶意 JavaScript 对象的沙箱。真实 OS 适配及生产 IPC 接入前仍需单独审查。
- 测试边界：当前 30 项覆盖既有准备层及主要拒绝分支，不是完整集成、安全、边界穷举或真实 Windows 测试。没有据此声称“零严重安全问题”。

## 版本与成果清单

工作分支：`codex/a1-isolation-contract-hardening`。HEAD：`93ccbadc7eea939146a69b0314d9a9ba816e676c`。

只读远程查询：main 为 `ab778f567666b61bdcfb8228b70b828c37f6e5cd`，`chore/workspace-recovery` 为上述 HEAD。未查询新分支的远程引用，不据此声称其远程状态。开放 PR 和最近 Actions 查询均返回空数组，不等于 CI 通过。

本轮编辑前 `git ls-files --cached --others --exclude-standard -z` 共 131 个路径：75 个 tracked、56 个 untracked。tracked 中 12 个已修改，无 staged 修改。结束工作区不是 HEAD 可完整代表的版本。

既有 12 个 tracked 修改：

```text
README.md
docs/ARCHITECTURE.md
docs/CHANGELOG.md
docs/CODEX_TASKS.md
docs/SECURITY.md
docs/TEST_PLAN.md
package.json
scripts/electron-database-smoke.mjs
src/electron/main/database/migrations.ts
src/electron/main/database/repository.ts
src/electron/main/main.ts
tests/database/database-manager.test.ts
```

既有 untracked 分组（具体路径、字节数、摘要和 Git 状态见 JSON）：

- 隔离脚本及测试：`scripts/isolation/`，29 文件，包括 A1 两模块和测试。
- 内部工具服务：`src/electron/main/tools/`，11 文件。
- 工具测试及 helper：`tests/` 下相关成果，8 文件。
- Probe/Smoke：`scripts/tool-lifecycle-{probe,smoke}.mjs`，2 文件。
- 规划、台账及专项文档：5 文件。
- 受保护既有成果：`PAGE_SECURITY.diff`，1 文件；不应用、不删除、不自动纳入提交。

本轮仅新增本报告、输入清单 JSON，并更新开发规划、台账和 CHANGELOG。未修改 A1 或其他业务实现，未暂存、提交、推送或创建 PR。

## 固定输入证据

[输入清单与实际验证输出](evidence/a2-review-inputs-2026-11-12.json)记录：

- 128 个固定文件的相对路径、原始字节数、SHA-256 和捕获时 Git 状态；包含 package-lock、源码、测试、脚本和不变专项文档。
- 3 份本轮需更新的文档明确排除：CHANGELOG、开发规划及台账。新增报告与 JSON 也排除，避免自引用哈希。这些文件须结合正文 diff 审查，不声称已由固定清单绑定。
- 四条实际运行命令、退出码、signal/errorCode 及完整 stdout/stderr；落盘后逐项与内存捕获结果比较一致。静态检查输出为空是本次实际结果，不补造日志。
- records 的排序为路径字典序；摘要是 UTF-8 编码 `JSON.stringify(records)` 的 SHA-256，不包含文件换行格式或显示缩进。
- records 摘要：`56c31d9bef2a43a22513621a9bf457377a6ad19798c91e5650452a6fb5b4b3b3`。
- `PAGE_SECURITY.diff` 的 SHA-256：`30a656dca7a3923e9ea3b3850663061be6aeaadfcd3bb094a2485f49482f22e5`。

这是供审查使用的**选定工作区输入证据**，不是 `build:isolation` 接受的 schema，不是人工批准的运行 baseline。普通摘要不提供来源认证、签名、文件系统锁、无竞态证明或执行授权。

不读取/绑定 .git 内部数据、node_modules 字节、被忽略构建产物、数据库、历史 fixture 或仓库外证据；因此不能凭该清单证明依赖安装正确、构建产物匹配当前源码或全磁盘零副作用。不能重建修复前未保存的字节版本。

## 当前验证

环境：Windows、Node v24.18.0、npm 11.16.0。以下均从项目目录直接运行本地入口，无 shell、安装、fix 或 cache 参数；TypeScript/ESLint 入口与 package.json 相应脚本一致，Main 额外显式检查。

```text
node --test scripts/isolation/electron-observation-manifest.test.mjs scripts/isolation/electron-process-tree-preparation.test.mjs scripts/isolation/electron-workspace-protection.test.mjs scripts/isolation/electron-cleanup-preparation.test.mjs
node node_modules/typescript/bin/tsc --noEmit
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.electron.json
node node_modules/eslint/bin/eslint.js .
```

四条命令均退出码 0；测试 30 项、30 通过，失败/跳过/取消/todo 均为 0，耗时 77.9214 ms。验证前后 131 个纳入清单的非忽略文件字节摘要完全一致。

未运行完整 Vitest/Node 测试、开发启动、构建、Electron/数据库 Smoke、真实进程查询或控制、磁盘 fixture、清理和持久性实验。本轮不把 TRACK-003 的旧实现失败结果重新算作本轮执行，也不把历史通过数累加为当前覆盖率。

## 只读复核方式

下面命令只核对固定文件清单与当前字节，不执行 JSON 中记录的命令、不写文件。新增/删除固定范围文件或修改任一固定文件后将失败，需重新审查并生成新的证据版本，不能只重算摘要冒充旧证据。

```powershell
@'
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const root = fs.realpathSync('.');
const m = JSON.parse(fs.readFileSync('docs/evidence/a2-review-inputs-2026-11-12.json', 'utf8'));
const excluded = ['docs/CHANGELOG.md', 'docs/DEVELOPMENT_PLAN.md',
  'docs/实时任务开发记录.md', 'docs/A1_REVIEW_A2_BASELINE.md',
  'docs/evidence/a2-review-inputs-2026-11-12.json'];
const paths = execFileSync('git', ['ls-files', '--cached', '--others',
  '--exclude-standard', '-z'], { encoding: 'utf8', windowsHide: true })
  .split('\0').filter(p => p && !excluded.includes(p)).sort();
assert.equal(m.schema, 'aas-review-input-inventory/1');
assert.deepEqual(m.recordColumns, ['path', 'bytes', 'sha256', 'gitState']);
assert.deepEqual(m.records.map(r => r[0]), paths);
assert.equal(createHash('sha256').update(JSON.stringify(m.records)).digest('hex'),
  m.recordsDigest);
for (const [p, size, hash] of m.records) {
  const target = path.join(root, p);
  const stat = fs.lstatSync(target);
  assert(stat.isFile() && !stat.isSymbolicLink());
  const bytes = fs.readFileSync(target);
  assert.equal(bytes.length, size);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
}
console.log(`Verified ${m.records.length} selected inputs; no authorization granted.`);
'@ | node --input-type=module
```

此命令不认证 JSON 来源，不验证排除文档、环境依赖、捕获时 Git 状态或历史日志真伪；首次复核仍须对照保留的记录和人工审查，不能把一次命令退出 0 作为验收。

## 后续提交边界

以下仅为分组建议，未暂存任何文件或替用户认领既有成果：

1. 内部工具安全基础：数据库迁移/Repository、工具服务及对应测试、审计与信任边界契约。其全量回归和副作用范围须先确认，不能以本轮 30 项准备层测试替代。
2. 隔离基础设施与 Main 适配：隔离公共模块、构建配置/入口、Main 隔离路径及相关测试；拆分时需明确其对工具生命周期代码和旧 Probe/Smoke 的依赖，不能把未授权真实运行作为提交前置步骤偷偷执行。
3. 观察/清理/保护准备与 A1 修复：在公共隔离模块进入基线后提交。A1 导入 `infrastructure.mjs`，它又依赖 `run-lifecycle.mjs`；仅提交 A1 四文件无法从当前 main 重现，禁止孤立 PR 冒充自包含修复。
4. 状态入口、专项证据与本轮报告随对应契约核对。PAGE_SECURITY.diff 单独保留；是否归档/纳入 Git 需明确决定。

A2 当前只完成本地盘点与证据整理，尚未满足“评审人从同一提交/PR 可复核”的交付条件。下一步是确认上述成果归属和最小提交依赖、独立评审及推送授权；未经授权不替用户批量提交未知成果，不创建 PR、合并或发布。

`C1 = FAIL`、B3 关闭、真实构建/运行/清理准入不变。A3 仍需具体实验范围批准及独立证据；未自动进入 B1 业务数据层开发。

---

## 2026-11-14 / W0-2 收口复核（同一代理，非独立审计）

本节为 W0-2 的执行记录，不推翻上文 2026-11-12 的历史结论。

### A1 代码位置与复核结论

- 两个准备模块已随 PR #3 进入 `main`（提交 `ae13607`，2026-11-12），不再属于未提交成果。
- 本轮重新只读检查 `electron-workspace-protection.mjs` 与 `electron-process-tree-preparation.mjs`：
  - 摘要一致只返回 `MATCHED`，`buildAuthorized`/`executionAuthorized` 恒为 `false`，不接受调用方传入的授权字段。
  - 根身份必须存在且 `pid === rootPid`；后代 PID 唯一、不能复用根或根父 PID、每条父链必须抵达根，断链/循环拒绝。
  - 所有来源标签不提升为独立观测证明，返回的 identity/descendant/processTree 保持 `UNKNOWN`。
- 定向 4 个准备测试文件：**39 项通过**，0 失败/跳过/取消/todo（PR #9 新增 9 项 observation manifest 测试，历史 30 项为当时基线）。
- 结论：未发现新的契约回归；仍**不是独立第三方审计**，不能替代人工验收，也不构成真实 OS 身份/停止证明。

### A2 收口结论

- 128 条固定输入的 `recordsDigest` 重算为 `56c31d9b…b4b3b3`，与 JSON 记录一致。
- 128 条中 **127 条已被 Git 跟踪**；唯一未跟踪项是受保护的 `PAGE_SECURITY.diff`，按既定策略保持原样、不纳入提交。
- `tools/`（DSH 状态徽标插件）创建于该清单之后，不在 A2 的 128 条记录内，继续按“未知文件保留”处理。
- 因此 A2 的核心目标“工作区成果可追溯”已由 PR #3–#9 达成；上文“尚未满足同一提交/PR 可复核”是 2026-11-12 的历史状态。
- 上文“只读复核方式”中的逐字节脚本针对 2026-11-12 的固定输入；当前文件已被后续 PR 合法更新，重跑该脚本失败属预期，不是回归，也不得据此重算摘要冒充旧证据。

### 归属决定（2026-11-14 用户已确认）

1. `PAGE_SECURITY.diff`：保持未跟踪、原样保留，不进入应用提交；如需归档，另建独立证据目录并由用户决定。
2. `tools/dsh-status-badge/**`：保持未跟踪，不纳入应用构建与 ESLint 范围；如需版本化，放独立仓库或独立 PR。
3. A1/A2：用户于 2026-11-14 明确选择“接受内部复核并人工确认”。该确认覆盖本节的复核范围，**不构成独立第三方审计**，也不证明真实 OS 身份或进程停止。
4. `C1 = FAIL`、B3 关闭不变；本节不授权真实生命周期实验。
