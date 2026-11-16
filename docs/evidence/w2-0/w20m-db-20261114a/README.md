# 10 次数据库损坏 fail-closed 矩阵（DatabaseManager，PASS）

**判定：** 数据库层 `PASS`；**不是** Electron 启动、C1 或 A3 验收。
**matrixId：** `w20m-db-mwgcur95`
**参数：** 10 次独立子进程；覆盖 6 种损坏模式，前 4 种各 2 次，`truncated`/`directory` 各 1 次。
**结果：** 10/10 `PASS`；每次均为 `DatabaseError / OPEN_FAILED`，`state=failed`，文件（或目录）未被改写。

## 1. 覆盖的损坏模式

| 模式 | 内容 |
|---|---|
| `text` | 非 SQLite 文本 |
| `zero` | 4096 字节全零 |
| `header` | 仅 SQLite 文件头 + 零填充 |
| `deterministic-random` | 确定性伪随机 4096 字节 |
| `truncated` | 先初始化有效数据库，再截断为约一半 |
| `directory` | 在数据库文件路径放一个目录 |

`text`、`zero`、`header`、`deterministic-random` 各 2 次；`truncated`、`directory` 各 1 次；共 10 次。

## 2. 这证明了什么

- 编译后的生产 `DatabaseManager` 对这些损坏输入在初始化阶段拒绝，不进入 `ready`；
- 每个 case 用独立 Node 进程和独立临时根，未复用前一次连接；
- 拒绝后主数据库文件字节哈希不变；目录 case 仍为目录；
- 固定错误类别 `DatabaseError`/`OPEN_FAILED`，没有把原始异常或路径写入摘要。

## 3. 不能证明什么

- 不是 Electron `Main` 启动生命周期；不覆盖启动时 UI/IPC/窗口行为；
- 不覆盖 Main composition root 或工具执行路径；
- 不证明损坏后的恢复/对账；只证明初始化 fail-closed；
- 未覆盖 WAL/`-shm` 损坏、磁盘满、权限拒绝、普通用户、安装包/asar；
- 不是 C1/A3 通过依据。

## 4. 复现

```text
npm run build:electron
node scripts/isolation/database-corruption-matrix.mjs \
  --repeats=10 --output=docs/evidence/w2-0/w20m-db-20261114a
```

矩阵依赖编译产物 `dist-electron/electron/main/database/database-manager.js`；若不存在，固定报 `DATABASE_MATRIX_BUILD_REQUIRED`。实现为 `scripts/isolation/database-corruption-matrix.mjs`；对应的 10 变体单元测试在 `tests/database/database-corruption.test.ts`（2 项）。

**结论：** 数据库损坏 fail-closed 矩阵已补到 10/10；它是数据库层证据，不是 Electron 生命周期或 C1/A3 验收。