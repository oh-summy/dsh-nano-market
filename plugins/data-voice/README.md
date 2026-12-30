# DataVoice 数说

> 把数据背后的内容说出来 —— DeepSeek Harness (DSH) 数据接入与数据档案（Data Profile）驱动分析工作台。

- **Data-Source（数据源接入）**：在侧边栏接入本地文件、数据库、在线表格与数据仓库，统一配置凭据与测试连接。
- **数据档案（Data Profile）**：挂在数据源（数据源档案）与表（数据档案 / Table Profile）上的业务说明与使用规则。AI 据此选对数据源/表、遵守口径与业务规范取数。
- **Data-Analyze（分析）与 Data-Report（呈现）**：取数、探查、清洗、分析与汇报在对话中由 AI 结合数说工具完成。

## 安装与要求

当前版本：`@oh-summy/data-voice@0.3.3`（请使用精确版本安装，不使用 latest 浮动版本）。

- **CLI 安装**：
  ```bash
  dsh plugin --profile web add @oh-summy/data-voice@0.3.3
  ```
- **市场（Discover）安装**：在 DSH「插件 → Discover」的默认市场 oh-summy's DSH Nano Market 中搜索「数说」或 `data-voice` 安装对应版本。

运行要求：Node.js `>=24`，DSH `>=0.2.1-rc.4 || >=0.2.2-0`。

## 支持的数据源（10 类 kind）

| 分类 | kind | 数据格式 / 范围 | 取数方式 | 凭据方式 |
|---|---|---|---|---|
| 内置示例 | `demo` | 包内示例表（订单/客户/退款） | 纯 Node 读取 | 无需凭据 |
| 本地文件/文件夹 | `local` | CSV、TSV、JSON、JSONL、Excel（xlsx/xls）、Parquet | CSV 系零依赖直读；Excel（`xlsx`）与 Parquet（`hyparquet`）为按需安装组件（首次用到提示安装） | 无需凭据 |
| SQLite | `sqlite` | 本地 .db / .sqlite 文件 | 内置 `node:sqlite` 只读打开（原生 SQL 下推） | 无需凭据 |
| PostgreSQL | `pg` | 可达 PG 实例 | psql 或随包 `scripts/pg-cli.py`（原生 SQL 下推） | 账号密码表单（快照脱敏） |
| MySQL / MariaDB | `mysql` | 可达 MySQL/MariaDB 实例 | mysql2 驱动直连（原生 SQL 下推） | 账号密码表单（快照脱敏） |
| ClickHouse | `clickhouse` | 可达 ClickHouse HTTP 端口 | HTTP 查询（样本入内存 SQLite 计算） | 账号密码表单（快照脱敏） |
| BigQuery | `bq` | GCP 项目 dataset.table | bq CLI 或 REST API（样本入内存 SQLite 计算） | 统一 Google OAuth、服务账号 JSON 或 gcloud ADC |
| 飞书多维表格 / 电子表格 | `lark-base` / `lark-sheet` | 飞书 Base / 表格 / wiki 链接 | lark-cli 或内置凭据直连 | 飞书 App ID/Secret + 授权 |
| Google 表格 | `gws-sheet` | Google Sheets 链接 | Sheets API 或 gws CLI | 统一 Google OAuth 主凭据 |

依赖按需检查，绝不静默安装外部 CLI。原生全量 SQL 下推覆盖 `sqlite` / `pg` / `mysql` / `bq`（BigQuery REST + bq CLI 兜底）/ `clickhouse`，返回 `scope: 'full'` 全表精确结果；仅非 SQL 源（飞书/Google 表格、CSV/Excel 等）按样本/行数上限载入内存 SQLite 做跨表关联并明确标注 `scope: 'sample'` 与样本口径警告（详见 [DESIGN.md](DESIGN.md) 工具契约）。

## 开箱即用的预置模拟数据源

插件首次启动时，会自动生成并注册两个**零外部依赖**（纯本地 CSV 文件夹，不需要数据库或网络凭据）的预置数据源，并预先写好已生效的数据档案与规则，安装后立刻可以在数据源列表里切换体验：

| 预置源 | 存储与类型 | 包含的表（全部为固定种子虚构数据） | 主题定位 |
|---|---|---|---|
| **示例 · 电商零售全链路（模拟数据）**（id: `builtin-ecommerce`） | `local` CSV 文件夹：`<dataDir>/builtin-samples/ecommerce/` | `orders`（300 行）、`customers`（120）、`sku_products`（80）、`refunds`（70）、`transactions`（260）、`logistics`（240） | 电商经营（渠道/大促 GMV、会员复购、SKU 毛利、退款、支付与物流时效） |
| **示例 · SaaS 产品运营与客户成功（模拟数据）**（id: `builtin-saas`） | `local` CSV 文件夹：`<dataDir>/builtin-samples/saas/` | `accounts`（100 行）、`feature_adoption`（300）、`support_tickets`（200）、`releases`（48）、`incidents`（36） | 软件产品运营（套餐与行业、模块活跃与 AI 使用、工单响应与满意度、发版与故障根因） |

- 两个预置源业务域完全不同、**表名零交集**，均预写了源级概述/跨表规则与各表已生效概述、粒度、关键词及多条规则（含可直接执行的示例 SQL）。
- 初始化由一次性标记文件 `<dataDir>/builtin-samples/seed-v1.json` 保护：**用户之后手动删除某个预置源或修改其规则/概述，插件重启绝不会强行加回或覆盖**。

## 快速开始

1. **选数据源**：可以直接点上方两个预置模拟数据源开始体验；要接自己的数据时点侧边栏「数据源」→「+ 添加数据源」进入四方式并列添加页（本地文件 / 数据库 / 在线表格 / BigQuery），选择或填写后自动预览，点「保存数据源」；之后可点左上角「← 返回数据源」回列表。
2. **同步表信息**：进入数据源，左侧列出「数据源档案」置顶项与各表行（绿点 `已同步` / 灰色 `未同步`）。点击已同步表只查看不重复同步；点击未同步表时自动同步这一张表。源内未添加的表用表列表顶部的「+ 拉取更多表」（本地文件夹源叫「+ 拉取更多文件」）拉取。
3. **编写数据档案与规则**：在右侧「数据档案」（或「数据源档案」）里维护概述与规则：
   - 顶部「让 AI 帮你写档案」粘贴资料/要求点「AI 解析」，结果进入「待确认提案」；
   - 概述卡片可「手动微调 / 手动填写」直接保存生效，或点「✦ 让 AI 优化 / ✦ AI 生成概述」粘贴一段说明后由 AI 总结（只改概述，结果同样先进入「待确认提案」，批准后覆盖生效）；
   - 「+ 新增规则」与规则行「编辑 / 删除」直接维护正式规则（删除有二次确认气泡）。
4. **开始查数**：
   - 在输入框 `@` 选择数据源/表（或直接手打 `@源ID.表名`），发送后插件自动把正式档案规则与精简样本注入上下文；
   - 或点「数据源档案」标题右侧、或表详情里的「**查询数据**」，在弹窗里选工作区与对话（新建或已有对话）、输入问题后点唯一主按钮「开始提问（新建对话） / 在此对话中继续提问」。

## 核心概念速览

### 1. 数据源档案 vs 数据档案：各放什么

| 层级 | 职责 | 内容 |
|---|---|---|
| **数据源档案**（源级，`scope: 'source'`） | 整个库/数据源的定位与跨表通用规范 | 一句话说明、适用/不适用场景、检索关键词、源级通用规则；**不含数据粒度**（后端硬约束）；多表源额外提供自动同步的「库内各表用途导航」 |
| **数据档案**（表级，`scope: 'table'`） | 单张表的业务含义与口径 | 一句话说明、数据粒度 `grain`（一行代表什么）、适用/不适用场景、检索关键词、表级规则（含可选 `sql` / `cases`）与字段快照 |

- **单表数据源（源内仅 1 张已添加表）**：源档案自动**共用唯一那张表的数据档案**，无需维护两份；源级历史规则保留在「源级补充说明」中并同时生效。
- **多表数据源**：源档案下方自动汇总各表的一句话用途（实时读取各表概述，不重复存第二份），点表名可直达该表档案。

### 2. 规则：统一列表 + 自由类型 `kind`

- 规则统一存储为数组，不再分固定桶。每条规则包含编号 `rules_id`、名称 `rules_name`、类型标签 `kind`、正文 `content` 等。
- `kind` 可自定义任意名称（默认「业务规则」），推荐类型为：**业务规则、计算公式、枚举场景、反问规则、连表规则、示例 SQL**。
- 来源字段 `origin`（`engineer` / `business`）保留在数据与工具参数里，界面不单独显示来源标签。

### 3. 生效模型：已批准规则 vs 待确认提案

- 只有已批准的概述与正式规则才会被 AI 执行；「待确认提案」里的内容批准前不生效。
- AI 提案（含工具提案、面板「AI 解析 / AI 总结成概述」、找表回溯提案）一律先进入 `pending`「待确认提案」，用户在侧边栏点「批准写入」「一键全部批准」或「驳回」；对话中用户明确同意后 AI 也可调用审批工具直接入库。
- 批准时才按 `max(rules_id)+1` 现场分配编号，驳回不占号；同名规则批准时更新原内容并保留编号。

### 4. 两个原生 Skill 与渐进式找表

插件注册两个原生 Skill（由宿主技能系统加载）：

- **渐进式规则披露（`src/rule-context.ts`）**：`@表` 预读直接附该表正式规则；`@数据源` 只预读源级正式规则与表概述（不一次性塞入全源表规则）；用 `datavoice_query` 查数时，工具自动识别本次 SQL/`tableId`/`tables` 涉及的表，在查询结果上方附上这些表与源级**已批准正式规则**（含暗号/话术、口径、枚举 `cases`、精简示例 SQL；不含概述与未批准 `pending`），并在末尾附一行核对提醒——无论 AI 用什么预设或是否主动调 `read_profile`，查哪张表就一定能拿到哪张表的规则。
- **`datavoice-table-matching`**（找表与规则执行）：用户 `@表` 时直接遵守预读注入的规则（不重复读档案）；`@数据源` 时直接用 `datavoice_query` 查数并遵守随结果附带的表级规则；未指定表时提炼核心关键词，检索 Top 候选概述 → 一次批量读取 2~3 张候选表完整规则对比 → 必要时一次批量样本验证 → 命中「反问规则」先向用户提问确认再取数。
- **`datavoice-rules-archive`**（规范沉淀与回溯自进化）：三分类写入过滤（`must_write` / `not_allowed` / `not_now`）、规则与概述归口，以及**克制触发**的回溯自进化——只在「高成本探索才找到表」「因概述写窄/误排除而错失表后绕路找回」或「用户在对话中补充/纠正了档案外的新信息」时才触发；绝不每次用表都回溯。

回溯自进化默认**不挂后台模型钩子、绝不额外消耗模型额度、绝不改动无关对话上下文**（对话内由 `datavoice-rules-archive` Skill 识别到上述场景后向你建议，你同意后才写进档案/待确认提案）。插件也提供了一个可选的后台增强开关 `backtrackAutoJudge`（默认 `false`）：只有显式设为 `true` 时，才会在回合结束后于后台做代码轨迹门禁与轻量模型裁判，通过后也只把补全建议放进「待确认提案」，绝不自动写入正式档案。

## 侧边栏面板功能一览

- **分组与搜索**：左侧可按「标签」（默认）、「类型」、「归属」分组筛选，支持搜索源/标签/表名；源列表与表列表各自带搜索框。
- **三栏与拖拽调宽**：分类筛选 / 源列表 / 表列表三栏之间的分隔条支持拖拽调宽（双击恢复默认宽度）；窗口较窄时隐藏分类栏。
- **表管理**：已同步表点击零重复同步；表行悬停「移除」需二次确认（点空白处取消，移除后不再自动加回）；「+ 拉取更多表」浮层支持按表名直接拉取或扫描源内表勾选，浮层不顶推现有表且点击外部自动关闭。源列表「移除」同样二次确认且移除源只注销配置、保留磁盘档案目录。
- **统一设置弹窗**：右上角「设置」一个入口内含「凭据设置」与「提问模板」两个 Tab。提问模板可自定义字段名（默认背景/目标/要求/输出）、顺序、预制模板按钮与各字段模板内容（支持 `{table}` / `{source}` 占位符），持久化保存；查询弹窗右上角「自定义字段/模板」也直达此处。
- **查询弹窗（`QuerySessionModal`）**：默认大纯文本输入框，点上方预制模板按钮（默认数据概况与质量 / 指标维度拆解 / 异常口径核查）自动填入模板文本后可自由修改；也可切到「字段模板」逐行编辑（支持增删行、输出格式快捷标签，留空或删除的行不写进提示词），实时预览最终提示词。上方展示动态最近工作区，支持「选择文件夹新建工作区」浏览本地目录添加，左右两栏分别选择工作区与历史对话（严格单选，自动拉取真实会话标题并过滤空会话）。

## AI 工具概览（10 个）

所有工具均为只读数据查询或受控档案/注册表写入，参数 `additionalProperties: false`。**完整参数、默认值、上限与返回结构见 [DESIGN.md](DESIGN.md) 第 4 节（唯一技术事实源）。**

| 工具 | 用途一句话 |
|---|---|
| `datavoice_query` | 只读查数：样本拉取、原生 SQL 下推（sqlite/pg/mysql/bq/clickhouse）或非 SQL 源内存 SQLite 批量 SQL |
| `datavoice_list_sources` | 列出全部已登记数据源（含连接参数脱敏信息与标签） |
| `datavoice_list_tables` | 列出指定数据源下的表（懒建档，最多前 200 张） |
| `datavoice_profile_overviews` | 按关键词打分召回 Top 候选表的轻量概述（支持 `limit`、`sourceId` 与 `zeroKeywordHit` 标记） |
| `datavoice_read_profile` | 读取单表、批量多张（`tableIds`）或源级数据档案（附带源级规则；单表源自动附带唯一表档案） |
| `datavoice_rule_propose` | 按三分类判断提交概述或规则提案到「待确认提案」（`must_write` 才入库待审） |
| `datavoice_rule_review` | 查询/批准/批量批准/驳回待审提案，或在用户同意后直接写入概述、规则与删除规则 |
| `datavoice_refresh_schema` | 重新探查指定表字段快照与样本，不覆盖已批准的规则与概述 |
| `datavoice_add_source` | 测试连接通过后登记数据源（支持 `tags` 标签写入） |
| `datavoice_remove_source` | 从注册表注销数据源（保留磁盘上已生成的档案目录） |

## BigQuery 与 Google 授权（本机与远程服务器均可用）

- **服务器优先免浏览器直连**：BigQuery 认证会自动识别本机 `gcloud` 登录态与服务账号（含 `~/.config/gcloud/application_default_credentials.json`、`legacy_credentials/*/adc.json`、`credentials.db` 中的 `service_account` 密钥，以及 `gcloud auth print-access-token` 兜底，自动查找 `~/google-cloud-sdk/bin/gcloud`）。服务账号按用途签发 `bigquery.readonly` 最小只读 JWT token，服务器无需打开浏览器。
- **服务账号 JSON 直连入口**：在「添加数据源 → BigQuery」卡片中点「使用服务账号 JSON 直连（免浏览器）」，粘贴 `service_account` JSON 密钥，后端会先实测换取 `bigquery.readonly` token 验证连通后才保存启用，失败会在卡片内明确显示原因。
- **远程 OAuth 粘贴回调**：OAuth 授权会话为非阻塞（不占用凭据指令队列，重试/取消立即生效）。通过公网域名访问远程服务器时，点击授权链接在本地浏览器登录后，若跳转地址 `http://127.0.0.1:...` 打不开，复制地址栏完整网址粘贴回面板「提交并完成授权」即可完成换 token。

## 按需安装的可选组件与第三方库说明

- **核心原则（必要时才安装）**：插件默认 dependencies 只有宿主已内置的 `@deepseek-ai/cosmokit` 与 `@deepseek-ai/schemastery`（合计约 0.2 MB）。`xlsx`（Excel 解析，约 7 MB）、`mysql2`（MySQL 连接器，约 2 MB）、`hyparquet`（Parquet 解析，约 0.3 MB）**一律不随生产包装入**（仅声明在 `devDependencies` 中供 CI 与开发者跑离线测试，`npm install @oh-summy/data-voice` 不会安装 `devDependencies`），绝不静默后台下载安装。
- **首次用到时提示安装**：只有当你真的导入 `.xlsx` / `.xls` 文件、连接 MySQL、或导入 `.parquet` 文件而本机尚未安装对应组件时，面板预览/探表提示区才会出现「首次使用该功能需要安装…」提示卡与「一键安装」按钮（也可以按提示在终端手动执行安装）。点按钮确认后，组件安装到数说独立目录 `<dataDir>/optional-deps`（默认 `~/.datavoice/optional-deps`），安装参数带 `--ignore-scripts` 禁执行第三方安装脚本，不改动插件包目录或宿主依赖树，装完无需重启自动重试读取。

- **默认绝不后台启动本地 PG**：插件配置 `autoStartLocalPg` 默认为 `false`，安装或重启插件只做只读的本地数据库文件扫描，**不会自动执行 `initdb` 或启动常驻 PostgreSQL 进程**。
- **显式触发的托管演示实例**：仅当用户在面板手动点击「扫描本地数据库」（或显式将 `autoStartLocalPg` 设为 `true`）且本机存在 `initdb`/`pg_ctl` 二进制时，插件才可能在 `<dataDir>/pgdata`（默认 `~/.datavoice/pgdata`）初始化演示实例（仅监听 `127.0.0.1`，端口优先 `5432`、被占用则用 `55432`）并灌入 `sales_dw`/`crm_prod` 演示库。如需停止可执行 `pg_ctl -D ~/.datavoice/pgdata stop`。
- **`xlsx` 组件的 CVE 披露**：仅当用户按需安装 Excel 支持时才会拉取 `xlsx@0.18.5`。npm registry 上的 SheetJS 冻结在 `0.18.5`（官方安全修复版 `0.19.3+` / `0.20.2+` 仅通过 `cdn.sheetjs.com` 分发而不在 npm 发布），因此 `npm audit` 会提示 CVE-2023-30533（原型污染）与 CVE-2024-22363（ReDoS）。本插件仅用其**解析用户在本机主动选择的 Excel 文件**（非网络远程暴露面）；请勿用「导入本地 Excel」打开来源不明的高风险文件。不使用 Excel 的用户完全不会安装它。

## 数据与凭据安全

- **只读 SQL 强制校验**：所有 SQL 经只读词法校验，拒绝写操作、DDL 与多语句注入；非 `sqlite`/`pg`/`mysql` 源在隔离内存 SQLite 中执行样本计算。
- **存储位置**：档案以纯 JSON 原子写入 `~/.datavoice/`（可通过配置 `dataDir` 修改）：源级 `workspaces/<tenant>/sources/<sourceId>/source-profile.json`，表级 `.../tables/<tableId>/profile.json`。AI 不直接读写磁盘文件，只能通过工具或受控面板指令传参，由后端在全局串行写锁内校验落盘。
- **展示快照**：`index.json` 仅作为客户端侧边栏的展示快照（只写数据目录 `dataDir/index.json` 单一文件，绝不写入用户工作区目录），不维护任何独立的概述/规则聚合索引数据库。
- **快照脱敏**：`index.json` 与前端快照中的连接参数会做密码脱敏；凭据统一走宿主凭据体系或本机凭据存储。

## 路线图

数据档案核心模型、统一规则与自定义类型、双通道审批、渐进式找表、@ 预读规则注入、渐进式表规则随查数附带、AI 概述优化与回溯自进化均已交付（v0.3.2 实现表级正式规则随 `datavoice_query` 自动附带与 `read_profile` tableId 规范化）。后续演进方向：数据档案版本对比与回滚、团队级共享审批协作流、跨源语义层指标目录。

## 许可

MIT。详细设计、存储契约、工具参数、Hook 机制与兼容说明见 [DESIGN.md](DESIGN.md)。