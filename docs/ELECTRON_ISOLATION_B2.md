# Phase 4.5-B2 隔离基础设施最小实现

状态：实现代码已加入，等待人工验收；本文件不是 Electron 运行验证证据。

新增模块位于 `scripts/isolation/`。`build-entry.mjs` 是显式隔离构建入口：
先读取显式工作区基线、校验隔离布局、生成并校验 Manifest，再把经过验证
的 TypeScript/Vite 配置传给执行器。默认 `build:isolation` 命令会实际构建，
因此本阶段只做静态接入和注入执行器测试，不运行该命令。

隔离根必须是仓库外的新路径；其直接子目录固定分离为 renderer、main、
preload、profile、userData、sessionData、database、logs、rawEvidence、
reports 和 buildCache。输出与运行数据均不得重叠，数据库文件及 WAL/SHM
路径固定在 database 目录。已有根目录、未知文件、项目默认输出目录、路径
穿越、链接/联接、目录重叠和工作区基线变化均失败关闭。

构建适配器返回 TypeScript 和 Vite 的受限配置，但不执行编译或 Vite；
`emptyOutDir` 被固定为 false，缓存目录也在隔离根内。编排入口已接入，
但真实构建结果、输出哈希绑定、Electron Main Harness、进程树终止证明和
清理所有权仍未验证或未实现。

Manifest 使用固定键排序的 JSON 序列化和 SHA-256 完整性摘要，只记录明确选定
的输入文件；它不是完整工作区快照、不是全部运行时依赖绑定，也不是进程树
终止证明。Manifest 不接受密钥、令牌或任意敏感输入。

Windows 重解析点检查仅支持可验证的本地 NTFS；Node 原生 realpath/lstat 和
只读 PowerShell 祖先检查任一失败即拒绝。短文件名别名也拒绝，调用方应提供
规范的长路径。UNC、非 NTFS 卷均拒绝。F2 使用独占 mkdir 申领新根目录，
但不声称提供跨进程文件系统竞态安全。

## B2-F1 历史记录

以下调用链和 14 项测试是 F1 历史记录，不是 F2 当前实现或本轮测试结果。
当前行为以文末 F2 章节为准。

独立命令为 `npm run build:isolation -- --config=<absolute-run-config.json>`。
该命令会在全部前置检查通过后实际构建，本轮禁止运行且未运行。
没有 pre/post npm 生命周期脚本；不调用普通 build、build:electron、dev、
Electron 或 Smoke。普通开发构建保持原行为，不能作为隔离构建证据。

运行 JSON 必须显式提供 schema `aas-isolated-build/1`、mode `production`、
仓库外绝对 root、runId、exclusiveParent:true 和 baseline。
baseline 是人工确认的完整 `workspaceSnapshot(repository, ['PAGE_SECURITY.diff'])`
结果；入口不会自动把当前工作区认定为批准基线，也不生成配置文件。
exclusiveParent 是外部调用方的前提声明，不是本模块取得文件系统锁的证明。
缺少或不匹配时拒绝，不得为了运行而伪造该声明。

调用顺序：

1. package.json -> build-entry.mjs -> readIsolationOptions / validateOptions。
2. runIsolationBuild -> prepareIsolationBuild -> layout -> preflight。
3. buildConfigurations 读取 tsconfig.electron.json；解析后覆盖 outDir/rootDir，
   禁用 incremental/composite/declaration 等附加写出，列出 Main 预期文件。
4. assertConfigurationPaths -> configurationBinding -> makeManifest /
   verifyManifest。Manifest 绑定解析后的 TS 选项及传入 Vite 的覆盖配置。
5. initializeRun 是首个目录写入点，内部再次预检；Manifest 用 wx 写入。
6. assertBuildReady / verifyPrepared 检查输入、配置、Manifest 和空输出目录。
7. executeIsolationBuild 动态导入编译器；Vite resolveConfig 检查两套最终
   配置后，TS createProgram(fileNames, options, guardedHost).emit()。
   不通过 tsc 子进程重新读取默认配置；host 限制预期输出及拒绝覆盖。
8. vite.build(renderer/preload inline config + guard)，保留原 configFile 中的
   React、CSP、Preload external 和 CJS 行为。configResolved/outputOptions/
   generateBundle guard 拒绝输出目录、清理和产物路径越界。

配置加载和插件本身属于可信可执行代码；guard 不是插件沙箱，不能阻止恶意
插件自行 fs 写入。Vite 最终解析配置含函数和闭包，本轮没有将其完整序列化；
Manifest 不代表完整 resolved config、环境变量或依赖树绑定。
实际配置加载、hook 顺序、公共资源复制及最终文件写入均 NOT VERIFIED。
任何失败保留当前目录，不清理；中途失败仍可能留下无状态标记的部分目录。

本轮执行：build-entry.test.mjs 的 14 项纯回调单元测试通过；限定 ESLint、
四个模块语法检查通过。未重跑历史 22 项文件系统测试，历史结果不作本轮证据。
测试不导入真实 TypeScript/Vite、不创建 fixture，证明的是控制流和参数传递。

F1 接入待人工审查；F2 的 run marker、目录生命周期、完整配置绑定仍待补强。
B3、真实隔离构建及所有 Electron/数据库/Runtime/Tool IPC 均未获准。
C1 = FAIL。

## B2-F2 当前实现（等待独立人工验收）

### 已实现

- `run-lifecycle.mjs`：独占非递归 mkdir 申领；wx 创建 `.aas-owner.json`，
  记录 runId、随机 token、规范根路径；进程内 context 保存根目录 dev/ino/
  birthtimeNs。每次关键写入前后复核 lstat、realpath、Windows 属性和 owner。
  `exclusiveParent` 仅为兼容的可选布尔值，不作为所有权证据。
- 状态为 initializing -> ready -> building -> completed；非终态均可进入
  failed，两个终态不可重用。缺失、损坏、runId 或 Manifest 摘要不符即拒绝。
  历史目录不恢复、不接管；每次运行必须使用新根目录。
- 状态事件采用确定性 JSON、序号及前一事件摘要。先 wx 写 pending 并 fsync，
  再 hard link 发布 json（不替换已有目标），保留两个名字作为证据。
  不使用可能覆盖目标的 rename；不支持硬链接的文件系统失败关闭。
  未证明断电后的目录项持久性，也不防止有权限的外部进程改写文件。
- Manifest wx 写入，不覆盖旧证据。初始化失败尝试追加 failed；owner/状态
  不可信或无法安全写入时只返回固定原因，不向不可信目录写错误信息。
  根目录创建后、owner/首个事件完成前失败可能留下部分现场；返回
  CLAIM_INCOMPLETE/UNSAFE_OR_UNWRITABLE 原因，绝不自动删除或复用。
- `build-evidence.mjs`：schema v2，绑定入口、生产模式、允许输出范围、
  实际 TS fileNames/options、Vite inline 配置及同一 builder environment 的
  resolved 配置。`createBuilder(inline, true)` 的实例保存在 session 中，
  后续执行该实例的 build(environment)，不另行加载一套配置。
- resolved 投影包含 build、plugins、resolve、css、资源、worker、实验选项等；
  对象键排序，字符串/键名/函数源码使用 SHA-256，数组记录长度、循环记录引用，
  拒绝访问器、符号键和不支持的对象类型。不是简单移除插件字段。
- 工具链记录 Node、TS/Vite/Electron 可解析包版本及包 JSON 摘要；
  npm 仅在 user-agent 可用时记录并标为未认证来源，否则 missing。
  package/lock、隔离入口及关键模块、Vite/TS 配置记录大小和 SHA-256。
  TS/Vite 必需，加载版本与绑定版本不符拒绝；Electron 缺失显式记录。
- 环境只记录声明的 NODE_ENV 和三个已知密钥变量的存在性，不记录值。
  VITE_*、NODE_OPTIONS 或非 production NODE_ENV 拒绝；插件仍可读取其他
  环境，因此不能声称绑定了所有影响因素。不输出完整环境或原始错误消息。
- workspaceSnapshot 对 Git tracked 及 `ls-files --others --exclude-standard -z`
  的每个文件记录规范相对路径、type、大小、SHA-256，并做读取前后元数据复核；
  禁止越界、链接及重解析路径。4096 文件、单文件 16 MiB 有界限制。
  ignored 文件明确不扫描、不保护；生成目录仅在 Git 忽略策略下排除，
  tracked 文件不因目录名称被跳过。隔离输出位于仓库外。
- 构建前、组件间及完成前复核工作区、选定输入、配置、环境和工具包元数据。
  变化导致 failed，不重写 Manifest 掩盖变化。
- F3 增加 `classifyRunScene()` 只读残留分类：缺失/无效 owner、缺失/损坏/
  不完整状态、非终态和终态证据分别报告；分类结果包含证据、未知事实和
  `retain-no-adopt-no-cleanup` 处置建议。它不读取或推断进程存活，不自动
  接管、改写状态或清理目录。路径不可验证时直接归为 unsafe 并保留现场。
- F3 增加 `outputInventory()` 与 `compareOutputInventory()` 纯只读逻辑，
  对输出目录递归记录规范相对路径、类型、大小和 SHA-256，拒绝链接和未知
  文件类型，可比较构建前后的新增、删除和内容变化。它不证明目录之外没有
  插件副作用；真实构建仍必须由外层检查项目默认输出目录和完整工作区摘要。
- F3-R1 为清单比较增加严格输入校验：记录必须是当前文件记录 schema，
  路径必须是规范化的 POSIX 相对路径且唯一，type 必须为 `file`，size 必须
  是非负安全整数，SHA-256 必须为 64 位小写十六进制；非法、重复或歧义
  输入直接拒绝。清单不记录目录节点，因此目录/文件类型变化仍表现为删除
  加新增，未引入 `typeChanged`。
  路径还必须符合现有 Windows 严格词法规则，大小写别名按冲突拒绝；
  不支持的访问器、稀疏数组和额外结构通过复用 canonical 数据校验拒绝。
  两份清单比较也使用同一小写路径 key，因此 Windows 语义下仅大小写变化
  不会被误报为删除加新增，而作为 `changed` 保留拼写变化；生成路径保留原样，
  校验和比较共用 key。本机制不承诺区分大小写文件系统的原生语义，大小写冲突
  在所有宿主上保守拒绝；仍只比较已纳入记录，不证明两份清单属于同一根目录。
- FIX2 对 owner marker 复用当前生成 schema：严格要求恰好
  `schema/root/runId/token` 四个字段、`schema === aas-run-owner/1`、合法 runId
  和非空 token。缺失字段、错误类型、错误 schema 或 JSON 损坏均报告
  `owner-marker-invalid` 并归入保守分类；root 还必须是规范绝对路径且与当前
  现场根路径一致。分类器和 assertOwned 共用校验；I/O 读取失败仍区分为
  `owner-marker-unreadable`；marker 存在但不是普通文件报告
  `owner-marker-not-file`，并归入 `corrupt-or-incomplete`。这些分类均不允许
  接管或安全复用，分类过程不修改现场。token 当前仅要求非空字符串，生成端使用
  `randomUUID()`，不能据此宣称完成来源认证。

### 静态推断与未验证

`outputInventory()` 是对目录的非原子观察，不绑定两个清单的根目录身份；
遍历期间替换可能使结果不代表单一时刻，比较只覆盖实际纳入的已验证记录。
新增 R1 测试覆盖非法清单、重复/非规范路径和主要残留分类分支，但不构成
真实 Windows 或构建验证。
R1 本轮全 F2 首跑 31 项，30 通过、1 失败（新增测试误期望合法 initializing
为不确定状态）；按状态机修正期望后，分类/清单定向 6 项通过，最终清单代码
再测 2 项通过，均退出 0。未在最终版本重跑全套 F2。权限拒绝等中途 I/O
失败、特殊文件读取失败仍无针对性执行证据；路径非目录测试不证明这些行为。
FIX2 使用测试本身的 t.mock.method 同步注入指定 fixture 根目录的 readdirSync
EIO，finally 恢复，验证原始错误向上传播而不是返回成功分类，并逐字节核对现场。
未重构生产依赖注入接口；这不是 ACL/文件占用/持久性实验。
FIX2 首次定向测试 6 项中 5 通过、1 失败（仅大小写变化的 changed 期望遗漏
路径拼写本身的变化），修正为 added/removed 为空、changed 为 1，保留记录。
最终代码定向 8/8 通过（约 54.4 秒），入口控制流 14/14 通过（约 0.07 秒），
均退出 0；三个 mjs 语法检查、限定 ESLint、git diff --check 退出 0。
完整 F2 文件包含真实 junction 创建，不符合 FIX2 本轮实验限制，未重跑完整文件。

同一 builder 复用依据当前安装 Vite 的 API 实现静态阅读；本轮不调用真实
createBuilder、配置加载或 build。真实 resolved 对象能否全部规范化、hook 顺序、
公共资源复制和实际产物均 NOT VERIFIED；不兼容对象应失败，不弱化绑定。
插件及配置是可信可执行代码，guard 不是沙箱。

闭包捕获、native 实现、node_modules 内容、外部工具、OS/文件系统行为未绑定；
包 JSON 哈希不是包内容证明，SHA-256 不是可信签名。快照不是文件系统锁，
前后复核发现不了所有检查后替换或短暂修改。mkdir/硬链接不消除 TOCTOU；
外部写者可在路径检查和实际写入之间替换组件，因此禁止在不可信共享父目录
中执行；跨进程攻击安全、不同卷、短路径及所有重解析类型仍未充分验证。
marker 不是进程树管理或终止证明。没有输出内容验收或 Electron 运行证据。

### 本轮测试边界与准入

独立测试使用新建的项目外 fixture，全部保留，不清理历史目录。假编译器、
假 Vite 会话验证状态与前后复核控制流，不是真实构建证据；注入 Git inventory
测试实际文件哈希，既有 infrastructure 测试另使用只读真实 Git inventory。
Windows junction 断言使用真实文件系统；UNC 测试只验证语法拒绝，不访问网络。
同进程 Promise 申领冲突不等于真实跨进程并发验证。
本轮 `node --test scripts/isolation/build-entry.test.mjs scripts/isolation/f2.test.mjs`
最终 40/40 通过；`node --test scripts/isolation/infrastructure.test.mjs` 22/22
通过，均退出 0。首轮合并测试 35 项中 12 项失败，原因是目录 birthtimeMs
小数不符合规范序列化；改用 bigint birthtimeNs 字符串并增加断言后复测。
全部 8 个 mjs 语法检查、7 个相关文件限定 ESLint、git diff --check 退出 0。
没有执行类型 emit、真实构建或 Electron。F1/B2 历史结果未计入本轮。

F2/F3 实现仍待独立审查；B3 暂不准入。真实隔离构建、Electron Main Harness、
所有 Smoke、数据库、生产 Runtime 和 Tool IPC 均未准入。本轮未运行这些操作。
后续须先独立审查、确认父目录信任与残余竞态控制，再明确批准下一阶段。
C1 = FAIL。

### B2-F3-R1-FIX3 本轮记录

本轮将 `owner-marker-not-file` 纳入无效 marker 的分类条件，目标分类为
`corrupt-or-incomplete`；分类仍返回 `retain-no-adopt-no-cleanup`，不改写现场。
新增目录形式 marker 的隔离回归测试，核对根目录子项、marker 目录类型及文件内容、
state 文件内容和分类前后目录结构。`changed` 仍不区分内容变化与路径拼写变化，
仅大小写路径拼写变化仍保留为 `changed`。

FIX3 历史用户报告：`.mjs` 语法检查、限定 ESLint 和 `git diff --check` 通过，
不计入 FIX4 本轮结果。定向命令
`node --test scripts/isolation/f2.test.mjs --test-name-pattern="non-file owner marker"`
超过 60 秒无测试结果后通过 Ctrl+C 中止，终端记录退出码 1；没有可计入的通过统计，
也没有可确认的失败、跳过、取消或未完成用例计数，不能写成测试通过。
FIX3 未运行完整 F2、任何 build/Vite build、Electron、数据库 Smoke 或真实 Windows
ACL/持久性等专项实验；定向调用曾创建并保留临时 fixture，不等于完全未访问文件系统。

FIX3-AUDIT 为只读审查，没有运行测试；结论为 PARTIAL，并指出后续独立验证命令
退出码为 1，不能计为通过。该命令完整文本未归档到本文件，故此处不补造可复现命令；
无测试通过统计。FIX3 未新增 `owner-marker-unreadable` 专项测试；当时以缺少独立
读取注入接口为理由不成立：现有 `t.mock.method` 可对精确 marker 路径的
`fs.readFileSync` 注入 EIO，无需重构生产代码。

FIX2 写前基线核验晚于首批编辑的历史流程偏差如实保留，未被本轮消除；本轮仅新增
独立的开始与结束保护核验。TOCTOU、跨进程竞争、非原子遍历、根目录来源绑定、
真实 Windows 行为及目录外副作用限制仍然存在。FIX3 完成后仅建议进入独立只读复核，
不构成 B2 总体验收，C1 = FAIL 和 B3 关闭状态保持不变。

### B2-F3-R1-FIX4 变更与验证边界

仅修改 `f2.test.mjs` 和本文档，不修改生产代码。目录型 marker 用例复用 fixture 的
`claimRun()`，先用 `readRunState()` 确认 initializing；生产 `publish()` 生成
`aas-run-state/1` 记录（runId/token 绑定 owner、sequence 为 0、previous 与
manifestDigest 为 null、state 为 initializing），canonical JSON 加换行通过
pending 写入并硬链接发布 json，两份内容相同。仅在本轮新 fixture 内将原 owner
改名保留，再创建目录型 marker；json/pending 均原样保留并逐字节复核。
分类器在 marker 未获确认时不调用 `readRunState()`，测试仍保留完整有效初始化配对，
不使用未定义的 state 值。

新增 unreadable 用例先验证合法 owner 和初始化状态，再对与生产代码相同的
`node:fs` 默认导入对象使用 `t.mock.method`。仅精确 fixture marker 路径抛出
带 `code: 'EIO'` 的错误，其他调用原样转发；断言实际注入一次、分类为
`corrupt-or-incomplete`、证据为 `owner-marker-unreadable`，不是 missing/invalid/
not-file。断言所有权未证实、state/runId 为 null、原进程状态未知且建议禁止接管、
清理与复用。finally 恢复 mock，再验证 owner 和全部根目录子项类型及字节内容未变。
这些检查仅覆盖返回契约与 fixture 内容，不是所有写入系统调用的拦截或真实 ACL 实验。

FIX4 本轮实际执行（2026-11-07，Node v24.18.0）：

- 定向子命令：`node --test --test-name-pattern="^(non-file owner marker is corrupt and remains read-only|injected owner marker read EIO remains unreadable and read-only)$" scripts/isolation/f2.test.mjs`。
  由下方完整包装命令执行，180000 ms 上限；退出码 0，2 项测试、2 通过、0 失败、
  0 skipped、0 cancelled、0 todo，无超时、中止或未完成用例。
  测试器耗时 9260.1542 ms，包装命令测得 9310 ms。
  两项用例分别耗时 3890.5453 ms、5306.8271 ms。
- `node --check scripts/isolation/f2.test.mjs`：退出码 0，136 ms；非测试，测试数量不适用。
- `node node_modules/eslint/bin/eslint.js scripts/isolation/f2.test.mjs`：
  退出码 0，2026 ms；非测试，测试数量不适用，不使用 fix/cache，不调用 npm 生命周期。
- `git --no-optional-locks diff --check`：退出码 0，108 ms；非测试。
  输出只有既有 tracked 文件的 LF/CRLF 提示，不代表修改了换行。
  目标两文件为 untracked，该命令不检查其正文，须结合直接内容审查与单独空白检查。

完整测试包装命令（内存捕获输出，不写结果文件）：

```powershell
node --input-type=commonjs -e 'const {spawnSync}=require("node:child_process"); const args=["--test","--test-name-pattern=^(non-file owner marker is corrupt and remains read-only|injected owner marker read EIO remains unreadable and read-only)$","scripts/isolation/f2.test.mjs"]; const start=Date.now(); const r=spawnSync(process.execPath,args,{encoding:"utf8",timeout:180000,windowsHide:true}); process.stdout.write(r.stdout||""); process.stderr.write(r.stderr||""); console.log(JSON.stringify({command:["node",...args],exitCode:r.status,signal:r.signal,error:r.error?.code||null,elapsedMs:Date.now()-start})); process.exit(r.status??124);'
```

副作用限定为创建并保留本次全新项目外 fixture：
`C:\Users\Administrator\AppData\Local\Temp\aas-f2-d3d675b7-894e-4d19-a280-7efb630fac94`。
初始化使用生产 helper 的普通文件和硬链接操作，不执行 junction 用例，不清理。
结果证明两条具体错误路径的返回契约及分类前后 fixture 内容一致，
不证明真实 I/O 故障、Windows ACL/占用、目录外无副作用或竞态安全。

完整 F2、junction 用例、
真实隔离构建、Electron、数据库 Smoke、B3、生产 Runtime/Tool IPC、
多进程、Windows ACL、崩溃恢复及持久性实验均为 NOT RUN。
fixture 使用全新随机项目外目录，执行后保留，不清理已有目录或历史 fixture。
token/UUID 非来源认证、changed 混合语义、FIX2 历史流程偏差及 TOCTOU 等边界不变。
