# DataVoice 数说 · 技术设计文档（唯一技术事实源）

> 本文是数据模型、工具契约、面板动作、Hook 与前端交互的**唯一技术事实源**。`README.md` 面向使用者做快速上手，`docs/DETAIL.zh.md` 与 `docs/DETAIL.md` 仅作市场产品文案，均不重复本文字段级规范。版本对应 `0.4.0`。

## 1. 术语与层级职责

| 概念 | 代码 / 存储标识 | 职责与不变量 |
|---|---|---|
| **数据源档案**（源级，Source Profile） | `scope: 'source'`，`tableId` 为空 | 库/数据集整体的一句话定位、适用/不适用场景、检索关键词与跨表通用规则；**无数据粒度 `grain`**（后端 `buildProposal` 与 `approveProfileChange` 对 `scope === 'source'` 强制删除 `grain`，面板源表单也不提供该字段） |
| **数据档案**（表级，Table Profile） | `scope: 'table'`，带 `tableId` | 单表的一句话说明、数据粒度 `grain`（可选）、适用/不适用场景、关键词、表级规则与字段快照 `schemaSnapshot` |
| **统一规则数组 `rules`** | `RuleEntry[]` | 不按固定桶切分；`kind` 为自由字符串（≤24 字，trim 后非空，默认「业务规则」），推荐类型常量 `SUGGESTED_RULE_KINDS` |
| **待确认提案 `pending`** | `PendingProposal[]` | 未经用户批准/对话确认前不生效、不占正式 `rules_id` 编号；`datavoice_read_profile` 返回时每项标注 `status: '待审批未生效'` |
| **`origin` 来源字段** | `'engineer' \| 'business'`（默认 `'business'`） | 保留在持久化数据与工具入参中（非法值在规则正文校验时报错；概述更新忽略并回退 `business`）。**前端不提供 origin 选择器、不渲染来源标签**，新增规则默认 `business`、编辑保留原值 |

### 单表源共用与多表源导航（不重复维护两份概述）

- **判定与展示**：前端在源档案页检查 `index.tables` 中属于该源的表数量：恰好 1 张时直接渲染该表的表级档案组件并标「仅 1 张表 · 共用表档案」，源级历史配置折叠在「源级补充说明」内仍可编辑且规则同时生效；超过 1 张时渲染源级档案 + 「库内各表用途导航」卡（实时读取 `index.tables[].profile.overview.summary` 展示，点击表名跳转该表档案，源档案不存第二份表用途文本）。
- **AI 侧**：`datavoice_read_profile({ sourceId })`（不传 `tableId`/`tableIds`）在 `store.listTableProfiles` 里该源恰好只有 1 份表档案时，返回 `single_table_profile`（`tableId`、`overview`、`rules`、`columns`）与 `source_rules`，其中有效概述优先取 `overview_status === 'ready'` 且非空的源级概述，否则用表概述。

### 1.2 预置模拟数据源一次性 seed 契约（builtin-samples.ts）

- **触发与防重**：`apply` 启动 1.2 秒后在脱离 ALS 上下文的异步任务中调用 `ensureBuiltinSamplesSeeded(store, dataDir, tenant)`（有 `disposed` 保护）。先检查 `<dataDir>/builtin-samples/seed-v1.json`：存在即直接返回 `{ seeded: false }`，**绝不重新注册被用户删除的预置源、绝不覆盖被修改的规则与概述**；不存在则执行首次 seed 并写入该 marker。
- **文件与注册**：用固定种子 PRNG（电商种子 20261201、SaaS 种子 20261202）确定性生成 CSV（写入前检查文件不存在，不覆盖同名文件）到 `<dataDir>/builtin-samples/ecommerce/` 与 `.../saas/`；经 `store.addSource` 注册固定 id `builtin-ecommerce`、`builtin-saas`（`kind: 'local'`，`params.rootPath` 指向对应文件夹，带 `tags`；若同 id 已存在则跳过注册）。
- **预写档案**：调用 `refreshTableProfile` 建立真实字段快照后，统一走 `store.approveRule(direct)` 官方串行写与规则校验写入源级/表级 `update_overview`（自动置 `ready`、源级剥粒度、表级带 `grain`）及每条 `add_rule` 正式规则（`rules_id` 从 1 连续发号、无 `pending`）。仅在目标档案尚无正式规则时写入。
- **表隔离**：电商源含 `orders / customers / sku_products / refunds / transactions / logistics`（共 1270 行）；SaaS 源含 `accounts / feature_adoption / support_tickets / releases / incidents`（共 684 行），两源表名集合完全不相交（有单测强制断言）。

## 2. 模块地图

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 插件入口（`inject` 与 `Config`）、工具与 Skill 注册、`agent/pre-step` 引用展开（幂等防重复）、`tools/result` 与 `agent/turn-stopping` 回溯钩子、volatile 配置指令分发、`handleProfileAction` |
| `src/profile.ts` | 数据模型类型与校验（`DataProfile` / `RuleEntry` / `ProfileOverview` / `PendingProposal`）、`buildProposal`、`approveProfileChange`、`buildOverviewCatalog` Top-K 检索、`normalizeLoadedProfile` 旧格式兼容 |
| `src/store.ts` | `DataVoiceStore`：全局串行写链、JSON 原子写（临时文件 + rename）、源注册表读写、`profile.md` 一次性迁移、提案/审批/删除/概述与 `excludedTables` 写入方法 |
| `src/tools.ts` | 10 个 AI 工具中的档案/源管理 9 个定义与执行（查数工具在 `query-tool.ts`），懒建档 `ensureProfile`、`probeSourceTables` / `refreshSourceTables` 与 `registerDataVoiceTools` |
| `src/query-tool.ts` | `datavoice_query`：样本拉取、原生只读 SQL 下推与内存 SQLite 样本计算；通过 `rule-context.ts` 在返回中附带本次涉及表正式规则 |
| `src/rule-context.ts` | 渐进式规则披露：从 SQL `FROM`/`JOIN` 与 `tableId`/`tables` 解析本次涉及表（排除 CTE/字面量），只读本地档案提取已批准 `rules`（含 `cases` 与精简 `sql`）按预算渲染为精简文本 |
| `src/profile-parse.ts` | `parseTextIntoProfileProposals`：调用宿主当前默认模型把粘贴资料解析为概述/规则提案（含 `overviewOnly` 仅概述模式），只写 `pending` |
| `src/builtin-samples.ts` | `ensureBuiltinSamplesSeeded`：首次启动用固定种子生成两个 CSV 文件夹、注册两个预置 `local` 源并预写已生效概述与规则（一次性 marker 保护） |
| `src/profile-skills.ts` | 两个原生 Skill 的正文与元数据：`datavoice-table-matching`、`datavoice-rules-archive` |
| `src/trace-backtrack.ts` | `TraceTracker` 内存轨迹状态机 + `evaluateBacktrackAtTurnEnd` 回合末回溯门禁、LLM 裁判与 `backtrack-audit.jsonl` 审计 |
| `src/ref-context.ts` | `<data_source>` 标签解析、纯手打 `@源.表` 识别、`buildDataSourceContextText`（注入档案规则 + 精简样本）与 `expandDataSourceInMessages` |
| `src/snapshot.ts` | `buildIndexSnapshot` / `writeIndexSnapshots`：写客户端展示快照 `index.json` |
| `src/adapters/*` | 10 类数据源适配器（`contract.ts` 统一接口、`local.ts`、`remote-links.ts` 等） |
| `src/credential-controller.ts`、`src/feishu-setup.ts`、`src/db-discovery.ts` 等 | 凭据设置页动作（`credAction`）、飞书引导（`fsAction`）、本地数据库候选发现 |
| `client-src/client.js` | 侧边栏全部 React UI（数据源浏览/添加、数据档案查看与编辑、`QuerySessionModal`、统一设置弹窗），经 `scripts/build-client.mjs` 构建为 `lib/client.js` |
| `src/internal.ts` | 测试与内部工具共享导出聚合（构建为 `lib/internal.mjs`） |

## 3. 数据模型与存储契约

### 3.1 `DataProfile`（落盘 `profile.json` / `source-profile.json`）

- `schemaVersion`、`scope`（`'source'` / `'table'`）、`source_id`、`table_name?`、`display_name?`、`source_kind`、`tenant`；
- `overview`：`{ summary, when_to_use, when_not_to_use?, grain?, keywords: string[] }`（源级 `grain` 落盘前强制剥离）；`overview_status`：`'draft'`（草稿待完善）或 `'ready'`（已生效）；
- `rules: RuleEntry[]`；`pending: PendingProposal[]`；`tags: string[]`；`schemaSnapshot?`（列结构、样本、探查时间等）；`updatedAt` / `createdAt`。

### 3.2 `RuleEntry`

| 字段 | 类型与约束 |
|---|---|
| `rules_id` | 正整数，单份档案内跨所有 `kind` 统一递增，批准时按当前正式规则 `max(rules_id)+1` 现场分配 |
| `rules_name` | 字符串，1~60 字（trim 后非空） |
| `kind` | 自定义类型标签，trim 后 1~24 字，缺省 `'业务规则'`；推荐 `SUGGESTED_RULE_KINDS` = `['业务规则', '计算公式', '枚举场景', '反问规则', '连表规则', '示例 SQL']` |
| `content` | 字符串，1~4000 字（trim 后非空） |
| `origin` | `'engineer'` 或 `'business'`，缺省 `'business'`（见 §1 说明） |
| `sql?` | 可选；只要填写就经 `assertReadOnlySql` 只读校验，且必须包含 `WHERE` / `GROUP BY` / `JOIN` 之一。**`kind === '示例 SQL'` 时强制必填** |
| `cases?` | 可选 `[{ scene: string, values: string[] }]`（最多 20 组，`values` 非空去重）。**`kind === '枚举场景'` 时强制非空**；其它 `kind` 若传入同样保留，不强制裁剪 |

### 3.3 `PendingProposal`

包含 `pending_id`（`p_` + 10 位 hex）、`action`（`'add_rule'` / `'update_rule'` / `'update_overview'`）、`origin`、`rationale`、`proposedAt`；规则提案携带 `rules_name`、`kind`、`content` 及可选 `sql`/`cases`，`update_rule` 另带 `target_id`（原 `rules_id`）；概述提案携带部分字段 `overview`（只含本次要修改的键）。`bucket` 为旧数据可选兼容字段（见附录 §9）。

### 3.4 存储位置、原子写与快照

- 目录根：`dataDir` 配置非空则用之，否则 `~/.datavoice`。表档案路径 `workspaces/<tenant>/sources/<sourceId>/tables/<tableId>/profile.json`，源档案 `workspaces/<tenant>/sources/<sourceId>/source-profile.json`。
- 所有写操作进入 `DataVoiceStore` 的全局串行 Promise 链；写文件使用临时文件 + `rename` 原子替换。首次读取旧表级 `profile.md` 时一次性迁移为 `profile.json`（迁移后只读写 JSON）。
- 展示快照 `index.json` **只写数据目录 `dataDir/index.json` 一个文件**，**绝不往用户工作区目录写 `.datavoice/index.json`**（避免污染 git 工作区及触发宿主「已编辑文件」提示；测试传入临时 `dataDir` 时也绝不触碰用户真实 home 目录）。前端经 `configForms.get("data-voice").getSnapshot().value.dataDir` 同步读取配置定位路径（未配置时默认 `~/.datavoice/index.json`），通过 `workspaceFiles.read(sessionId, absPath)` 单请求读取。快照为紧凑单行 JSON；写入用临时文件 + `rename` 原子替换，且比较时忽略 `generatedAt` 与草稿 `updatedAt`，业务内容未变化不重写。另外插件 `inject` 仅声明核心依赖 `["tools", "workspaceRegistry", "configEditor"]`，`llm` / `agentDefaultModel` 按需 `ctx.get` 读取——宿主未提供模型服务时核心查数与档案功能照常可用，切换模型也不会连带重载插件。快照携带 `sources`（含脱敏 `params`、`tags` 与源级 `profile`）、`tables`（含 `profile`）、`dbCandidates`、`profileNotice`、`discoveredTables`、`queryTemplate`、`workspaceDirBrowse` 等。

## 4. 三分类过滤与审批状态机

### 4.1 三分类 `category_check`

AI 调用 `datavoice_rule_propose` 必须传 `category_check` 与 `rationale`（长度 ≥10 字；`skipCategoryCheck` 的内部直写路径只要求非空 ≥1 字）：

| `category_check` | 结果 | 是否写盘 / 占号 |
|---|---|---|
| `'must_write'` | 写入 `pending` 待确认提案（返回 `result: 'pending'`） | 写入 `pending`，**不分配 `rules_id`** |
| `'not_allowed'` | 返回 `{ filtered: ... }` / 工具 `result: 'filtered'`（丢弃） | 不写盘、不占号 |
| `'not_now'` | 返回 `{ filtered: ... }`（延后，不改正式档案） | 不写盘、不占号 |

### 4.2 提案合并与批准/驳回/修改规则

- **待审去重合并**：`buildProposal` 在 `action` 与 `target_id` 相同时，对 `update_overview` 一律合并更新原待审项（保留原 `pending_id`）；对规则提案先比完全同名或去空白/连接符同名，再剥离「规则/口径/计算规则/规则说明/规范/说明」后缀比较剩余核心词（且仅对通用后缀剩余做前缀容错，**绝不合并不同数字序号**，如「规则 1」与「规则 11」不合并）。合并时更新内容，不新增一条。
- **批准 `approve` / `approve_all`**：在串行锁内移出 `pending`；`add_rule` 若正式规则已有**同名** `rules_name` 则覆盖该条内容并**保留原 `rules_id`**，否则分配 `max(rules_id)+1` 新编号；`update_rule` 保留原 `target_id` 更新正文/类型/SQL，若提案未带 `cases` 则保留原规则 `cases`；`update_overview` 合并字段并置 `overview_status = 'ready'`，其中 **`keywords` 取新旧并集只增不减**（最多保留 16 个），源级强制删除 `grain`。
- **驳回 `reject`**：仅从 `pending` 移除，不改变正式规则、不消耗编号。
- **删除 `delete_rule`**：按 `rules_id` 删除正式规则，**不重排其它规则编号**。
- **手动新增 `add_rule` / 手动保存概述 `save_overview`**（面板直接入库路径）：`save_overview` 走 `update_overview` 立即置 `ready`；手动 `add_rule` 走 `direct` 立即分配编号生效（前端不再强制先审后批）。

## 5. AI 工具契约（共 10 个）

所有工具参数 `additionalProperties: false`。`sourceId` 在多数工具中支持按源 `id` 查找（`datavoice_query` 亦支持按源名精确匹配）。

### 5.1 工具总表

| 工具名 | 参数（`*` 必填，`?` 可选） | 默认值 / 上限 | 返回结构与关键语义 |
|---|---|---|---|
| `datavoice_query` | `sourceId*`, `tableId?`, `tables?: string[]`, `sql?`, `queries?: { name?, sql* }[]`, `limit?`, `maxRows?` | `tables` 优先于 `tableId`；`queries` 非空优先于 `sql`（最多 20 条）；`limit` 默认 **50**（上限 **500**）；`maxRows` 默认 **2000**（夹在 **200–5000**） | `{ sourceId, sourceName, kind, results[], rulesContext?, rulesTableIds? }`，每项 `{ label, name（与 label 同值）, columns, rows, rowCount, scope, error? }`。单条 SQL 报错写入该项 `error` 而不中断整批（三种模式见 §5.2）；非 PTC 顶层直接调用时 `rulesContext` 非空则渲染在结果块上方并在末尾附核对提醒；PTC 嵌套调用不往返回对象挂全量 `rulesContext`，改由本地离线构建器计算增量规则并通过官方 `exec.deferContext` 随外层 `run_code` 结果送达模型 |
| `datavoice_list_sources` | 无 | — | 源配置数组（`id/kind/name/visibility/owner/params/createdAt/tags?/lastProbe?/probeOk?`，密码脱敏） |
| `datavoice_list_tables` | `sourceId*` | 最多处理前 **200** 张（超出静默截断） | `{sourceId, tableId, displayName, tags}[]`；对缺 `schemaSnapshot` 的表懒建档写盘，完成后 `sync` |
| `datavoice_profile_overviews` | `keyword?`, `sourceId?`, `limit?` | `limit` 默认 **12**（有效范围 **1–50**，非法或 <1 回退 12，>50 取 50）；`sources` 最多 **30** 条 | `{ generated_at, keyword?, sourceId?, zeroKeywordHit?, guide, sourceCount, sources[], totalMatchingTables, returnedTables, tablesTruncated, tables[] }`（详见 §6.2） |
| `datavoice_read_profile` | `sourceId*`, `tableId?`, `tableIds?: string[]` | `tableIds` 非空数组优先于 `tableId`，只取前 **5** 个 | 三种返回形态（见 §5.3） |
| `datavoice_rule_propose` | `sourceId*`, `category_check*`, `rationale*`, `tableId?`, `action?`, `target_id?`, `rules_name?`, `content?`, `kind?`, `bucket?`, `origin?`, `sql?`, `cases?`, `overview?` | `action` 默认 `'add_rule'`；`kind` 优先于旧别名 `bucket`，默认 `'业务规则'`；`origin` 默认 `'business'` | `{ result, pendingId, target, message }`：`must_write` 返回 `pendingId`，被三分类拦截时不返回新提案 ID |
| `datavoice_rule_review` | `action*`, `sourceId`（`list` 外必填）, `tableId?`, `pendingId?`, `rulesId?`, 以及同 `propose` 的规则/概述写入字段 | `action` 枚举 `'list' \| 'approve' \| 'approve_all' \| 'reject' \| 'approve_direct' \| 'save_overview' \| 'delete_rule'` | `{ result, assignedRulesId, items, profile, message }`（各 action 细则见 §5.4） |
| `datavoice_refresh_schema` | `sourceId*`, `tableId*` | — | `{ sourceId, tableId, probedAt, columnCount, freshness }`：重探字段与样本写入 `schemaSnapshot`，保留概述、规则、标签 |
| `datavoice_add_source` | `id*`, `kind*`, `name*`, `visibility*`, `owner?`, `params?`, `tags?: string[]` | `kind` 为 10 类枚举之一；`owner` 默认 `'current-user'`；非 `'shared'` 的 `visibility` 存为 `'personal'`；`params` 子值全部转字符串 | 先 `probeSource` 测连接，失败抛 `probe-failed` **不保存**；成功登记并持久化 `tags`（去重 trim，最多 20 个），返回 `{ id, probeOk: true, probeDetail, visibility }` |
| `datavoice_remove_source` | `id*` | — | 只从源注册表移除，保留磁盘档案目录（同 `id` 重登记可复用档案）；返回 `{ id, removed: true }` |

### 5.2 `datavoice_query` 三种模式

1. **样本模式**（未给非空 `sql` 与 `queries`）：取 `tables` / `tableId` / `listTables` 前 8，最多 10 张表，每表拉 `limit` 行样本；返回行数 `< limit` 时该项 `scope: 'full'`，否则 `'sample'`。
2. **原生 SQL 下推**：`sqlite` / `pg` / `mysql` / `bq` / `clickhouse`；通过 `assertReadOnlySql` 只读断言后包成子查询加 `LIMIT` 执行，结果项 `scope: 'full'`（全表精确结果）；失败项带 `error`。其中 BQ 优先走 REST `POST /projects/{p}/queries`（`useLegacySql: false` + `maximumBytesBilled` 费用护栏 + 轮询异步 job），失败回退 `bq` CLI `execFile` 参数数组直传 SQL（不经 shell 解析反引号）；ClickHouse 走 HTTP `readonly=1`。
3. **内存库计算**：`local`、`demo`、`lark-*`、`gws-*` 等非 SQL 源；将指定表（未传则 `listTables` 前 12）按 `maxRows` 上限载入一次性内存 SQLite 表/视图（同时注册 `tableId` 视图名），执行只读 SQL，按是否发生截断判定 `scope`：若本次 SQL 引用的表行数均小于 `maxRows`（默认 2000，最大 20000）即全量载入未截断，则返回 `scope: 'full'`（全量精确统计，不附样本警告）；仅当 SQL 引用到已达 `maxRows` 截断上限的表（或载入表数超 20 张上限）时才标 `'sample'` 并附带指明截断表名的中文 `scopeNote` 警告，防止「全量数据被误标样本」逼模型绕过工具翻底层文件。
4. **tableId 规范化解析**：所有源在拉样本或内存建表前先经 `resolveCanonicalTableIds` 把传入的短表名 / `dataset.table` / 带反引号全名解析为源内登记的规范 `tableId`；歧义或未找到时返回列出可用 `tableId` 示例的明确 `error`（绝不吞掉 `sampleRows` 异常后只报 `no such table`）。`datavoice_read_profile` 对传入的 `tableId`/`tableIds` 同样先做 `resolveCanonicalTableIds` 规范化再读档案，避免带前缀标识找不到已有档案而误建新目录。
5. **渐进式表规则随结果附带（`rule-context.ts`）**：`makeQueryTool.execute` 在 `querySourceData` 返回后调用 `buildQueryRulesContext`（`try/catch` 兜底，规则附带异常绝不阻断查数）：从 `tableId`、`tables`、`sql`、`queries[].sql` 提取涉及表名（先 `maskLiteralsKeepLen` 遮蔽字符串字面量与注释、排除 CTE 名），经唯一后缀/精确匹配解析为源内规范 `tableId`（歧义不匹配、最多 **8** 张表），只读本地 `store.readProfile`（不打远端、不触发懒建档），读取源级与这些表**已批准 `rules`**（渲染 `content` 单行化 + `cases` 取值对照 + 示例/公式 SQL 截断 220 字；单条正文上限 **700** 字、单次总文本预算 **9000** 字符，超出省略并显式指路 `read_profile`）——不渲染概述与 `pending`，未涉及表或有空规则的表不输出，完全无规则时 `rulesContext` 缺省（零噪音）。`render` 把 `rulesContext` 放在第一个结果块**上方**（防尾截断且先于看数读取），并在末尾附一行「【作答前规则核对】」（暗号逐表告知、0 行结果先对规则枚举重查、反问规则严格触发——已明确指标/时间窗时直接按默认口径算完并一行注明口径）。PTC 嵌套调用改走 `buildOfflineMissingRules`（只读本地 `store.listTableProfiles`/`readProfile` 零远端 `listTables` 网络调用）+ 会话级规则账本（`session-rule-ledger.ts`，LRU 256 会话、2.5s 锁超时保护自清理）去重：@ 预读按实际写入快照文本的规则键记账，`deferContext` 成功后才记键，单块截断 9000 字、整批上限 18000 字防超大块互挤。

### 5.3 `datavoice_read_profile` 三种返回

- **批量 `tableIds`**：`{ scope: 'tables-batch', sourceId, tableId: '', tableIds, profile: {}, source_overview?, source_rules, tables: [{ tableId, overview, overview_status, rules, pendingCount, columns? }], message }`；
- **单表 `tableId`**：`{ scope: 'table', sourceId, tableId, profile, message }`，其中 `profile` 为完整档案并附加 `source_overview`、`source_rules`；
- **源级**（不传 `tableId`/`tableIds`）：多表源返回 `{ scope: 'source', sourceId, tableId: '', profile: srcProf || {}, message }`；单表源按 §1 附带 `single_table_profile` 与 `source_rules`。

### 5.4 `datavoice_rule_review` 各 action 细则

- `'list'`：无 `sourceId` 时跨全部表档案与源档案列出 `pending`；有 `sourceId` 时列指定档案 `pending`（每项注入 `targetLabel` 与类型信息），`assignedRulesId` 为 0。
- `'approve'` / `'reject'`：需 `pendingId`；`'approve_all'` 逐个批准当前读到的全部 `pending_id`（返回的 `assignedRulesId` 为最后一条新规则编号）。
- `'approve_direct'`：用于对话中用户已明确同意时直接入库。内部推断 action：仅给 `overview` 且无类型字段 → `update_overview`；有 `target_id` → `update_rule`；否则 `add_rule`（未传 `rationale` 用默认说明）。
- `'save_overview'`：强制 `update_overview` 直接更新并置 `ready`；`'delete_rule'`：按正整数 `rulesId` 删除正式规则。`list`/`reject`/`save_overview`/`delete_rule` 的 `assignedRulesId` 均为 0。

## 6. 前端面板动作（`handleProfileAction`）与其它指令通道

前端通过 `writer.profileAction(payload)` 写入 volatile 字段 `profileAction`（JSON 字符串）并自增 `profileNonce`（`settings.update` 通道）。宿主在配置提交事件中检测 `profileNonce` 变化后执行 `handleProfileAction` 并随后 `sync()` 刷新 `index.json`；该方法同时挂载于宿主 `ctx.dataVoice.handleProfileAction`。除 `list_workspace_dirs` 外均要求 `sourceId`（源级 `tableId` 不传）。

| `action` 值 | 参数 | 行为与返回 |
|---|---|---|
| `list_workspace_dirs` | `path?`（默认 `~`，支持 `~/` 展开） | 读取本地子目录（跳过 `.` 开头目录与 `node_modules`，按名称排序），生成 6 个快捷入口（主目录/桌面/文稿/下载/project/tmp），写入快照 `workspaceDirBrowse`（含 `path/parent/dirs/shortcuts`）；返回 `{ path, count }` |
| `approve` | `pendingId` | 批准单条待审提案，写 `profileNotice`，返回 `store.approveRule` 结果 |
| `approve_all` | 无额外参数 | 逐个批准当前全部 `pending`，写 `profileNotice`；返回 `{ ok: true, count }` |
| `reject` | `pendingId` | 驳回提案并写 `profileNotice`；返回 `{ nextProfile }` |
| `save_overview` | `overview` | 直接更新概述并置 `ready`，写 `profileNotice` |
| `add_rule` | `kind?`（兼容 `bucket`）、`rules_name`、`content`、`origin?`、`sql?`、`cases?` | 直接入库立即生效并写 `profileNotice`（含新编号） |
| `update_rule` | `targetId`（兼容 `rulesId` / `target_id`）、`kind`、`rules_name`、`content`、`origin?`、`sql?`、`cases?` | 保留原编号更新；未传 `cases` 时保留原规则 `cases`；写 `profileNotice` |
| `delete_rule` | `rulesId` | 删除指定编号规则，写 `profileNotice`；返回 `{ nextProfile }` |
| `discover_source_tables` | `force?`, `silent?` | 忽略 `params.tables` 白名单探测源内全部表清单（15 秒超时保护，90 秒缓存，`force` 跳过缓存）；写入 `discoveredTables` 快照；错误写入 `profileNotice`（`silent` 时不写 notice） |
| `install_optional_dep` | `packageKey`（白名单 `xlsx` / `mysql2` / `hyparquet`） | 用户确认后按需安装可选组件到 `<dataDir>/optional-deps`（固定精确版本、`--ignore-scripts`、并发去重），安装结果写入 `profileNotice`，前端自动重试预览/拉表 |
| `add_tables_by_name` | `namesText`（兼容 `text`） | 按逗号/顿号/分号/空白拆分表名（去重、最多 50 个），逐个探查并生成表档案草稿，从 `excludedTables` 移除并并入 `params.tables` 白名单；返回 `{ added, failed }` |
| `add_selected_tables` | `tableIds: string[]` | 将勾选的源内表懒建档加入列表（并入白名单并从 `excludedTables` 移除）；返回 `{ added }` |
| `remove_table` | `tableId` | 删除该表磁盘档案目录（源数据不动），写入 `params.excludedTables` 防止后台探测自动加回，若有 `tables` 白名单则同步剔除；返回 `{ removed }` |
| `ai_parse` | `text`、`instruction?`、`useSchema?`、`overviewOnly?`（前端另传 `aiTag` 仅供前端区分加载态） | 按档案对象加 `aiParseInflight` 防并发锁；调用默认模型解析后只写入 `pending`；`overviewOnly: true` 时强制只产 `update_overview` 提案、丢弃全部规则输出；写 `profileNotice` 并返回 `{ overviewProposal, ruleProposals, skipped, message }` |

其它 volatile 配置字段（`Config` 中 `.volatile()` 字段）：`sources`（源注册表）、`scanNonce`（本地库扫描）、`probeSourceId`/`probeTableKey`/`probeNonce`（源表扫描或单表/全源刷新）、`resolveUrl`/`resolveNonce`（链接识别）、`previewCandidate`/`previewNonce`（添加页候选预览：`previewCandidate` JSON 为 `{ kind, params, tableId? }`。不传 `tableId` 走 `buildCandidatePreview`：快照 `candidatePreview.allTables` 返回源内全部表名轻量清单（上限 1000 张），`tables` 仍只预拉首屏最多 6 张样本保证速度；传 `tableId` 走单表按需分支 `buildCandidateTableSample`：只采样这一张表的 5 行样本与列名，在 `key` 与当前 `candidatePreview.key` 一致时合并进 `tables`（最多保留最近 60 张）并写入 `candidatePreview.lastLoadedTable`（含可选 `error`）供前端清除 loading 或展示重试。前端左栏固定工具栏与表名搜索框 + 内部滚动渲染 `allTables`，BQ 勾选默认全部 `null`，子集勾选序列化进 `params.tables`）、`fsAction`/`fsParam`/`fsNonce`（飞书引导）、`credAction`/`credNonce`（凭据设置动作）、`queryTemplate`（提问模板 JSON 字符串，持久化到配置且进快照）、`tagPresets`（业务预设标签 JSON 字符串数组，空串=未自定义用内置 10 个，`'[]'`=用户清空预设，进快照供添加页与设置弹窗读取）、`skillTargetDir`（自定义分析 Skill 目标 skills 目录，空串用默认 `DSH_AGENTS_HOME/skills` 或 `~/.agents/skills`）、`skillAction`/`skillNonce`（分析 Skill 指令通道：JSON `{ action, policy?, skillName?, skillNames?, previewId?, acceptPaths?, forceTakeover?, targetDir? }`，支持 `sync` / `apply-policy` / `preview-ai-merge` / `apply-ai-merge` / `uninstall`，经 `settings/document-updated` 监听独立派发，不占用 `handleProfileAction`）、`starterCards`（快捷卡片配置 JSON 数组字符串，最多 12 张，持久化进快照）。`skillAutoSync` 与 `starterCardsEnabled`（均为 `.volatile()` 布尔配置，默认 `true`，供前端 `settings.update` 直接持久化：前者控制插件启动与配置变更时自动同步内置 Skill 到目标 skills 目录，后者控制新建会话起始卡片开关，为 `false` 时前端完全零渲染卡片）。此外源的新增/删除/标签修改统一走 `sourceConfigAction`/`sourceConfigNonce`（`.volatile()`）指令由后端 `handleSourceConfigAction` 经进程内 `sourceActionChain` Promise 链严格串行（上一条的持久化与单次 `sync()` 快照原子写出全部完成后才执行下一条）调用 `store.addSource`/`removeSource`/`updateSources` 并回写 `sourceActionNotice`——**绝不从快照 `index.sources`（已剔除 password 等字段的脱敏 `params`）回写 `config.sources`**，防止添加/删除源或改标签时静默抹掉数据库密码；支持 `add_source` / `delete_source` / `update_source_tags` / `rename_source_tag` 四种指令。

## 7. 原生 Skill、渐进式找表与 @ 预读注入

### 7.1 两个原生 Skill

通过宿主 `skills` 服务 `register` 注册（`source: 'runtime'`），插件卸载时自动注销：

- **`datavoice-table-matching`**：
  - **入口 A（用户已指定表/源，如 `@demo.orders` 或明确表名）**：`@表` 预读已把源级与表级正式规则注入上下文，逐条优先遵守（含暗号/固定话术、反问规则、业务过滤、公式、连表）且不重复调 `read_profile`；`@数据源` 预读只含源级规则与表概述，直接用 `datavoice_query` 查数并遵守结果上方自动附带的表级规则（涉及多张表时各表暗号与源级暗号逐一告知）。取数直接用 `datavoice_query` 原生 SQL 下推（`scope: 'full'`）批量统计，严禁把 `scope: 'sample'` 的样本聚合当全量，也不在 bash 双引号里写反引号调 bq CLI（会被 shell 命令替换）。
  - **入口 B（未指定表）四步少轮次流程**：① 提炼 2~5 个核心业务名词调用一次 `datavoice_profile_overviews({ keyword, limit: 12 })`；② 挑最像的 2~3 张候选表用一次 `datavoice_read_profile({ sourceId, tableIds })` 批量读完整规则对比（跨源可并行调用）；③ 仍分不清时用一次 `datavoice_query({ sourceId, queries: [...] })` 批量拉样本/枚举验证；④ 反问规则从严触发：仅当用户问题完全缺少关键统计对象、严格命中其场景导致无法唯一计算时才先简短确认；若用户已给出明确指标/时间窗/维度，直接按默认口径算完出结论并在末尾一行注明口径假设，不抛问卷打断。
- **`datavoice-rules-archive`**：三分类写入规范、`rules_name + kind + content` 结构与 `sql`/`cases` 条件要求、`origin` 定位说明、对话确认后 `approve_direct` / `approve` / `approve_all` 流程、`overview.keywords` 并集保护，以及回溯自进化触发条件与归口（见 §8）。
  - **对话内 Skill 触发的 4 类条件（不依赖 `backtrackAutoJudge` 后台开关，始终生效）**：① 多轮检索（>3 次）才找到表；② 因概述/`when_not_to_use` 写偏而误排除该表绕路后才发现；③ 用户补充/纠正档案外的新口径或业务事实；④ **用表取数/口径绕路（如指定表后 SQL 报错/盲试表名 ≥3 次、误把样本内存库聚合当全量后纠偏）或用户主动复盘追问「刚才怎么绕弯路/要不要把口径或示例 SQL 回填进数据档案」**。
  - **条件 ④ 的提炼纪律**：只提炼跨会话稳定的**口径/枚举含义/反问规则/验证过的标准示例 SQL**（示例 SQL 允许在此对话内 Skill 场景提议，与后台裁判拒绝写示例 SQL 区分——后台无上下文盲写易错，对话内有实测成功的 SQL 可提交待确认）；**严禁写入具体查询结果数字**（如「SH 395 条」）**与一次性工具缺陷描述**（如「某工具对 BQ 只抽 500 行有缺陷」）。未获用户明确批准前只调 `datavoice_rule_propose` 进 `pending` 待确认区。

### 7.2 `datavoice_profile_overviews` 打分与零命中语义

- 不维护聚合索引文件，每次实时读取各档案 `overview` 现场组装。`sources` 部分包含所有源（无源档案的已注册源以「尚未编写概述」虚拟草稿项补齐）。
- 关键词处理：按空白与中英文标点切词（最多 12 词）；短词（≤3 码点）做子串包含匹配，中文长词（>3 码点）除整词匹配外按相邻二元片（bigram）命中数判定（≥2 个不同二元片即算该词命中）。**任一查询词命中即保留该表**（`okTerms >= 1`）并按匹配得分降序取前 `limit` 张，不再要求所有词同时命中。
- 未传 `keyword` 时按概述完整度与相关度返回前 `limit` 张；传 `keyword` 但严格命中数为 0 时，返回 `zeroKeywordHit: true`、`totalMatchingTables: 0`、`tables: []`，`guide` 指引 AI **最多换一组上位业务词再试 1 次**，仍 0 命中则停止穷举并向用户确认方向（绝不回退塞全量几百张表）。

### 7.3 @ 引用预读规则与样本注入（`ref-context.ts`）

- `agent/pre-step`（`prepend: true`）处理 `source.kind === 'user'` 消息：提取 `<data_source .../>`（读取 `sourceId`、`tableId`、`label` 属性）替换为 `@label`；无标签时支持纯手打兜底 `@源ID.表名` / `@源ID`（仅当源精确匹配已注册 `id`/`name`，且表名在该源档案或 `params.tables` 中时识别表级引用；跳过 `session`/`agent` 前缀）。
- 紧跟用户消息后插入一条 `role: 'user'`、`source.kind: 'plugin:data-voice'`、`form: 'recall'` 的上下文消息（内容包裹在 `<referenced-data-sources>` 内），因为原文中的 `<data_source>` 已替换为 `@label`，后续 step 不会重复展开。
- 每个引用块依次注入：① 源级正式规则（含源概述摘要，标题「所属数据源档案（源级通用规则，查该源任何表都必须遵守）」）；② 若有 `tableId`：表级正式规则与概述摘要（标题「目标表数据档案（正式规则，优先级最高）」）+ **最多 10 行**真实精简样本；预读规则文本渲染 `rules_id`、`kind`、`rules_name`、`content`、枚举 `cases` 取值对照与可选 `sql`（不渲染 `origin`），保证已标记「预读已下发」的规则键其内容完整在快照文本中出现。若仅引用源不指定表：列出表概述摘要（最多 20 条）、前 3 张表各 5 行精简样本与剩余表名清单（源级引用末尾「【执行纪律 · 渐进披露】」明确告知表级规则随 `datavoice_query` 结果自动附带，不要把概述当表级规则，也不要为拿规则对全源逐表预读）。
- 单次最多展开 3 个不同的 `sourceId::tableId`；整体预读包 `Promise.race` **8 秒超时**降级，不阻塞对话。消息末尾附「【执行纪律】」要求正式规则优先于样本直觉、命中暗号/话术要求须执行、反问规则从严触发（已明确指标/时间窗不问卷打断）、已有预读规则不重复读档案、全量统计用 `datavoice_query`。

## 8. 回溯自进化（`trace-backtrack.ts`）

目标：只在真实暴露元数据缺口时反哺档案，**绝不每次用表都触发**，绝不自动改正式档案，也绝不向聊天流插话。

1. **轨迹采集（`tools/result` Hook，只读非阻塞）**：仅记录 `datavoice_profile_overviews` / `datavoice_list_tables` / `datavoice_list_sources`（`explore`）、`datavoice_read_profile`（`read`）、`datavoice_query`（`query`）的结果（PTC `run_code` 内嵌子调用同样经此管道触发）。内存中按 `sessionId` 保存：每会话 30 分钟窗口内最多 **80** 条事件，最多 **400** 个活跃会话（LRU 淘汰最旧）；`result.isError` 标记为错误事件。`query` 事件从 `sql`/`queries[].sql` 正则提取 `FROM`/`JOIN` 表名及 `rowCount`，`profile_overviews` 事件提取 `keyword`、返回候选表 `tableId` 列表与 `zeroKeywordHit`。
2. **默认关闭与触发时间点（配置 `backtrackAutoJudge`，默认 `false`）**：为避免在共享模型账号额度下后台偷偷发起 LLM 请求抢占前台对话速率，**默认 `backtrackAutoJudge: false` 时插件完全不注册 `tools/result` 与 `agent/turn-stopping` 监听器，也不实例化 `TraceTracker`**（`src/internal.ts` 导出的类与纯函数仍可独立单测/调用）。只有用户在插件配置中显式设为 `true` 时，才挂载上述两个钩子并启用以下门禁；本地托管 PostgreSQL 的自动初始化与启动同理受非 volatile 配置 `autoStartLocalPg`（默认 `false`）控制——默认后台自动扫描绝不执行 `initdb` 或启动本地托管 PG 常驻进程，仅用户手动点击「扫描本地数据库」或显式设 `true` 时触发（详见 README「本地托管 PostgreSQL 与第三方 Excel 库说明」）；触发时通过 `runDetached` 脱离回合 ALS/取消上下文并 `setTimeout(..., 80)` 后台异步执行，不阻塞回合结束。
3. **门禁 1 · 确定性信号**（只评估 `max(lastJudgedAt, now - 20min)` 之后的非错误事件，无信号且本会话无数说活动时不写审计直接返回）：
   - `high_cost_search`：窗口内 `exploreCount >= 4` 且 `query` 查询事件数 `>= 1`；
   - `zero_keyword_miss`：`zeroHitCount >= 1` 且 `exploreCount >= 3`；
   - `missed_table_then_found`：某张表先出现在 `profile_overviews` 的 `returnedTables` 候选中，在首次被查询之前 AI 已先查过其它表，且满足总查询表事件 `>= 2` 或 `exploreCount >= 3`。
4. **门禁 2 · 冷却、单飞与去重**：每会话评估间隔 **12 分钟**冷却、同一时间只允许一个评估进行中（`judging` 单飞）；每次最多针对 **1 张**目标表提案（候选优先取 `missedTables` 再取实际查询顺序，最多解析前 4 个候选表的档案）；同一会话已成功提案过的目标表记入 `reportedKeys` 不再重复提。
5. **门禁 3 · 后台 LLM 裁判与硬校验**：调用宿主 `llm.stream` + `agentDefaultModel.currentSelection()`（`temperature: 0.2`、`maxTokens: 4096`、**60 秒**超时，支持 `text-delta` 与 `block-end` 文本块并剥离围栏/尾逗号解析 JSON），系统提示要求宁缺毋滥、只判「概述/关键词/适用边界缺失或误导」而非正常多表核对。裁判 `worth !== true` 直接跳过。接受后：
   - `destination !== 'rule'` → 构造 `update_overview` partial：只放真正新增的 `keywords`（剔除已有词、每个 ≤20 字、最多 4 个）及与旧值不同且 8~300 字的 `when_to_use`/`when_not_to_use`；无实质 diff 跳过；
   - `destination === 'rule'` → 构造 `add_rule`（名称 ≥3 字、正文 ≥8 字、不与正式或待审重名，`kind` 默认业务规则，**明确拒绝生成 `示例 SQL` 类型**）。
   - 两者统一调用 `store.proposeRule`（`category_check: 'must_write'`, `origin: 'business'`，`rationale` 写明检索次数/零命中/绕路事实与裁判理由）**只写入 `pending`**，成功后触发 `sync()` 让侧边栏角标更新。
6. **审计日志**：`<dataDir>/backtrack-audit.jsonl`（JSONL）。有数说轨迹但无信号记 `{ outcome: 'no-signal' }`；有信号时记录 `signalTypes`、`exploreCount`、`zeroHitCount`、`missedTables` 与 `outcome: 'proposed' | 'skipped'` 及 `detail`（跳过原因或错误详情）。文件超过 **512 KB** 时保留后半段再追加。审计失败不影响主流程。
7. **场景 3（用户在对话中补充/纠正表信息）及取数绕路/复盘回填与宿主低侵入契约**：这些场景 **完全由原生 Skill `datavoice-rules-archive` 在正常对话内处理**（模型识别用户补充/纠正表信息、主动复盘追问回填、或自己经历多轮取数绕路后，按三分类过滤归口并征求用户同意/提交 pending 提案）——因此**即使 `backtrackAutoJudge: false`（默认关闭后台裁判），对话内的经验回填依然可通过 Skill 被触发**。`agent/pre-step` **绝不注入任何 `dv-hint` 提示消息或额外提醒块**。`agent/pre-step` 只承担 `<data_source` / `@` 引用展开职责，且带前置快速闸门：仅当存在 `source.kind === 'user'` 的消息文本包含 `<data_source` 或 `@` 时才调用 `expandDataSourceInMessages`，其余对话原对象直接放行（`return decision`，零修改、零模型调用、零磁盘 I/O）。

AI 材料解析（`profile-parse.ts`）补充：单次粘贴资料上限 **24000 字**；普通 `ai_parse` 模式下模型仅在明确要求改概述时返回 `overview`，规则逐条提取且不合规 SQL 条目自动跳过计数；`overviewOnly: true` 模式使用专用提示词，只总结概述并与现有概述融合（源级剥除 `grain`），代码层忽略返回的任何 `rules`。

## 9. 前端界面与交互契约（UI 词汇表与行为）

### 9.1 统一 UI 词汇（其它文档与提示语以此为准）

| 位置 | 现行名称 | 说明 / 禁忌旧名 |
|---|---|---|
| 左侧列表置顶项与标题 | **数据源档案** / `数据源档案 · <源名>` | 不用旧名「源数据档案」 |
| 表详情 Tab | **数据预览** / **数据档案** | 切到「数据档案」时若 `pending` 非空显示「数据档案（待批 N）」；两个 Tab 固定同一 DOM 位置切换 |
| 待审卡片区 | **待确认提案** | 不用旧名「待审批提案」；按钮为「批准写入」「驳回」，多条时有「一键全部批准」 |
| 概述卡按钮（`overview_status === 'ready'` 且 `summary` 非空） | **✦ 让 AI 优化** / **手动微调** | 点击「让 AI 优化」展开内嵌粘贴框（标题「粘贴说明或要求…」），主按钮「AI 总结成概述」（未输入 <2 字时禁用），不直接触发调用 |
| 概述卡按钮（草稿 `draft` 或空概述） | **✦ AI 生成概述** / **手动填写** | 表级空内容时粘贴框左下另有「或参考字段结构生成」小字链接 |
| 查数与工具按钮按作用域归位 | **查询数据**（数据源档案标题行右侧、表「数据预览」卡右上角、表「数据档案」顶部） | 浅蓝底蓝边按钮（高 30px、字号 12.5px），点击直接打开查询弹窗 `QuerySessionModal`（选工作区、新建或已有对话流程）。**作用域与位置一一对应**：「测试连接」（源级：验证数据源连接/权限，不改字段或规则）只放在「数据源档案」标题行右侧，连接结果提示显示在该视图内；「刷新字段」（表级：只刷新当前表的字段结构与样本快照，不动概述/规则）放在表「数据预览」与「数据档案」操作行右侧；原「刷新表」并入表列表上方「+ 拉取更多表」（点击即自动拉取最新表清单）。顶部不再设跨栏的漂浮公共按钮行 |
| 表列表顶部拉取入口 | **+ 拉取更多表**（本地文件夹源为 **+ 拉取更多文件**） | 不用旧名「新增表」「手动添加表」 |
| 查询弹窗主按钮 | **开始提问（新建对话）** / **在此对话中继续提问** | 旁边只有「取消」；**已删除「仅打开空会话」按钮** |
| 规则新增/编辑类型控件 | `KindSelect`（预设 6 类 + 「+ 自定义类型…」） | 下拉菜单宽度与触发按钮严格 100% 同宽；支持「+ 附带 SQL 代码（可选）」与编辑态 SQL 深色代码框 |

### 9.2 浏览、分组、分栏与表列表交互

- **三栏布局**：分类筛选（默认宽 164，范围 130–230；窗口宽度 <1120px 时隐藏分类栏与第一根分隔条）/ 源列表（默认 252，范围 205–360）/ 表列表（默认 220，范围 175–330）。分隔条 `role="separator"` 支持拖拽并持久化到 `localStorage['datavoice:colw:v1']`，双击恢复默认宽度。
- **添加数据源整页**：点「+ 添加数据源」进入整页四方式并列添加视图（本地文件 / 数据库 / 在线表格 / BigQuery 四列，公共设置横排带「显示名 / 归属 / 业务标签」与底部预览区），左上角「← 返回数据源」返回三栏浏览视图。
- **分组与搜索**：`groupMode` 默认 `'tag'`（标签），可切 `'vis'`（归属）/`'kind'`（类型）；标签项含「全部标签」、各标签计数与「未打标签」。源列表与表列表分别支持本地关键字过滤与 `×` 清空。
- **表行与源行状态**：表列表显示「共 N 张表 / 已同步 K」或「已收录 X / 源内共 Y 张」。点击已同步表不触发重新探查（零同步计数变化）；点击未同步表时才触发该表同步。源行与表行悬停显示删除/移除小按钮，点击后进入红胶囊二次确认（源按钮文案「确认」，表按钮文案「移除」），透明遮罩在底层接收点击实现**点任意空白处取消**。
- **「拉取更多表」浮层**：绝对定位浮在表列表上方（现有表 `top` 不变），支持①手输已有表名（逗号分隔）点「拉取并同步到列表」；②扫描/重扫源内表清单并搜索勾选（已添加的标灰禁用）点「添加所选」；③点面板右上角 `×` 或点击 `.dv-pull-panel` 与触发按钮之外的任意位置（`pointerdown` 监听）自动关闭。

### 9.3 规则卡与档案编辑细节

- 规则列表顶部按实际出现的 `kind` 生成筛选胶囊（仅当类型数 >1）；每条规则显示编号 `#N`、`kind` 类型标签、`rules_name`、正文、可选 SQL/枚举 `cases` 展示，以及「编辑」「删除」。**不显示 `origin` 标签**。
- 点「编辑」原地展开蓝边编辑卡（`KindSelect`、名称、正文、SQL 编辑/添加/移除；「保存修改」调 `update_rule` 保留编号并保留原 `cases`；「示例 SQL」类型 SQL 为空时禁用保存）。
- 「删除」弹出 `ConfirmDeleteBtn` 白底气泡（「确认删除这条规则？」、副文说明删除后其它编号不变、「取消」「确认删除」按钮），点透明遮罩或「取消」关闭。
- 「让 AI 帮你写档案」卡片：`rawText` trim 长度 <5 时「AI 解析」按钮禁用；输入时禁用态实时放开；运行中仅当 `aiTag` 非 `'overview_optimize'` 时显示「AI 解析中…」，而概述 AI 按钮仅在 `aiTag === 'overview_optimize'` 时显示整理中（加载态互不串台）。
- 概述手动微调：表级含「数据粒度（可选）」，源级**不含粒度字段**；「保存并立即生效」调 `save_overview` 直接写入。

### 9.4 统一设置弹窗与 `queryTemplate`

- 数据源页右上角只有一个齿轮「设置」按钮，打开 `880px` 设置弹窗，顶部两个 Tab：「凭据设置」（内嵌 `settingsView`）与「提问模板」（`QueryTemplateSettingsModal` `inline: true` 模式）。查询弹窗右上角「⚙ 自定义字段/模板」打开同一设置弹窗的 `tpl` Tab。
- `queryTemplate` 默认结构：4 个字段（`背景`、`目标`、`要求`、`输出`）与 3 个模板按钮（`数据概况与质量`、`指标维度拆解`、`异常口径核查`）。设置中可改字段名、上下移排序、增删字段、增删模板按钮、改模板按钮名与各字段模板值（支持 `{table}` / `{source}` 占位符）、「恢复默认」。保存经 `settings.update('data-voice', { queryTemplate })` 持久化。

### 9.5 查询弹窗 `QuerySessionModal`

- 尺寸宽 `880px`、最大高度 `90vh` 内滚动；标题按 `tableId` 有无显示「用这张表查询分析」或「用这个数据源查询分析」。每次打开重置为 `plainMode = true`（纯文本大输入框）并默认选中最近 `updatedAt` 的工作区与「+ 新建对话」。
- 提问区：纯文本模式下点击预制模板把模板各非空字段拼成「字段：内容」文本填入 `textarea`；切到「字段模板」模式显示子输入行（可改左侧字段名、改值、点行尾 `×` 删行、「+ 添加字段行」新增默认名「维度指标」），有「输出」字段时提供 HTML / Markdown / CSV / 飞书云文档 / Google Docs / Google Sheet / PPT 格式参考标签；「预览最终发出的提示词」展开深色 `<pre>` 实时预览。生成提示词时**跳过空值行与已删除行**，末尾拼接 `<data_source sourceId="..." [tableId="..."] label="..." />` 引用标签（发送后由预读机制展开为档案规则与样本）。
- 工作区选择：顶部按 `workspaces.list` 的 `updatedAt` 实时排序展示最近 3 个工作区胶囊 + 「默认工作区」+「+ 选择文件夹新建工作区」。文件夹选择器通过 `list_workspace_dirs` 浏览目录（快捷入口、上级目录、radio 选中子目录、「打开」进入），点「使用此文件夹作为工作区」调用客户端 `workspaces.create({ path })` 注册并选中该工作区（若已是工作区则直接使用），不创建同名随意文件夹。
- 对话列表：筛选当前选中工作区 `cwd` 匹配、非 `blank`、`origin !== 'subagent'` 且无 `parentId` 的会话，批量调用客户端 `sessions.refreshProjections(id)` 拉取真实标题（过滤仍无标题的空会话及 `note-taker` 内部会话），最多展示 12 个。严格单选（存 `sessionId` 字符串，以 `s.sessionId || s.id` 取值）：选已有会话时主按钮为「在此对话中继续提问」，否则「开始提问（新建对话）」。
- 发送流程 `launch`：新建会话调用客户端会话管理器 **`sessions.create({ workspaceId })`**（返回字符串 `sessionId` 并同步登记本地占位，避免底层 `remote.session.create` 未同步本地列表导致的 `sessions.retain: unknown session` 报错），再经 **`sessions.using(sid, { source: 'dataVoiceQuery', facets: { conversation: true } }, ref => ref.binding.session.prompt(content, 'queue'))`** 等待会话打开就绪后发送消息，最后 `uiWorkspace.openSession(sid)`（失败时 `sessions.refresh()` 后重试）切到会话并关闭弹窗。

### 9.5 独立分析 Skill 与起始快捷卡片（0.4.0 新增契约）

**独立分析 Skill（3 个，标准 Agent Skills 规范）**

- 唯一事实源位于包内 `skills/`（随 npm 包 `files` 发布，包含 `datavoice-processing`、`datavoice-analysis`、`datavoice-insight`）。三者不在插件运行时通过 `ctx.skills.register` 注册（避免运行时 rank=250 抢占文件版 rank=500 导致文件更新不生效），而是物化为 `<目标 skills 目录>/<skill-name>/SKILL.md` + `references/` + `scripts/` 文件，依赖 DSH 原生文件技能 watcher 自动发现与热重载。
- 目标 skills 目录解析优先级：`skillTargetDir` 或动作入参 `targetDir` > 环境变量 `DSH_AGENTS_HOME` + `skills` > `~/.agents/skills`。
- 同步引擎位于 `scripts/skill-sync-core.mjs`（零第三方依赖纯 ESM，同时被插件后端 `src/skill-sync.ts` 与独立一键 CLI `scripts/datavoice-skills.mjs` 复用）：
  - 每个已托管 skill 目录内含 `.datavoice-managed.json`（`managedBy: "data-voice"`），记录上次写入的官方文件 SHA-256 基线 `files` 与本地固定 `pinned` 状态。
  - 三方哈希对比：仅用户改 → 保留不提示；仅官方改 → 自动更新；双方都改 → 冲突（`keep-local` 默认保留本地并在快照 `skillStatus.skills[].conflicts` 返回待决列表；`overwrite` 备份后覆盖为官方；`pin-local` 记录 `{ localHash, officialHash }` 固定本地并在官方再次修改前静默）。
  - 非托管同名目录（已存在但无本插件托管清单）绝不覆盖或删除（返回 `blocked-unmanaged`），仅在显式 `forceTakeover: true` 时先整目录备份再接管。
  - 卸载（`uninstallManagedSkills` / CLI `--uninstall`）只删除哈希仍等于官方基线的托管文件，用户手改或自建文件一律保留并先整目录备份。
- AI 合并冲突流程（后端 `src/skill-sync.ts`）：
  1. `preview-ai-merge`：只读收集冲突文件本地内容与新官方内容，调用宿主 `llm.stream` + `agentDefaultModel.currentSelection()` 生成合并文本；`SKILL.md` 的 frontmatter 强制采用官方新版原样重贴（AI 只产正文），`.mjs` 脚本强制经 `node --check` 语法检查。**此阶段绝不写入任何 skill 文件**。
  2. 预览内容原子写入 `<dataDir>/skill-merge-preview.json`，经与 `index.json` 同源的只读鉴权路由 `/plugins/data-voice/skill-merge-preview.json` 提供给前端弹窗；元信息（`previewId` 等）随快照 `skillMergePreviewMeta` 下发。
  3. 前端左右双栏展示本地版与融合版、支持按文件勾选；用户点「确认写入」发 `apply-ai-merge` 指令（带 `previewId` 与 `acceptPaths`）。后端校验预览未过期（15 分钟 TTL）并对每个勾选文件做 **CAS 哈希校验**（磁盘当前哈希必须等于预览时记录的 `expectedLocalHash`，否则整批中止不部分写入），先备份再原子写入并把该文件基线哈希更新为当前官方哈希、清除对应 `pinned`。
- 独立 CLI `scripts/datavoice-skills.mjs`：单文件零依赖；纯 Node `zlib` + 自研 ustar/PAX/longname tar 解析器（跨平台无需系统 tar）；默认从 npm registry 拉取 `@oh-summy/data-voice` 正式版（`--version` 指定精确版本、`--ref` 拉 GitHub 指定引用），只解出 `package/skills/` 与 `package/scripts/skill-sync-core.mjs` 后动态 import 该包对应版本的同步核心执行同步——保证任何时刻 CLI 的同步规则都与目标 skill 版本一致。

**新建会话快捷卡片（`conversation.input.dock` 插槽）**

- 插槽注册：`name: "conversation.input.dock"`、`id: "datavoice-starter-cards"`、`scope: "session"`（位于输入框上方整宽）。**显示范围**：仅在空白新会话（`props.session.blank !== false` / `useSession(s => s.blank)`）渲染，一旦会话有消息（`session.blank === false`）立即 `return null`；`starterCardsEnabled === false` 时同样零节点渲染。
- 「编辑」与「直接查询」按钮均通过宿主 `props.inputActions` 操作当前输入框：构造结构化草稿 `DraftInput { text, references }`（`buildCardDraftInput`），其中 `references[]` 项为 `{ source: "dataVoice", ref: "src:<sourceId>" | "tbl:<sourceId>:<tableId>", offset, length, label, appearance: "folder" | "file", clipboardText }`（与数说 `@` 菜单 `onPick` 原生插入格式逐字段一致，底层 `restoreDraft` 还原为 `ReferenceChipNode` 原生胶囊节点，绝不填裸 XML）。排版为上面一行 `@` 胶囊、下面换行预制提示词。「编辑」只调 `setDraft` 不发送；「直接查询」先 `setDraft` 后调用官方 `inputActions.submit()` 提交（由数说 `codec.serialize` 原生序列化成 `<data_source>` 标签并由宿主 `agent/pre-step` 展开预读，与手动 `@` 后按回车 100% 一致；`inputActions` 缺失时才降级走 `sessions` 纯文本发送）。
- 布局纯函数 `client-src/starter-layout.mjs`（构建时内联进 `lib/client.js`）：`layoutStarterRowSizes(n, maxPerRow)` 按「最少行数 + 行内均衡」计算每行张数（宽屏 maxPerRow=4 时 6→[3,3]、8→[4,4]、9→[3,3,3]、12→[4,4,4]）；窄屏按卡片容器宽度降为 maxPerRow=3（容器 <640px）或 2（容器 <480px；DSH 会话列居中限宽约 800px，容器 ≥640px 即支持每行最多 4 张）。
- 开关契约：`starterCardsEnabled === false` 或卡片数组为空时组件直接 `return null`（DOM 中不渲染任何卡片、占位条或折叠入口）；重新开启入口在侧边栏「数据源 → 设置 → 快捷卡片」。

## 10. 兼容附录（历史包袱，不作为现行规范）

> 本节仅为老数据与旧调用方平滑迁移而保留，新代码、新 Skill 与新文档正文均不应再使用旧桶模型。

- **旧 6 桶英文 key 映射（`LEGACY_BUCKET_KIND_MAP` / `normalizeRuleKind`）**：`ask_users` → `反问规则`、`business_rules` → `业务规则`、`metrics` → `计算公式`、`enum_scenarios` → `枚举场景`、`join_rules` → `连表规则`、`example_sql` → `示例 SQL`。
- **旧 `rules` 对象存储格式**：0.3.0 早期档案若把 `rules` 写成上述 6 个英文 key 为键的对象，`normalizeLoadedProfile` 读取时自动展平成 `RuleEntry[]` 数组（映射中文 `kind`、按 `rules_id` 排序），下次写回即为新数组格式。
- **参数与字段别名**：`datavoice_rule_propose` 与 `datavoice_rule_review` 同时接受 `kind` 与旧参数名 `bucket`（同时传入时 `kind` 优先）；`PendingProposal` 保留可选 `bucket?` 字段兼容旧 pending，批准时若 `kind` 缺失才由 `bucket` 映射补齐。