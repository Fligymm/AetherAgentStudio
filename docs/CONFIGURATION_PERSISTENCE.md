触及范围：B1-3 模型配置与设置持久化，以及 B1-4 有界模型列表；B1-4 待人工审查。

## B1-8 受限模型删除

新增 Main-only `deleteModel({ id, expectedVersion })`，仅允许删除版本匹配、无凭据绑定且无当前/历史 Agent 引用的配置，事务内检查和条件删除，无强制或级联删除。8 项新增测试，完整 25 文件 / 608 项通过，两套类型检查及 Lint 通过，待人工审查。未接入生产调用，未删除真实用户数据。授权要求、凭据与数据保留边界见 [安全删除契约](SAFE_MODEL_DELETION.md)。以下无删除描述保留为 B1-3/4 的历史切片记录。

## B1-4 模型列表

2026-11-12：补充 Main-only `listModels({ limit, afterId? })`，严格校验整数 limit（1–100）与 UUID 游标。按不可变 ID 升序进行 keyset 分页，多取一条判断后续页，返回 `{ items, nextAfterId? }`；最后一页不返回游标，空库返回空数组。Service 对每条记录作公开投影，不返回凭据引用；B2-6 起公开投影只额外包含布尔 `credentialBound`。已返回页内任一记录损坏时整页失败，不返回部分数据。

此接口不提供跨请求快照、总数、名称排序或搜索；分页期间新插入且 ID 不大于游标的记录需从第一页重新读取才能看到。游标是位置，不是授权凭证，不要求对应记录仍存在。没有新增迁移、删除操作、IPC、UI 或应用启动装配。

本轮实际验证：`npm run test:unit` 22 文件 / 571 项通过（新增 4 项，覆盖空页与参数、排序/凭据脱敏、元数据更新后的续页、损坏/关闭数据库）；`npm run typecheck`、`npx tsc -p tsconfig.electron.json --noEmit`、`npm run lint` 均退出 0。测试仅写新建外部临时数据库并保留现场；没有运行生产构建、完整 Node 隔离、Electron Smoke 或用户数据库迁移。未提交、推送或创建 PR。

## B1-3 记录

- v4 增量迁移已加入 DatabaseManager 的迁移列表；v1-v3 内容及 checksum 不变。下次真实应用启动会尝试该迁移，本轮没有启动应用或操作真实用户数据库。
- ConfigurationRepository 仅在 Main 内使用参数化 SQL、事务及带版本条件的更新；ConfigurationService 管理 UUID、UTC 时间和公开返回投影。没有注册 IPC 或装配到应用启动流程。
- 设置需显式初始化，重复初始化不重置偏好；读取不存在的设置返回 NOT_FOUND。
- B1-3 模型支持创建、按 ID 读取和更新；B1-4 补充上述列表。尚无删除、复制或 Agent 持久化，不称为完整 CRUD。
- Service 不接受凭据引用。内部 Repository 创建记录可携带引用，仅供未来可信凭据组合层；并不验证引用所有权，不可作为用户入口。通用更新不得附加或替换引用；provider/baseUrl/modelName 任一变化会清除绑定，但不删除受保护存储中的密钥。
- expectedVersion 条件更新拒绝旧版本；时间倒退拒绝写入。所有数据库错误统一映射 DATABASE_ERROR，无内存回退；Service 不返回 SQL、路径、Zod 详情或原始异常。
- Service 是可信 Main 内部接口，不是 hostile live-object/IPC 安全边界；未来 IPC 仍需有界输入预检、sender 授权与配额。
- SQL CHECK 是结构约束，业务 Schema 仍由 Repository 验证；对篡改数据读取失败关闭，不将非法布尔值自动修复。

验证：最终 npm run test:unit 退出 0，22 文件/567 项通过；新增迁移/持久化测试 19 项。两套无输出类型检查与 Lint 通过。首轮 2 项审计测试因最新 user_version 仍预期 3 而失败，更新至 4 后全通过，原 v2/v3 冲突回滚断言保留。

测试仅使用内存或新建外部临时数据库，新套件保留现场并关闭连接；不是实际 Electron 重启证明。未运行完整 Node 隔离、生产构建或 Electron Smoke；Smoke 仅同步 v4 预期，未执行。

后续：复核并组织 B1 契约/数据层成果，再明确策略引用与 Agent 历史原子写入，补模型列表/安全删除。IPC/UI、凭据服务、真实连接和发布仍另行准入。本轮未提交、推送或创建 PR；C1 FAIL、B3 关闭不变。
