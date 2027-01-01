---
name: datavoice-analysis
description: 业务指标分析与度量诊断方法论：指标口径核对、同比环比与基期可比性、比率加权聚合、量价与结构分解、转化漏斗、同期群留存复购、帕累托集中度分析。当需要衡量业务现状、计算核心指标、对比周期变化、拆解转化漏斗、分析客户留存复购或盘点渠道商品份额时使用。
license: MIT
metadata:
  version: "0.4.0"
---

# 指标与业务分析（datavoice-analysis）

## 定位与原则
把干净的数据变成「可比、口径严谨、能衡量现状与趋势」的业务指标。核心原则：**口径先行、基期可比、加权算率、分母透明**。

## 何时使用 / 何时不用
- **使用**：算 GMV/营收/客单价/转化率/留存率/复购率等核心指标；做同比环比与周期对比；拆量价与渠道份额；看漏斗转化、留存 Cohort、头部集中度。
- **不用**：原始表还很脏需要先去重补缺关联（先用数据加工类方法）；明确要追根因、排除混杂因素或评估活动真实因果效果（用深度洞察类方法）。

## 六条不可违反的铁律
1. **口径五要素先写清**：给出任何指标数字时，心中（或报告口径行里）明确「度量字段 + 聚合方式 + 过滤条件 + 分组粒度 + 时间窗口」五要素。口径没定就动手算，算得再精确也是错数。
2. **存量绝不相加，流量才可累加**：库存、账户余额、在线人数、期末客户总数是「时点存量」，跨天只能取期末或均值，绝不能 `SUM`；订单数、成交额是「时期流量」，可以在时间轴累加。
3. **比率必须分子分母分别汇总后再相除**：`SUM(分子) / SUM(分母)`，严禁 `AVG(比率)`（小样本组会把比率平均拉歪）。分母为 0 时结果为「无意义/不适用（分母为 0）」，**绝不写 0%**。
4. **百分点与百分比严格区分**：转化率从 2.0% 变为 3.0%，必须写成「**上升 1 个百分点（相对提升 50%）**」，绝不能写成「上升了 1%」。
5. **全量精确优先，样本结果标明身份**：能用 SQL 在源库全量算（如数说的 `scope="full"`）就不拿抽样数据算总数；拿到抽样结果时只用于看分布与比例趋势，并在数字旁明确标注「样本估计」。
6. **档案口径高于默认口径**：有效订单状态、退款口径、客单价分子是否含运费等优先查数据档案正式规则；档案没写时默认采用最常用业务口径直接计算，并在报告口径行注明假设（仅当缺失口径会导致无法确定统计对象时才先问）。

## 标准分析工作流
- [ ] **1. 对齐口径与基期**：明确时间窗口是否完整（本月没过完不要直接跟整月比）、统计字段与过滤条件（见 [references/definitions-and-periods.md](references/definitions-and-periods.md)）。
- [ ] **2. 算清整体与变化**：算出当期值、上期/去年同期值、绝对变化量与相对变化率（见 [references/definitions-and-periods.md](references/definitions-and-periods.md) 与 [references/decomposition-concentration.md](references/decomposition-concentration.md)）。
- [ ] **3. 结构拆解找重心**：拆份额、量价、集中度，看变化来自「哪一块变大/变小了」还是「各块都在变」（见 [references/decomposition-concentration.md](references/decomposition-concentration.md)）。
- [ ] **4. 效率与留存指标**：涉及转化链路或复购留存时，按同批次口径计算漏斗与 Cohort（见 [references/funnel-and-cohort.md](references/funnel-and-cohort.md) 与 [references/ratios-and-distribution.md](references/ratios-and-distribution.md)）。
- [ ] **5. 交叉验证合理性**：用第二种口径或相邻指标印证结论（例如 GMV 涨了但毛利跌没跌？订单数涨了但客单价跌了多少？），不自相矛盾。

## 自带脚本（零依赖，Node 直接执行）
用于把多组数字算准、算快，输出 JSON 直接阅读，无需把脚本源码读进上下文。参数详情运行 `<脚本> --help`。

```bash
# 1) 期间对比（自动算总变化与各组对总变动的贡献率，按拖累从大到小排序）
node scripts/metric_calc.mjs --mode compare --input monthly.csv --period month --group channel --value gmv

# 2) 严格加权比率（杜绝 AVG(比率) 误用，支持按组分组）
node scripts/metric_calc.mjs --mode ratio --input funnel.csv --num paid_cnt --den uv_cnt --group channel

# 3) 帕累托集中度与 Top 份额
node scripts/metric_calc.mjs --mode pareto --input sku_sales.csv --label sku --value revenue

# 4) 同期群留存率矩阵
node scripts/metric_calc.mjs --mode cohort --input cohorts.csv --cohort first_month --period active_month --users active_users
```

## 方法参考导航（按需读取）
| 要分析的问题 | 读取文件 | 关键收获 |
|---|---|---|
| 同比环比怎么选、比率怎么加权、分位数怎么看 | [references/definitions-and-periods.md](references/definitions-and-periods.md) | 存量/流量区分、基期错位处理、加权比率与百分点、分位数口径 |
| 转化漏斗怎么算才准、各层流失怎么定位 | [references/funnel-and-cohort.md](references/funnel-and-cohort.md) | 同批次漏斗、环节耗时 P50/P90、滚动漏斗与截面漏斗区别 |
| 留存/复购怎么度量、Cohort 矩阵怎么读 | [references/ratios-and-distribution.md](references/ratios-and-distribution.md) | 首购口径 vs 滚动窗口、复购率分母陷阱、Cohort 趋平点与间隔分布 |
| 量价怎么拆、集中度与帕累托怎么判断健康度 | [references/decomposition-concentration.md](references/decomposition-concentration.md) | 量价结构分解公式逻辑、CRn 集中度、长尾与头部风险解读 |

## 常见错误纠正
- **错：把各渠道的转化率求平均当全站转化率** → 正：全站总下单数 ÷ 全站总访客数（大渠道权重大，不能被 100 个小访客渠道平均掉）。
- **错：用「当期有订单客户数 ÷ 当期订单关联客户数」算复购** → 正：复购分母是「在窗口期或队列期内有购买资格的全部客户（或首购客户数）」，分子是其中购买 ≥2 次的客户数。
- **错：分母为 0 时报 0% 转化率** → 正：没有访客却算下单转化率是分母为 0（无意义），写「样本期无流量」而不是「0%」。
- **错：拿当天 10 点的实时成交额对比昨天全天** → 正：同时刻对比（昨天 0~10 点 vs 今天 0~10 点）或完整日对比，并在开头说明截断口径。

## 环境增强：与数说数据档案联动（仅当工具列表存在 `datavoice_query` 时）
数说核心联动规则已直接内联在下面，**无需预先去 `read` 任何联动文件**即可开算（`references/data-profile-integration.md`，即 [references/data-profile-integration.md](references/data-profile-integration.md)，仅供复杂多表口径排障时按需选读，切勿为此多花一轮工具调用，也切勿重复调 `skill` 重读本正文）：
- **一次查齐，禁止翻原始文件**：优先一次 `datavoice_query` 传 `queries: [{name, sql}, ...]` 批量 5~15 条聚合 SQL 拿齐口径；严禁用 `bash`/`read` 去翻底层 CSV/Excel 原始文件数行数。`results[]` 每项字段是 **`r.name`（等同 `r.label`）**、`r.columns`、`r.rows`、`r.scope`、`r.error`，直接 `for (const r of q.results) r.error ? inspect(r.name, r.error) : inspect(r.name, r.rows)`。
- **正式规则自动到位（含 PTC）**：已 `@` 的规则已在预读里，无需 `read_profile` 重读；未预读表的规则由插件在你调用 `datavoice_query` 后自动补注入到后续上下文（PTC 下走官方 `deferContext`），同表规则全会话只发一次——看到补充规则块直接遵守暗号/话术、公式与枚举口径即可，无需自己 inspect `rulesContext`。
- **反问与输出纪律**：反问规则仅当问题本身缺少关键统计对象（如完全没说时间的「生意好不好」）才先确认；用户已给出明确指标/时间窗/维度时**直接按默认口径算完出结论**，末尾一行注明口径假设即可，严禁抛口径问卷。报告用业务语言（结论先行、紧凑表格，**不写 `scope`/`rulesContext`/工具函数名等内部黑话**，也不主动向用户推销「是否沉淀规则提案」，用户明确要求除外）。
- **脚本代替心算（PTC 用绝对路径 + stdin 直喂 JSON）**：`skill` 返回对象的路径字段是 **`s.resourceBase.path`**（不在 `s.content` 里，首次调用 `skill` 时就顺手存下，无需为找路径再调一次 `skill`）。把 `datavoice_query` 返回的 JSON 行数组直接通过 `--input -` 管道喂给脚本（无需写临时 CSV）：
  ```js
  const { execFileSync } = await import('node:child_process');
  const dir = s.resourceBase.path; // s 为第一次 skill() 的返回值
  const out = execFileSync(process.execPath, [dir + '/scripts/metric_calc.mjs', '--mode', 'compare', '--period', 'ym', '--value', 'gmv', '--input', '-'], { input: JSON.stringify(rows), encoding: 'utf8' });
  // 必须用 process.execPath（当前 Node 绝对路径），裸写 'node' 在 PTC 沙箱可能 ENOENT；compare 示例加 '--cur','2026-11'（含不完整尾月数据时加 '--cur', '2026-11' 指定最近完整月为末期，脚本自动取上一期对比，无需手截数组）
  inspect(JSON.parse(out));
  ```

- **首次 skill() 与首批探测 SQL 合并在同一个 run_code 执行（严禁伪造路径对象）**：宿主 PTC 在同一会话共享持久 VM context。第 1 步在同一个 run_code 里先写 `const sk = await tools.skill({ name: "本Skill名" }); inspect(sk.content.slice(0, 6000)); globalThis.__dvSkillDir = sk.resourceBase?.path;`，**紧接着在同一段代码里立刻调 `await tools.datavoice_query(...)` 发出首批批量探测 SQL 并 inspect 结果**——不用单独多花一整轮只加载 Skill；脚本目录永远取真实返回的 `sk.resourceBase.path`（**严禁手写 `/Users/...` 等猜测路径构造假的 `{ resourceBase: ... }` 对象**）。后续所有脚本路径直接读 `globalThis.__dvSkillDir`，**严禁再次 `await tools.skill(...)` 重读同一 Skill**。查询结果按业务名存进 `globalThis.__dvData`（如 `globalThis.__dvData.monthly = q.results.find(x => x.name === "monthly")?.rows`），不要用 `r/r2/r3` 裸变量名跨步传递。结果输出推荐 `for (const r of q.results) r.error ? inspect(r.name, r.error) : inspect(r.name, r.rows)`（只有 `r.scope === "sample"` 时才额外标注样本截断，不必每次打印 `full`）。
- **口径与数据质量双重防坑（实测复盘沉淀）**：① **未看到表级规则前先做枚举探测，不要盲猜过滤口径**：当用户只 `@数据源` 时，第一批 SQL 结果返回后插件才自动补注入各表正式规则——因此首批聚合 SQL 应优先用 `GROUP BY 状态列` 拿各状态笔数与金额分布（如 `SELECT order_status, COUNT(*) n, SUM(pay_amount) amt FROM orders GROUP BY order_status`），拿到下一步自动补注的规则后按规则套口径，避免先按猜的过滤条件算出错误基数。② **质量异常严禁「数量相近合理化」**：发现异常现象（如「部分已支付/已完成订单没有支付流水」「成功退款但订单状态未同步」「字段非空却不在枚举内」）时，**必须追加一条按状态维度分组交叉核对的 SQL**（例如 `SELECT o.order_status, COUNT(*) FROM orders o LEFT JOIN ... WHERE ... GROUP BY o.order_status`）查清每种状态下各有多少异常记录，再如实报告；**严禁因为「异常总数与待付款单数差不多」就推断「属正常业务留痕」一笔带过**。抽样子查询报 `no such column` 时先对照返回的错误信息检查列名拼写再查。
- **开放宽泛问题控步数（3~5 步内出结论）**：用户只问「生意怎么样 / 帮我看看这个数据」等极宽泛开放问题时二选一——要么一句话简短确认最想看哪个方面；要么直接做**轻量快速概览**（第 1 步并行加载 Skill + 1 次批量 `queries` 拿时间范围/月度成交额订单量/渠道分布/退款概况，第 2 步在一个 `run_code` 里循环跑脚本算环比与 Top 变化贡献，第 3 步输出精炼结论 + 2 个可继续下钻方向）。**严禁为一句话开放题做十几步全表地毯式穷举**（不追中位数/周度/明细清单/所有指标全跑一遍）。
- **脚本参数速查（免跑 `--help`）**：`metric_calc.mjs` 四种模式参数：① `--mode compare --period <期间列> --value <值列> [--group <分组列>] [--cur <本期值>]`；② `--mode ratio --num <分子列> --den <分母列> [--group <分组列>]`；③ `--mode pareto --value <数值列> [--label <名称列>]`；④ `--mode cohort --cohort <首购队列列> --period <活动期列> --users <活跃数列>`。**`--period` 的值直接用数据里的 ISO 字符串（如 `2026-11`）或数字，不要改写成 `Sep`/`Dec` 等英文缩写**（字典序会把 `Dec` 排到 `Sep` 前面导致错期）；多个指标/分组要算时写在**同一个 `run_code` 的 `for` 循环**里一次跑完并汇总成一张紧凑对象再 `inspect`，不要拆成好几个 step。
