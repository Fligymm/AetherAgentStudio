# Electron Observation Manifest 与 Evidence Binding 审查参考

**状态：** 准备层审查参考；PR #9 review-fix CI 已通过，待人工审查/合并；不代表真实 Electron 生命周期验收。\
**最后更新：** 2026-11-13（Asia/Shanghai）\
**代码位置：**

- `scripts/isolation/electron-observation-manifest.mjs`
- `scripts/isolation/electron-observation-manifest.test.mjs`
- `scripts/isolation/electron-evidence-validation.mjs`
- `scripts/isolation/electron-observation-evidence.mjs`

本文件用于后续开发时快速核对 Observation Manifest 与 Evidence Binding 的组合边界。`C1 = FAIL`、B3 关闭；本文件不授予构建、执行、终止或清理权限。

## 1. 分层职责

### Evidence Binding

`electron-observation-evidence.mjs` 从 supplied process adapter 生成证据 envelope：

- 绑定 runId、输出绑定、可执行文件绑定和 launch description 摘要；
- 记录有界 event journal、stream 摘要和 clock；
- 不证明真实进程树、真实外部停止或来源认证；
- 所有授权字段固定为 `false`。

`electron-evidence-validation.mjs` 是独立 consumer 校验器：

- 重新核对 envelope 结构和摘要；
- 不因 producer 的 `captureComplete` 或 `ended` 标志而跳过 journal 校验；
- 当 `spawn` 存在时，要求两个 stream end 严格晚于 spawn；
- 保留 `runtimeVerification = NOT_VERIFIED`、`processTree = UNKNOWN`、`externalStop = EVIDENCE_INSUFFICIENT`。

### Observation Manifest

`electron-observation-manifest.mjs` 只组合已经验证的 evidence 与 build manifest：

- `createElectronObservationManifest(buildManifest, expectedBinding, envelope)`；
- `verifyElectronObservationManifest(manifest, buildManifest, expectedBinding)`；
- 不启动进程、不读取真实进程树、不写归档、不授予授权。

## 2. Build manifest 的两种合法形状

`aas-isolation-manifest` v2 目前允许两种形状：

| 形状 | `mode` | `buildConfiguration` |
|---|---|---|
| infrastructure-only | `infrastructure-only` | 必须不存在 |
| isolated-build | `isolated-build` | 必须存在 |

共同要求：

- payload 必须精确匹配基础键集合，只有 `buildConfiguration` 可作为可选扩展键；
- 其他额外键一律拒绝；
- `buildConfiguration` 必须是普通对象，能够由 `canonical()` 规范化；
- 不接受 accessor、函数、Symbol、非普通原型、循环、稀疏/异常数组或非数据属性；
- canonical 编码不得超过 1 MiB；
- build manifest 自身仍由 `sha256(canonical(payload))` 绑定；
- `buildConfiguration` 只出现在 build manifest，不复制到 observation manifest。

`buildConfiguration` 被视为不透明、已摘要绑定的数据。本层**不**重新实现
`build-evidence.mjs` 的内部 schema、字段或 `configurationDigest` 校验；下游不得把
Observation Manifest 验证等同于 build configuration 语义验证。

## 3. Observation Manifest 不变量

Observation manifest 的 schema/version 和 payload 键集合保持不变：

```text
schema = aas-electron-observation-manifest/1
runId
buildManifestDigest
binding
evidence
authorization
limitations
```

`evidence` 包含：

```text
integrityDigest
status
classification
scope = SUPPLIED_PROCESS_ADAPTER_ONLY
runtimeVerification = NOT_VERIFIED
processTree = UNKNOWN
externalStop = EVIDENCE_INSUFFICIENT
```

`authorization` 始终为：

```text
executionAuthorized = false
cleanupAuthorized = false
archiveWritten = false
```

`limitations` 明确列出摘要不是来源认证、仅 supplied adapter evidence、无独立进程身份、无后代观测、无原始证据归档、不是真实生命周期验证。

## 4. 校验顺序与安全性

`assertBuildManifest` 的关键顺序：

1. 校验 build manifest 顶层与 integrity 键；
2. 校验算法和 digest 格式；
3. 校验 payload 对象及 `buildConfiguration` 的 own descriptor；
4. 校验 payload 键集合；
5. 若是 accessor/非数据属性，直接拒绝，不读取 getter；
6. 在完整 payload 摘要之前校验 `buildConfiguration` 的 canonical 边界（1 MiB）；
7. 重新计算 build manifest payload 摘要；
8. 在 canonical 校验之后读取 `mode`、`schema`、`version`、`runId`，避免 accessor 被提前调用；
9. 强制 mode 与 `buildConfiguration` 严格对应。

`verifyElectronObservationManifest` 还会：

- 重新计算 observation manifest 的摘要；
- 核对 `runId` 与 expected binding；
- 核对 `buildManifestDigest`；
- 核对 binding 的 canonical 等价性；
- 核对固定 evidence 边界和 false 授权；
- 返回 `true` 仅表示结构、绑定和摘要一致，不表示真实生命周期或来源认证。

## 5. create → verify 约定

合法闭环：

```text
buildManifest
  + expectedBinding
  + validated evidence envelope
  -> createElectronObservationManifest
  -> observation manifest
  -> verifyElectronObservationManifest(observation manifest, buildManifest, expectedBinding)
  -> true
```

以下情况必须拒绝：

- 篡改 observation payload 但未重新 seal；
- 重新 seal 后篡改 runId、binding、buildManifestDigest、evidence、authorization 或 limitations；
- 篡改 buildConfiguration 但未更新 build manifest 摘要；
- 篡改并重新 seal build manifest 后，用旧 observation manifest 验证；
- mode 与 buildConfiguration 不一致；
- 未知 mode、未知 payload 键、非法/超大 buildConfiguration。

注意：若攻击者同时重写 buildConfiguration 并重算 build manifest 摘要，则这是一份不同的 build manifest；`create` 可以生成新 observation manifest，但旧 observation manifest 的 digest 绑定会拒绝新 build manifest。这是现有无密钥摘要绑定的预期边界，不是来源认证。

## 6. 测试入口

```text
node --test scripts/isolation/electron-observation-manifest.test.mjs
node --test scripts/isolation/electron-observation-evidence.test.mjs
npm run test:isolation
npm run lint
git diff --check
```

当前覆盖：

- Observation Manifest：11 项（4 项既有 + 7 项新增）；
- Evidence Binding：17 项；
- 两者合计：28 项；
- 完整 isolation 套件：161 项；
- 正向覆盖 infrastructure-only 和 isolated-build 的 create → verify；
- 负向覆盖篡改、mode 不一致、未知键、非法/超大 configuration 和 getter 不读取。

测试中的 evidence 使用真实 producer 函数和模拟 child/filesystem，不启动 Electron；`buildConfiguration` 使用真实 `buildEvidence()` 输出，但 build manifest 外层仍由测试按 `manifestFor()` 形状封装，不是完整 build finalize 集成测试。

## 7. 审查清单

后续修改本组合时逐项核对：

- [ ] `mode` 与 `buildConfiguration` 严格对应；
- [ ] 额外 payload 键仍被拒绝；
- [ ] `buildConfiguration` 仍在 build manifest 摘要内；
- [ ] 1 MiB 边界在完整 payload 摘要前生效；
- [ ] accessor 不读取 getter；
- [ ] observation manifest schema/version/字段未变；
- [ ] create 输出不含 `buildConfiguration`；
- [ ] create → verify 正向闭环仍存在；
- [ ] 篡改、错 mode、未知键和非法配置仍被拒绝；
- [ ] 授权字段仍全部为 false；
- [ ] 没有把本层结果表述为真实 Electron、C1 或 B3 验收。

## 8. 已知限制

- 摘要仍是无密钥 SHA-256，不具备来源认证能力；这与现有设计一致。
- `buildConfiguration` 内部字段语义未在本层重新验证，由 `build-evidence.mjs` 负责。
- 1 MiB 是拒绝边界；canonical 解析本身仍有既有复杂度限制，但不是完整的资源隔离机制。
- 当前没有生产调用点；Observation Manifest 仍是准备层，不应作为真实生命周期授权。
- 尚未执行真实 Electron、SQLite Smoke、真实进程查询、终止或清理实验。

## 9. 变更记录

### 2026-11-13 / PR #9 审查修正

- 支持 isolated-build manifest 的可选 `buildConfiguration`；
- 强制 mode 与字段一致性；
- 增加 canonical/1 MiB 边界和 accessor 拒绝；
- 将 configuration 边界校验提前到完整 payload 摘要之前；
- 修正非法形状测试，使 canonical 可编码值使用真实摘要到达 `assertBuildConfiguration`；
- 增加 7 项测试，当前 Observation Manifest 共 11 项。