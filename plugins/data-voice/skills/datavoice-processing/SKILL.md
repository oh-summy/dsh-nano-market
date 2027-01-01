---
name: datavoice-processing
description: 数据清洗与加工处理方法论：处理重复记录、缺失值、异常值、测试脏数据、多表关联粒度膨胀、枚举不一致与时间口径错位，为分析准备干净可信的数据。当拿到 CSV/Excel/JSON 或数据库查询结果需要清洗、去重、补全、关联合并、字段标准化、粒度对齐或质量预检时使用。
license: MIT
metadata:
  version: "0.4.0"
---

# 数据加工处理（datavoice-processing）

## 定位与原则
把原始脏数据变成「口径干净、粒度统一、可以直接算指标」的数据集。核心原则：**保留事实、交代动作、不让清洗抹掉真实业务信号**。

## 何时使用 / 何时不用
- **使用**：表里有重复行、空值、极端值、测试数据；多张表要合并关联；日期时区混乱；枚举写法五花八门； JOIN 后金额翻倍；正式算指标前的数据质量排雷。
- **不用**：指标口径已经干净明确、只是算同比环比或拆解指标（用指标分析类方法）；单纯追问「为什么涨跌/根本原因是什么」（用深度洞察类方法）。

## 六条不可违反的铁律
1. **绝不改坏原始源**：清洗在只读查询子查询、临时内存表或新文件中完成，绝不原地覆盖业务数据库或用户唯一的原始文件。
2. **每个清洗动作必须可交代**：剔除了多少行、填补了多少个空值、合并了哪些枚举值、统一了什么时间口径——在交付说明里用一两句话写明，绝不静默删数据。
3. **先查已有口径再动手**：若当前环境有数说数据档案或用户提供的字段说明，先读正式规则（尤其是剔除规则、有效状态枚举、关联键说明），**档案规则优先级高于本 Skill 的任何通用默认经验**。
4. **全量与抽样严格分开**：有 SQL 引擎优先把清洗与聚合写成 SQL 下推到源库全量执行；只拿到抽样样本时，只能用来「看结构与定清洗规则」，算出的比率与总量必须标注为样本结果。
5. **关联后必须核对粒度**：任何多表 JOIN 之后、SUM 之前，先检查行数和金额合计是否被一对多放大。
6. **异常值先甄别再处置**：偏离分布的极值可能是录入错误，也可能是真实大促爆单或大客户——先查证据，不盲目删除或盖帽。

## 标准工作流（可按当前问题跳步，不必机械全走）
- [ ] **1. 结构体检**：确认一行代表什么（订单主单？订单明细？状态变更日志？）、主键候选、行列规模、时间跨度。可用脚本快速体检（见下）。
- [ ] **2. 识别粒度与重复**：区分「完全重复采集」「一单多明细行」「同一实体多次状态更新」三种重复成因，选择对应去重策略（见 [references/grain-and-dedup.md](references/grain-and-dedup.md)）。
- [ ] **3. 处置缺失、异常与测试数据**：先给缺失/异常找业务原因，再决定剔除、保留标记、填补还是单列一组（见 [references/missing-outliers-testdata.md](references/missing-outliers-testdata.md)）。
- [ ] **4. 时间、枚举与衍生字段对齐**：统一时区与统计窗口、按规则归并同义枚举、构造干净的分析维度与标签（见 [references/enum-and-feature.md](references/enum-and-feature.md)）。
- [ ] **5. 多表关联防膨胀**：先审计连接键唯一性与匹配率，再决定关联方式和预聚合位置（见 [references/join-and-time.md](references/join-and-time.md)）。
- [ ] **6. 清洗后复核**：对比清洗前后的行数、关键金额总和、核心分组占比变化。如果清洗让某项指标变化超过 5%，必须向用户解释是哪一步清洗带来的。

## 自带脚本（零依赖，Node 直接执行）
脚本用来「执行并读 JSON 结果」，无需把脚本源码读进上下文。参数详情可运行 `<脚本> --help`。

```bash
# 1) 表结构体检：缺失率、唯一值、分位数、Top 取值、指定主键的重复行数
node scripts/profile_table.mjs --input data.csv --key order_id

# 2) 关联前风险预检：左右连接键重复度、孤儿行数、JOIN 后膨胀倍数（支持 csv/json）
node scripts/join_audit.mjs --left orders.csv --right refunds.csv --on order_id
```
支持 `--input -`（或不传 `--input`）从 stdin 管道读取 CSV/JSON；若当前没有落盘文件，可先用环境里的查询工具把待检查子集导出为临时 CSV 再跑脚本，用完删除临时文件。

## 方法参考导航（按需读取，不必一次全读）
| 遇到的问题 | 读取文件 | 你能得到什么 |
|---|---|---|
| 主键不唯一、流水表去重、粒度分不清 | [references/grain-and-dedup.md](references/grain-and-dedup.md) | 三种重复成因辨别、窗口函数取最新记录模板、粒度对齐法 |
| 空值填不填 0、离群值删不删、测试单怎么识别 | [references/missing-outliers-testdata.md](references/missing-outliers-testdata.md) | 缺失归因与偏差对照表、极值甄别清单、测试数据识别特征 |
| 多表合并怕 SUM 翻倍、跨表口径时间对不齐 | [references/join-and-time.md](references/join-and-time.md) | 预聚合模板、关联类型业务选择、时区与自然周对齐规范 |
| 枚举值乱、要构造分层标签或衍生时间字段 | [references/enum-and-feature.md](references/enum-and-feature.md) | 枚举归并防坑、分箱策略、常用衍生指标构造思路 |

## 常见错误纠正
- **错：看见空值就 `COALESCE(x, 0)`** → 正：未发生的业务（如未退款金额是 0，但未签收订单的运输时长不是 0）才可填 0；未发生的事件度量填 0 会把平均值拉低。
- **错：JOIN 后直接 SUM** → 正：先跑关联预检脚本或核对关联前后行数，一对多子表先预聚合再关联。
- **错：清洗规则一套用到底** → 正：剔除规则属于业务口径（例如什么算有效订单），有数据档案规则时一律以档案规则为准。

## 环境增强：与数说数据档案联动（仅当工具列表存在 `datavoice_query` 时）
数说核心联动规则已直接内联在下面，**无需预先去 `read` 任何联动文件**即可开算（`references/data-profile-integration.md`，即 [references/data-profile-integration.md](references/data-profile-integration.md)，仅供复杂多表口径排障时按需选读，切勿为此多花一轮工具调用，也切勿重复调 `skill` 重读本正文）：
- **一次查齐，禁止翻原始文件**：优先一次 `datavoice_query` 传 `queries: [{name, sql}, ...]` 批量 5~15 条聚合 SQL 拿齐口径；严禁用 `bash`/`read` 去翻底层 CSV/Excel 原始文件数行数。`results[]` 每项字段是 **`r.name`（等同 `r.label`）**、`r.columns`、`r.rows`、`r.scope`、`r.error`，直接 `for (const r of q.results) r.error ? inspect(r.name, r.error) : inspect(r.name, r.rows)`。
- **正式规则自动到位（含 PTC）**：已 `@` 的规则已在预读里，无需 `read_profile` 重读；未预读表的规则由插件在你调用 `datavoice_query` 后自动补注入到后续上下文（PTC 下走官方 `deferContext`），同表规则全会话只发一次——看到补充规则块直接遵守暗号/话术、公式与枚举口径即可，无需自己 inspect `rulesContext`。
- **反问与输出纪律**：反问规则仅当问题本身缺少关键统计对象（如完全没说时间的「生意好不好」）才先确认；用户已给出明确指标/时间窗/维度时**直接按默认口径算完出结论**，末尾一行注明口径假设即可，严禁抛口径问卷。报告用业务语言（结论先行、紧凑表格，**不写 `scope`/`rulesContext`/工具函数名等内部黑话**，也不主动向用户推销「是否沉淀规则提案」，用户明确要求除外）。
- **脚本代替心算（PTC 用绝对路径 + stdin 直喂 JSON）**：`skill` 返回对象的路径字段是 **`s.resourceBase.path`**（不在 `s.content` 里，首次调用 `skill` 时就顺手存下，无需为找路径再调一次 `skill`）。把 `datavoice_query` 返回的 JSON 行数组直接通过 `--input -` 管道喂给脚本（无需写临时 CSV）：
  ```js
  const { execFileSync } = await import('node:child_process');
  const dir = s.resourceBase.path; // s 为第一次 skill() 的返回值
  const out = execFileSync(process.execPath, [dir + '/scripts/profile_table.mjs', '--key', 'order_id', '--input', '-'], { input: JSON.stringify(rows), encoding: 'utf8' });
  // 必须用 process.execPath（当前 Node 绝对路径），裸写 'node' 在 PTC 沙箱可能 ENOENT
  inspect(JSON.parse(out));
  ```

- **首次 skill() 与首批探测 SQL 合并在同一个 run_code 执行（严禁伪造路径对象）**：宿主 PTC 在同一会话共享持久 VM context。第 1 步在同一个 run_code 里先写 `const sk = await tools.skill({ name: "本Skill名" }); inspect(sk.content.slice(0, 6000)); globalThis.__dvSkillDir = sk.resourceBase?.path;`，**紧接着在同一段代码里立刻调 `await tools.datavoice_query(...)` 发出首批批量探测 SQL 并 inspect 结果**——不用单独多花一整轮只加载 Skill；脚本目录永远取真实返回的 `sk.resourceBase.path`（**严禁手写 `/Users/...` 等猜测路径构造假的 `{ resourceBase: ... }` 对象**）。后续所有脚本路径直接读 `globalThis.__dvSkillDir`，**严禁再次 `await tools.skill(...)` 重读同一 Skill**。查询结果按业务名存进 `globalThis.__dvData`（如 `globalThis.__dvData.monthly = q.results.find(x => x.name === "monthly")?.rows`），不要用 `r/r2/r3` 裸变量名跨步传递。结果输出推荐 `for (const r of q.results) r.error ? inspect(r.name, r.error) : inspect(r.name, r.rows)`（只有 `r.scope === "sample"` 时才额外标注样本截断，不必每次打印 `full`）。
- **口径与数据质量双重防坑（实测复盘沉淀）**：① **未看到表级规则前先做枚举探测，不要盲猜过滤口径**：当用户只 `@数据源` 时，第一批 SQL 结果返回后插件才自动补注入各表正式规则——因此首批聚合 SQL 应优先用 `GROUP BY 状态列` 拿各状态笔数与金额分布（如 `SELECT order_status, COUNT(*) n, SUM(pay_amount) amt FROM orders GROUP BY order_status`），拿到下一步自动补注的规则后按规则套口径，避免先按猜的过滤条件算出错误基数。② **质量异常严禁「数量相近合理化」**：发现异常现象（如「部分已支付/已完成订单没有支付流水」「成功退款但订单状态未同步」「字段非空却不在枚举内」）时，**必须追加一条按状态维度分组交叉核对的 SQL**（例如 `SELECT o.order_status, COUNT(*) FROM orders o LEFT JOIN ... WHERE ... GROUP BY o.order_status`）查清每种状态下各有多少异常记录，再如实报告；**严禁因为「异常总数与待付款单数差不多」就推断「属正常业务留痕」一笔带过**。抽样子查询报 `no such column` 时先对照返回的错误信息检查列名拼写再查。
- **开放宽泛问题控步数（3~5 步内出结论）**：用户只问「生意怎么样 / 帮我看看这个数据」等极宽泛开放问题时二选一——要么一句话简短确认最想看哪个方面；要么直接做**轻量快速概览**（第 1 步并行加载 Skill + 1 次批量 `queries` 拿时间范围/月度成交额订单量/渠道分布/退款概况，第 2 步在一个 `run_code` 里循环跑脚本算环比与 Top 变化贡献，第 3 步输出精炼结论 + 2 个可继续下钻方向）。**严禁为一句话开放题做十几步全表地毯式穷举**（不追中位数/周度/明细清单/所有指标全跑一遍）。
- **脚本参数速查（免跑 `--help`）**：`metric_calc.mjs` 四种模式参数：① `--mode compare --period <期间列> --value <值列> [--group <分组列>] [--cur <本期值>]`；② `--mode ratio --num <分子列> --den <分母列> [--group <分组列>]`；③ `--mode pareto --value <数值列> [--label <名称列>]`；④ `--mode cohort --cohort <首购队列列> --period <活动期列> --users <活跃数列>`。**`--period` 的值直接用数据里的 ISO 字符串（如 `2026-11`）或数字，不要改写成 `Sep`/`Dec` 等英文缩写**（字典序会把 `Dec` 排到 `Sep` 前面导致错期）；多个指标/分组要算时写在**同一个 `run_code` 的 `for` 循环**里一次跑完并汇总成一张紧凑对象再 `inspect`，不要拆成好几个 step。
