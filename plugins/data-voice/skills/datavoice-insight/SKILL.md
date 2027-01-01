---
name: datavoice-insight
description: 深度业务洞察与归因推断方法论：假设驱动验证、多维贡献归因下钻、辛普森悖论与结构效应识别、周期异常剥离、相关与回归混杂控制、准实验因果推断（对照与双重差分）、客户分群画像与审慎趋势预测。当需要回答指标为什么涨跌、活动是否真有效、哪些因素在驱动结果或未来可能怎样时使用。
license: MIT
metadata:
  version: "0.4.0"
---

# 深度洞察与归因推断（datavoice-insight）

## 定位与原则
透过指标现象找真实驱动原因、识别假象、推断「如果做某个动作会有什么结果」。核心原则：**假设先行、证据闭环、区分相关与因果、诚实标注不确定性**。宁可明确说「现有数据只能证明相关、还不能下因果结论」，也不编造一个自信的因果故事。

## 何时使用 / 何时不用
- **使用**：诊断营收/转化/留存为什么异常涨跌；评估促销、投放、改版、定价的真实增量效果；挖掘影响客户流失或复购的关键因素；做客户分群画像指导策略；基于趋势做短期情景预判。
- **不用**：只需要核对基础指标定义、算同比环比或清洗表结构（用指标分析或数据加工类方法）；未做任何数据验证就要求直接给一个主观归因故事（那只是在编故事，必须先用查询取证）。

## 七条不可违反的铁律
1. **先提假设再查数，不做「数据淘金」**：分析复杂原因时，先列出 2~4 个基于业务机理的可验证假设，再针对假设拉数据验证/证伪。纯靠把几百个维度排列组合试一遍总能撞上巧合（多重检验假阳性），不可靠。
2. **相关不等于因果**：两个指标同步涨跌，可能是因为共同受第三个因素驱动（如季节、节假日、整体预算），也可能方向相反（结果影响了原因）。下因果结论前必须有对照或排除混杂证据。
3. **抓主因看贡献度，不只看跌幅百分比**：小渠道跌 50% 和大渠道跌 5%，哪个是元凶？算对总体变动的**拉动贡献（百分点/绝对贡献额）**，别拿最大百分比跌幅当头条。
4. **样本量与时间窗不足时，直接说「证据不够」**：3 笔转化的差异不显著、活动才跑了 2 天还没跨完一个周末周期，此时最正确的结论是「当前信号未达可下结论的置信标准，建议观察至 X 日」，而不是硬判「有效/无效」。
5. **历史相关不能当无条件下因果外推**：回归系数、历史规律只在原数据覆盖的业务环境（渠道结构、价格区间、宏观周期）内成立，环境突变时外推失效。
6. **对外预测一律标注「预测值」且给区间**：预测不是既成事实，必须给出核心假设与合理波动区间（如基准/乐观/保守情景）。
7. **行动建议必须锚定证据强度**：区分「高置信建议（多项证据交叉验证）」「试验性建议（方向合理但需小范围 A/B 验证）」和「仅线索待查」。

## 洞察工作流
- [ ] **1. 定义问题与边界**：明确要解释的现象（什么指标、哪段时间、与什么基准相比的变化）和时间范围。
- [ ] **2. 排除假异动**：检查是否为节假日/周末错位、未走完周期、统计口径变更或数据缺失延迟造成（见 [references/anomaly-and-periodicity.md](references/anomaly-and-periodicity.md)）。
- [ ] **3. 提出候选假设并拆解归因**：列出 2~4 个候选原因，沿维度树做贡献度下钻与反证（见 [references/hypothesis-and-attribution.md](references/hypothesis-and-attribution.md)）。
- [ ] **4. 深挖驱动与因果证据**：需要验证「X 是否真的导致 Y」时，按证据强度升级方法（分层对比 → 回归控制混杂 → 准实验/双重差分，见 [references/drivers-and-causality.md](references/drivers-and-causality.md)）。
- [ ] **5. 分群洞察或趋势预判**：如果结论因人群而异，做行为分群画像；如果面向未来，做带假设和区间的情景外推（见 [references/segmentation-and-forecast.md](references/segmentation-and-forecast.md)）。
- [ ] **6. 组织洞察交付**：按「一句话核心结论 → 3 条以内关键证据（附数字）→ 排除掉的备选解释 → 建议动作与下一步验证方式 → 不确定性边界」输出，不写流水账式的数据罗列。

## 自带脚本（零依赖，Node 直接执行）
模型负责提出假设与解释业务含义，**数学计算交给脚本精确完成**（不把脚本源码读进上下文）。运行 `<脚本> --help` 查看完整参数。

```bash
# 1) 相关系数初筛（Pearson + Spearman 双矩阵）
node scripts/stats_helper.mjs --mode corr --input factors.csv --cols revenue,price,visitors,ctr,discount_rate

# 2) 多元线性回归（控制混杂变量估计净效应，样本不足或共线自动拒绝硬算）
node scripts/stats_helper.mjs --mode regress --input panel.csv --y revenue --x price,visitors,discount_rate,holiday_flag

# 3) 分组描述统计对比（分组均值、中位数、标准差、样本数）
node scripts/stats_helper.mjs --mode group --input users.csv --group group_label --value ltv_30d
```

## 方法参考导航（按需读取）
| 洞察任务 | 读取文件 | 核心工具 |
|---|---|---|
| 异常涨跌定位、提出假设并逐层验证、排除辛普森悖论 | [references/hypothesis-and-attribution.md](references/hypothesis-and-attribution.md) | 假设验证闭环、贡献度下钻、辛普森悖论拆解、反证追问 |
| 区分周期噪音与真异动、极端日期对齐 | [references/anomaly-and-periodicity.md](references/anomaly-and-periodicity.md) | 同星期基线、波动区间判定、节假日错位剥离、异常贡献拆解 |
| 找驱动因素、控制混杂、评估活动/改版真实效果 | [references/drivers-and-causality.md](references/drivers-and-causality.md) | 混杂与对撞偏差、回归解释规范、实验显著性、双重差分 DID 与基线外推 |
| 客户分层分群、RFM/行为画像、趋势外推与情景预测 | [references/segmentation-and-forecast.md](references/segmentation-and-forecast.md) | 动作导向分群、群体命名与画像回算、移动平均/趋势外推、三情景预测 |

## 常见错误纠正
- **错：把每个影响因素都看了一遍然后全列出来当原因** → 正：收敛到能解释 70% 以上变动的前 1~3 个主因，次要因素一笔带过，避免「全面但抓不住重点」。
- **错：活动期比上周多卖了 50 万就宣布活动带来 50 万增量** → 正：扣除自然基线（不做活动本来也能卖的部分）与活动后回落（提前消费透支），并计入让利成本（见因果评估参考）。
- **错：把高共线的两个投放渠道同时放进回归，看系数一正一负就解读业务** → 正：两个渠道预算长期同涨同跌时，回归系数符号是数值不稳定的产物；先做渠道合并或主成分/择一处理，再解释。
- **错：看到「高付费用户流失少」就建议「给用户发无门槛大额红包提升 LTV」** → 正：付费多和留存高是同一批核心用户特征，发红包给低活用户不一定让他们变成高留存用户（混淆了「筛选效应」与「干预效应」）——建议先做小流量补贴实验验证。

## 环境增强：与数说数据档案联动（仅当工具列表存在 `datavoice_query` 时）
数说核心联动规则已直接内联在下面，**无需预先去 `read` 任何联动文件**即可开算（`references/data-profile-integration.md`，即 [references/data-profile-integration.md](references/data-profile-integration.md)，仅供复杂多表口径排障时按需选读，切勿为此多花一轮工具调用，也切勿重复调 `skill` 重读本正文）：
- **一次查齐，禁止翻原始文件**：优先一次 `datavoice_query` 传 `queries: [{name, sql}, ...]` 批量 5~15 条聚合 SQL 拿齐口径；严禁用 `bash`/`read` 去翻底层 CSV/Excel 原始文件数行数。`results[]` 每项字段是 **`r.name`（等同 `r.label`）**、`r.columns`、`r.rows`、`r.scope`、`r.error`，直接 `for (const r of q.results) r.error ? inspect(r.name, r.error) : inspect(r.name, r.rows)`。
- **正式规则自动到位（含 PTC）**：已 `@` 的规则已在预读里，无需 `read_profile` 重读；未预读表的规则由插件在你调用 `datavoice_query` 后自动补注入到后续上下文（PTC 下走官方 `deferContext`），同表规则全会话只发一次——看到补充规则块直接遵守暗号/话术、公式与枚举口径即可，无需自己 inspect `rulesContext`。
- **反问与输出纪律**：反问规则仅当问题本身缺少关键统计对象（如完全没说时间的「生意好不好」）才先确认；用户已给出明确指标/时间窗/维度时**直接按默认口径算完出结论**，末尾一行注明口径假设即可，严禁抛口径问卷。报告用业务语言（结论先行、紧凑表格，**不写 `scope`/`rulesContext`/工具函数名等内部黑话**，也不主动向用户推销「是否沉淀规则提案」，用户明确要求除外）。
- **脚本代替心算（PTC 用绝对路径 + stdin 直喂 JSON）**：`skill` 返回对象的路径字段是 **`s.resourceBase.path`**（不在 `s.content` 里，首次调用 `skill` 时就顺手存下，无需为找路径再调一次 `skill`）。把 `datavoice_query` 返回的 JSON 行数组直接通过 `--input -` 管道喂给脚本（无需写临时 CSV）：
  ```js
  const { execFileSync } = await import('node:child_process');
  const dir = s.resourceBase.path; // s 为第一次 skill() 的返回值
  const out = execFileSync(process.execPath, [dir + '/scripts/stats_helper.mjs', '--mode', 'group', '--group', 'channel', '--value', 'gmv', '--input', '-'], { input: JSON.stringify(rows), encoding: 'utf8' });
  // 必须用 process.execPath（当前 Node 绝对路径），裸写 'node' 在 PTC 沙箱可能 ENOENT
  inspect(JSON.parse(out));
  ```

- **首次 skill() 与首批探测 SQL 合并在同一个 run_code 执行（严禁伪造路径对象）**：宿主 PTC 在同一会话共享持久 VM context。第 1 步在同一个 run_code 里先写 `const sk = await tools.skill({ name: "本Skill名" }); inspect(sk.content.slice(0, 6000)); globalThis.__dvSkillDir = sk.resourceBase?.path;`，**紧接着在同一段代码里立刻调 `await tools.datavoice_query(...)` 发出首批批量探测 SQL 并 inspect 结果**——不用单独多花一整轮只加载 Skill；脚本目录永远取真实返回的 `sk.resourceBase.path`（**严禁手写 `/Users/...` 等猜测路径构造假的 `{ resourceBase: ... }` 对象**）。后续所有脚本路径直接读 `globalThis.__dvSkillDir`，**严禁再次 `await tools.skill(...)` 重读同一 Skill**。查询结果按业务名存进 `globalThis.__dvData`（如 `globalThis.__dvData.monthly = q.results.find(x => x.name === "monthly")?.rows`），不要用 `r/r2/r3` 裸变量名跨步传递。结果输出推荐 `for (const r of q.results) r.error ? inspect(r.name, r.error) : inspect(r.name, r.rows)`（只有 `r.scope === "sample"` 时才额外标注样本截断，不必每次打印 `full`）。
- **口径与数据质量双重防坑（实测复盘沉淀）**：① **未看到表级规则前先做枚举探测，不要盲猜过滤口径**：当用户只 `@数据源` 时，第一批 SQL 结果返回后插件才自动补注入各表正式规则——因此首批聚合 SQL 应优先用 `GROUP BY 状态列` 拿各状态笔数与金额分布（如 `SELECT order_status, COUNT(*) n, SUM(pay_amount) amt FROM orders GROUP BY order_status`），拿到下一步自动补注的规则后按规则套口径，避免先按猜的过滤条件算出错误基数。② **质量异常严禁「数量相近合理化」**：发现异常现象（如「部分已支付/已完成订单没有支付流水」「成功退款但订单状态未同步」「字段非空却不在枚举内」）时，**必须追加一条按状态维度分组交叉核对的 SQL**（例如 `SELECT o.order_status, COUNT(*) FROM orders o LEFT JOIN ... WHERE ... GROUP BY o.order_status`）查清每种状态下各有多少异常记录，再如实报告；**严禁因为「异常总数与待付款单数差不多」就推断「属正常业务留痕」一笔带过**。抽样子查询报 `no such column` 时先对照返回的错误信息检查列名拼写再查。
- **开放宽泛问题控步数（3~5 步内出结论）**：用户只问「生意怎么样 / 帮我看看这个数据」等极宽泛开放问题时二选一——要么一句话简短确认最想看哪个方面；要么直接做**轻量快速概览**（第 1 步并行加载 Skill + 1 次批量 `queries` 拿时间范围/月度成交额订单量/渠道分布/退款概况，第 2 步在一个 `run_code` 里循环跑脚本算环比与 Top 变化贡献，第 3 步输出精炼结论 + 2 个可继续下钻方向）。**严禁为一句话开放题做十几步全表地毯式穷举**（不追中位数/周度/明细清单/所有指标全跑一遍）。
- **脚本参数速查（免跑 `--help`）**：`metric_calc.mjs` 四种模式参数：① `--mode compare --period <期间列> --value <值列> [--group <分组列>] [--cur <本期值>]`；② `--mode ratio --num <分子列> --den <分母列> [--group <分组列>]`；③ `--mode pareto --value <数值列> [--label <名称列>]`；④ `--mode cohort --cohort <首购队列列> --period <活动期列> --users <活跃数列>`。**`--period` 的值直接用数据里的 ISO 字符串（如 `2026-11`）或数字，不要改写成 `Sep`/`Dec` 等英文缩写**（字典序会把 `Dec` 排到 `Sep` 前面导致错期）；多个指标/分组要算时写在**同一个 `run_code` 的 `for` 循环**里一次跑完并汇总成一张紧凑对象再 `inspect`，不要拆成好几个 step。
