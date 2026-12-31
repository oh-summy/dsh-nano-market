# 数说（DataVoice）0.4.0 多轮代码审查与多模型实测档案

> 记录时间：2026-12-31 至 2027-01-01（跨夜完成全部审查与验收）  
> 评测包版本：`@oh-summy/data-voice@0.4.0`（本地迭代构建包 r7 → r12，最终验收版本对应源码提交 `2724106`）  
> 分支：`feat/data-voice-consume-040`（所有改动仅在本地提交验证，未推送远端）  
> 数据真实性承诺：本文所有实测数字均来自真实会话落盘日志（`session.v4.jsonl.zstd`）解析产出的 JSON 记录；不隐瞒任何中间轮次的失败与误报，逐项写明根因归类。

---

## 一、缘起：基线会话复盘量化账本

用户在一次新建会话中点击「成交趋势与环比」快捷卡片的「直接查询」，向模型提出（与本文对比测试的 S1 提示词一字不差）：

> @builtin-ecommerce.orders  
> 请分析该数据源近 6 个月的成交额与订单量趋势，计算最近完整月份对比上一完整月份的环比变化，并说明主要变化点。

对该会话完整日志逐事件解压分析后得到基线账本（本地会话标识前缀 `7f71aa96`）：

| 指标 | 基线数值 | 说明 |
|---|---|---|
| 总耗时 | **108.7 秒** | 从首条用户消息到 turn/end |
| 推理步数（step） | **7 步** | 6 次工具调用 + 最终报告步 |
| 输出 tokens 合计 | **15,425** | 思考链手算与多轮探索占大头 |
| 最终回答单步输出 tokens | **6,595** | 七大节超长报告 + 末尾 4 道口径选择题问卷 + 规则提案推销 |
| 首轮输入 tokens | 54,905 | 初始系统提示大（宿主 PTC SDK 类型声明块独占约 13.66 万字符、macOS CUA 说明约 1.72 万字符） |
| 后续非缓存新增输入合计 | 67,955 | 前缀缓存命中良好（cacheRead 累计 393,155），真正浪费在推理轮次与输出 token |

基线中前序改动已见效的 3 点（0 次加载找表 Skill、0 次用 bash 数原始 CSV、0 次重复 read_profile 已预读表），但解剖出 **6 个核心问题**：

1. **【插件级隐藏 bug】PTC 模式下 `rulesContext` 被静默吞掉**：4 次 `datavoice_query` 的 PTC dispatch 返回对象里确有 `rulesContext`，但发给模型的 6 个 `tool/result` 文本中 `rulesContext` 出现次数为 **0**。根因是 PTC 沙箱里模型只能看到 `inspect(...)` 的输出，而工具描述却反复承诺「规则自动附在结果上方」，模型信了这句承诺反而拿不到规则。
2. **字段名错位**：入参叫 `queries[].name`，返回却只叫 `results[].label`，模型写 `r.name` 打印出大量 `undefined 27 [...]` 污染上下文。
3. **Skill 强迫预读联动 md + resourceBase 路径内耗**：SKILL.md 要求用 resourceBase 拼路径读 `references/data-profile-integration.md`，但 resourceBase 不在 `s.content` 正文里，模型花上百字思考纠结「在哪拿 resourceBase」，额外多花读文件步骤。
4. **反问规则话术过度放大**：预读执行纪律、render 核对行、联动文档等 5 处写着「命中反问规则先确认 / 先停下取数」，逼得模型在报告末尾硬加 4 道选择题问卷，并主动推销「要不要提交为规则提案待你审批」。
5. **脚本不好用迫使心算 + 超长输出**：脚本只支持读 CSV 文件路径不支持 stdin JSON；`metric_calc.mjs` 帮助写了 `--cur` 但代码未实现；PTC 沙箱裸写 `execFileSync('node', ...)` 因子进程 PATH 找不到 node 报 ENOENT，模型又多花一步去 `command -v node` 找路径。
6. **背景环境噪音（非数说可控）**：宿主 PTC TS 类型声明块、macOS CUA 说明、技能目录以及代码仓工作区自动注入的 `AGENTS.md`（约 1.05 万字符 GitHub/PR/npm 规范）占用上下文体积。前缀缓存已覆盖大部分成本，真正可优化的是插件自身引起的多余轮次与长输出。

---

## 二、落地的核心修复架构

### 1. PTC 规则直达桥：官方 `deferContext` + 会话级去重账本
- **触发与机制**：在 `datavoice_query` 的 `execute(args, execCtx)` 中识别 PTC 嵌套调用（有 `execCtx.parent` 且支持 `deferContext`）：只走本地离线增量构建器 `buildOfflineMissingRules`（只读本地磁盘档案，**零 `adapter.listTables` 远端网络请求**），通过宿主官方 `exec.deferContext(msg)` 把「当前会话尚未下发过的源/表规则」挂到外层 `run_code` 结果之后交付模型——**不额外增加 LLM 轮次，也不注册任何后台 `tools/result` 钩子**（严守仓库「默认不挂轨迹钩子」硬契约）。
- **会话级去重账本（`src/session-rule-ledger.ts`）**：键为 `src:<sourceId>` 与 `tbl:<sourceId>:<tableId>`，具备：
  - @ 预读按**实际写进快照文本的规则键**记账（所见即所记），预读过的规则绝不重发；
  - `deferContext` 成功后才记账，抛错不记账下次自动重试；
  - 按会话串行锁防并行查询重复注入；锁自清理 + 2.5s 超时保护 + **过期令牌防僵尸临界区**（超时迟到的任务放弃副作用、不写账本，留给下次查询自愈补发）；
  - 真 LRU（上限 256 会话、命中 touch、跳过锁内会话）；匿名空 sessionId 返回隔离 Set 不共享全局桶；
  - 单规则块上限 9,000 字、整批上限 18,000 字（2C 数学上保证源块与本表块前两块必同时装下、互不挤掉）；
  - 表规则块头显式带 `（sourceId=...）`，跨源同名表互不混淆、互不抑制。
- **非 PTC 与兼容行为**：顶层非 PTC 直调继续由 `render` 输出 `rulesContext` 文本，仅对实际写入文本的键在锁内记账；PTC 返回对象不再冗余挂载全量 `rulesContext`（防模型 `inspect(r)` 时把已下发过的全量规则二次倒回上下文）。

### 2. 工具返回字段一致性
- `datavoice_query` 的 `results[]` 同时含 `name` 和 `label`（同值）；推荐输出写法 `r.error ? inspect(r.name, r.error) : inspect(r.name, r.rows)`（不把正常查询恒 undefined 的 `r.error` 打出来）。
- `datavoice_read_profile` 批量模式（`tableIds`）的 `tables[i]` 同时含 `columns` 与 `schemaSnapshot.columns`（与单表 `profile.schemaSnapshot.columns` 路径对齐），不再返回误导性的空 `profile: {}`，并在描述与 message 里写明各模式精确字段路径。

### 3. Skill 联动内联、脚本零障碍与 `globalThis` 范式
- 3 个分析 Skill 正文直接内联数说联动规则，**无需预读联动 md**，也无需重复调 `skill`。
- 4 个脚本全部支持 `--input -` 直读 stdin JSON 数组（查询结果无需写临时 CSV 直接管道喂脚本）；`metric_calc.mjs` 补齐真实生效的 `--cur`（指定最近完整月自动取上一期对比，跳过未走完的当月）；SKILL.md 内联全部 4 种模式 flags 与 ISO 期间值提醒（避免 Sep/Dec 字典序排反）免跑 `--help`；调用脚本统一用 `process.execPath`。
- 基于宿主 PTC 单 VM context 持久机制（已核实源码一次 `createContext` 跨步复用），引导模型把脚本目录存入 `globalThis.__dvSkillDir`、查询结果按业务名存入 `globalThis.__dvData`，消除重复 `skill()` 加载和跨步 `r/r2/r3` 裸变量串号导致的排错废步。

### 4. 反问从严、反推销与开放题步数预算
- 预读纪律、render 核对、系统提示引导、3 个 Skill、联动文档、内置示例模板及公开文档（README / DESIGN / DETAIL 中英双语）统一为：**反问规则严格触发**——问题已明确指标/时间窗/维度时直接按默认口径算完、末尾一行注明口径即可；严禁问卷打断、严禁 `scope`/工具名黑话、严禁主动推销规则提案。
- 针对「生意怎么样？」等宽泛开放题新增**步数预算护栏**：要么一句话简短确认关注点，要么在 3~5 步内做轻量快速概览，严禁十几步全表地毯式穷举。

---

## 三、多轮代码审查台账（自审 + 免费模型独立审查 + 文档交叉审查）

审查原则：**AI 审查意见绝不盲从**，每条均对照源码/宿主行为核实后决定采纳或驳回；「漏发规则」按高危处理，「安全方向多重复一次」可容忍。

| 编号 | 来源 | 严重度 | 发现的问题 | 核验与处置结果 | 状态 |
|---|---|---|---|---|---|
| A1 | 人工自审 R1 | P1 | 会话锁 locks Map 完成后不清理，按会话数永久泄漏内存 | 属实。锁尾恒等检查后自清理（仅 locks.get(key)===tail 时删），单测验证 locks=0 | 已修复 |
| A2 | 人工自审 R1 | P1 | 超预算溢出的表也放进 tableIds 返回导致非 PTC 误记账、后续 PTC 漏发 | 属实。只返回实际写入文本的表键与 sourceIncluded，且仅 rc.text 非空时记账 | 已修复 |
| A3 | 人工自审 R1 | P1 | 先 ledger.add 后 deferContext，deferContext 抛错则规则永久丢失 | 属实。先 deferContext 成功后记账，单测模拟首次抛错验证第二次重试送达 | 已修复 |
| A4 | 人工自审 R1 | P1 | 预读 8s 超时（非空超时提示文案）或表规则读取失败时按 refs 猜键记账导致漏发 | 属实。改为原子 payload {text, deliveredKeys} 参与 Promise.race，超时/异常分支恒为空集 | 已修复 |
| A5 | 人工自审 R1 | P2 | 超大表规则块被预算跳过（含被先放入的源规则块挤掉） | 单测当场抓出源块挤掉本表块问题。改单块上限 C=9000、整批上限 2C=18000 | 已修复 |
| B1 | AGNES 审查 | P1 | sessionId 三套归一化（锁不 trim、账本 trim、内联不复用）导致锁与账本错位 | 属实。统一 normKey trim；空 sessionId 返回互相隔离 Set | 已修复 |
| B2 | AGNES / LongCat | P2 | 名为 LRU 实为 FIFO（命中不 touch），活跃老会话被淘汰重复下发 | 属实。改真 LRU touch，且驱逐时跳过锁内会话 | 已修复 |
| B3 | AGNES / LongCat | P1 | 嵌套调用有 parent 但无 deferContext 时落入非 PTC 只记账不投递；非 PTC 记账在锁外 | 属实。非 PTC 记账严格限定无 parent 的顶层直调，且放进同一把锁 | 已修复 |
| B4 | LongCat 审查 | P1 | PTC 下仍每次调 buildQueryRulesContext 打远端 adapter.listTables 并挂全量 rulesContext | 属实且高价值。PTC 只走本地离线路径，返回对象不再挂全量 rulesContext | 已修复 |
| B5 | LongCat 审查 | P2 | deferContext 未 await；锁临界区无超时保护导致慢 I/O 卡住后续查询 | 属实。加 await（兼容未来 Promise）与 2.5s 超时保护 | 已修复 |
| C1 | AGNES 复审 Round 2 | P1 | **僵尸临界区（P1-1）**：2.5s 超时释放锁后迟到的 fn 仍在后台跑，往宿主已快照结束的死数组 defer（模型收不到）并写脏账本 | 属实且定位精准。引入 guard.isExpired() 过期令牌，副作用提交前后检查，超时迟到任务直接放弃不记账（下次自愈补发），补 350ms 慢 I/O 配 100ms 超时复现单测 | 已修复 |
| D1 | 文档交叉审查（DESIGN.md 对源码） | P1 | 预读渲染函数 renderProfileRulesText 漏渲染枚举 cases（只拼 content），但账本已标该表已发 → 模型整个会话看不到枚举对照值 | 属实。补 cases 取值对照渲染，新增「所见即所记」普适不变量测试（账本含表键则其 content 与 cases 值必须都在快照文本中） | 已修复 |
| D2 | Round 4 真机踩坑 | P2 | 批量 read_profile 列字段叫顶层 columns，单表却叫 profile.schemaSnapshot.columns，且批量返回空 profile:{} 误导模型打出 undefined | 属实（与 name/label 同类不一致）。tables[i] 同时带 columns 与 schemaSnapshot.columns，去掉空 profile，补单测 | 已修复 |
| R1 | 经核验**驳回/不采纳**的审查意见 | — | ① 模型 run_code 普通 JS 抛错会丢 deferContext（核实宿主 dsh-tools 1585/2012/2031 行证伪：普通抛错与 cancel 均保留 additionalContexts）；② 键分隔符冒号碰撞（store checkId 已禁止 ID 含冒号）；③ 预读回调微任务交错（回调在最后同步语句执行不会交错，但仍采纳了其更干净的原子 payload 写法） | 记录核验依据，不误改代码 | — |

**公开文档一致性同步**：交叉审查中发现 `README.md`、`DESIGN.md`、`docs/DETAIL.zh.md`、`docs/DETAIL.md` 仍写旧口径「命中反问规则先问再算 / 善用自动附带的 rulesContext」，已全部更新为 0.4.0 实际行为（反问从严、PTC 走自动规则补注、字段别名与列路径说明）。

---

## 四、多模型端到端实测逐轮全记录（透明披露所有轮次）

**评测模型**（均为免费模型，token 成本为 0）：
- **AGNES 3.0 Flash**（provider=`agnes`，model=`agnes-3.0-flash`）
- **LongCat 2.6 Flash Preview**（provider=`longcat`，model=`LongCat-2.6-Flash-Preview`）

**评测方法**：全程走宿主官方 RPC（`session/create`、`session/selectModel`、`session/prompt`、`session/wait`）创建全新独立会话（每次生成新 UUID，绝不复用任何已有会话），跑完解析会话 JSONL 日志统计指标，并只归档脚本自己创建的会话。5 个固定场景：
- **S1 趋势环比**：已 `@orders` 问近 6 个月趋势及最近完整月环比（用户原话一字不差）；
- **S2 跨表退款率**：只 `@数据源` 问最近完整月 vs 上一完整月金额退款率与退款原因（测未预读表规则补齐 + 反问克制 + 模拟数据边界）；
- **S3 概况体检**：只 `@数据源` 做概况体检（测 `datavoice-processing` 路由、禁翻 CSV、一对多关联膨胀识别）；
- **S4 未@找表**：完全不 `@`，只说对比 VIP 和普通会员客单价让模型自己找表；
- **S5 模糊开放题**：只 `@数据源` 说「生意怎么样？」。

| 轮次 | 代码包 | 规模 | 结果 | 失败/异常明细与根因定性（全记录不隐瞒） | 后续动作 |
|---|---|---|---|---|---|
| Round 1 | r8（自审 R1 后） | 8 E2E + 2 代码审查 | 2 PASS / 6 异常（表面值） | 3 个 AGNES 失败经日志核实全是 **429 免费限流**（4 任务并发触发 RPM 上限，重试 5 次后 error 结束，非逻辑错）；另 2 个代码审查模型自主 grep 读宿主源码跑 19~24 步超 220s 超时。另有分析脚本正则未解析转义引号漏计 Skill | 按 provider 调度（AGNES 严格单并发串行 + 429 自动冷却 25s 换新会话重跑）；代码审查改为「内联完整代码 + 已核实宿主契约前提 + 禁工具」一次性输出 |
| Round 1b | r8 | 6 E2E + 2 内联审查 | **6 E2E 全部 PASS** | 两个内联代码审查一次通过（AGNES 5,199 字、LongCat 10,329 字报告）提出 B 组建议；LongCat S5 跑出 **19 步、31,648 输出 token**（裸变量 r2/r3 串号浪费 3 步、跑 --help 浪费 1 步、开放题穷举） | 落地 Audit R2（统一 sessionId、LRU touch、离线 PTC 桥不挂全量 rulesContext）+ globalThis 缓存范式 + 开放题步数护栏 + 参数速查 |
| Round 2 | r9 | 10 E2E + 1 AGNES 复审 | **10/10 E2E 全部 PASS** | AGNES 复审确认 4 项闭环，抓出唯一 P1「锁超时僵尸临界区」（C1）；AGNES S4 一次未加载找表 Skill 且逐表调了 5 次 read_profile（模型习惯，答案仍对） | 修复 C1（guard.isExpired() 过期令牌 + 单测） |
| Round 3 | r10（含 cases 修复） | 10 E2E | 9 PASS / 1 标记 FAIL（**实为测试口径误报**） | longcat-S4 报「重复补注」：查日志发现机器上 demo 与 builtin-ecommerce 两个源都有 customers/orders，模型并行各查 1 次，插件给**不同源**各发各的规则（不同 msgId、源前缀不同），随后再查 3 次零补注——跨源命名空间隔离完全正确！是统计脚本只按表名计数未区分 sourceId | 表规则块头加（sourceId=...）方便模型和统计区分；统计改按 (sourceId, tableId) 对判定；补跨源同名表单测 |
| Round 4 | r11 | 10 E2E | 8 PASS / 2 FAIL（原始） | ① agnes-S2：工具查询 22ms 完成，第 3 步纯模型生成回答时 **AGNES 免费 API 上游流挂死 186 秒 0 个 chunk** 直至 210s 超时取消（上游网络挂起，前两轮同题均 4~5 步 PASS）。② agnes-S5 两行 undefined：模型批量调 read_profile 后按单表路径 t.schemaSnapshot.columns 取列定义拿到 undefined（D2） | 修复 D2 统一批量列路径；评测器把上游流挂死（!r.ended）也纳入自动换新会话重试并记录 attempts |
| **Round 5（最终验收）** | **r12（最终提交源码）** | **10 E2E** | **10 / 10 全部 PASS（退出码 0）** | 无逻辑失败，**10 个用例 attempts 全部为 1（零基础设施重试）** | 定稿发布候选 |

---

## 五、最终验收矩阵（Round 5 实测原始数据）

| 场景 | 模型 | 结果 | 步数 | 耗时(s) | 总输出 token | 末轮回答 token | 规则自动补注次数 | read_profile | 脚本调用 | 说明 |
|---|---|---|---|---|---|---|---|---|---|---|
| S1 | AGNES 3.0 Flash | PASS | 3 | 44.1 | 9,439 | 2,573 | 0（预读已含，不重发） | 0 | 1 | 口径与体验指标全部合规 |
| S1 | LongCat 2.6 Flash | PASS | 8 | 82.0 | 15,816 | 3,171 | 0（预读已含，不重发） | 0 | 3 | 口径与体验指标全部合规 |
| S2 | AGNES 3.0 Flash | PASS | 8 | 85.1 | 15,444 | 2,745 | 1（补 refunds/orders） | 0 | 3 | 自动补规则后按退款成功口径作答 |
| S2 | LongCat 2.6 Flash | PASS | 7 | 76.7 | 9,689 | 2,634 | 1 | 0 | 2 | 自动补规则后按退款成功口径作答 |
| S3 | AGNES 3.0 Flash | PASS | 5 | 112.6 | 23,517 | 5,810 | 1 | 0 | 0 | 加载 processing，识别关联膨胀风险 |
| S3 | LongCat 2.6 Flash | PASS | 8 | 126.3 | 16,556 | 3,276 | 2 | 0 | 0 | 加载 processing，识别关联膨胀风险 |
| S4 | AGNES 3.0 Flash | PASS | 11 | 76.7 | 6,327 | 1,351 | 1 | 4（找表候选） | 0 | 未@自动找到表并完成 VIP/普通客单对比 |
| S4 | LongCat 2.6 Flash | PASS | 7 | 77.5 | 9,002 | 1,492 | 1 | 1（批量找表） | 1 | 跨源同名表各自只补一次互不串台 |
| S5 | AGNES 3.0 Flash | PASS | 4 | 38.1 | 5,416 | 2,187 | 1 | 0 | 0 | 轻量概览，无地毯式穷举 |
| S5 | LongCat 2.6 Flash | PASS | 6 | 63.8 | 7,728 | 2,876 | 1 | 0 | 1 | 轻量概览（对比护栏前 19 步） |

**基础设施重试透明度说明**：本轮 10 个用例全部为第 1 次尝试即成功（`attempts = 1`），无 429 重试、无超时重试，10 个测试会话在跑完后全部由评测器自动归档（`archived = true`）。全矩阵（含此前通过的轮次）共同保持的底线指标：**0 次 bash 翻底层 CSV、0 次预读联动 md、0 次同 (sourceId, tableId) 重复补注、0 行 undefined 输出、0 次问卷打断、0 次规则提案推销、0 次内部黑话**（S4 找表阶段的 read_profile 属于正常选表读档案，非为查数预读规则）。

---

## 六、关键指标跨轮对比（真实数据汇总）

### 1. 与基线同题对比（S1：「成交趋势与环比」直接查询）

| 版本 / 模型 / 轮次 | 推理步数 | 耗时(s) | 总输出 token | 末轮回答 token | 脚本调用次数 | 结果说明 |
|---|---|---|---|---|---|---|
| 基线会话（DeepSeek，修复前） | 7 | 108.7 | 15,425 | 6,595 | 0（心算） | 算对但超长，末尾附 4 道问卷与提案推销 |
| AGNES · Round 1 | 4 | 47.1 | 6,377 | 2,542 | 1 | 全部通过（较基线耗时 -57%、末轮输出 -61%） |
| AGNES · Round 5（最终） | 3 | 44.1 | 9,439 | 2,573 | 1 | 全部通过（步数 7→3，末轮输出 -61%） |
| LongCat · Round 1 | 8 | 81.5 | 10,014 | 3,665 | 3 | 全部通过（末轮输出 -44%） |
| LongCat · Round 4 | 4 | 52.3 | 7,581 | 5,275 | — | 全部通过（步数降到 4 步） |
| LongCat · Round 5（最终） | 8 | 82.0 | 15,816 | 3,171 | 3 | 全部通过（末轮输出较基线 -52%，无问卷无推销） |

> 注：免费模型经公网 API 调用，单次耗时与输出字数受模型风格及远端负载波动影响；AGNES 的输出 token 更稳定精简（末轮普遍 1,273~2,745，S1 稳定在 2,542~2,573），LongCat 末轮输出在 1,492~3,171 区间（多数轮次较基线省一半以上），两轮都彻底消除了「4 道问卷 + 推销 + 心算」的浪费。

### 2. 模糊开放题控步数护栏效果（S5：「生意怎么样？」）

| 模型 / 阶段 | 推理步数 | 耗时(s) | 总输出 token | 末轮回答 token | 脚本调用次数 | 判定 |
|---|---|---|---|---|---|---|
| AGNES · Round 1b（加步数护栏前） | 8 | 56.4 | 8,073 | 2,209 | 3 | 已可完成但偏散 |
| AGNES · Round 2（加护栏后） | 3 | 44.3 | 7,177 | 1,762 | 1 | 大幅收敛 |
| AGNES · Round 5（最终） | 4 | 38.1 | 5,416 | 2,187 | 0 | 快速轻量概览 |
| LongCat · Round 1b（加步数护栏前） | **19** | **155.0** | **31,648** | **5,747** | **7** | 全表地毯式穷举 + 变量串号排错 |
| LongCat · Round 2（加护栏后） | 6 | 49.0 | 6,146 | 1,994 | 1 | 收敛显著 |
| LongCat · Round 5（最终） | 6 | 63.8 | 7,728 | 2,876 | 1 | 稳定保持 6 步轻量概览 |

LongCat 从 **19 步降到稳定 6 步（-68%）**、总输出 token 从 **31,648 降到约 6,146~7,728（省 75%~81%）**、脚本调用从 **7 次降到 1 次**；AGNES 从 **8 步降到 3~4 步**。

---

## 七、AGNES 与 LongCat 行为画像及代码审查效果总结

基于累计 40+ 次真实会话与 4 轮代码审查任务的观察（可作为后续评测选型参考）：

| 维度 | AGNES 3.0 Flash | LongCat 2.6 Flash Preview |
|---|---|---|
| 分析任务步数与指令遵循 | 擅长第 1 步并行加载 Skill + 批量查询一步到位，多数场景 3~5 步完成、回复精炼 | 倾向多轮小批量探索核对（6~12 步），稳健但易穷举；加明确步数预算后显著收敛 |
| 数据口径与规则吸收 | 对自动补注规则吸收快，能立刻按公式算并一行注明口径 | 跨源核对意识突出（主动并行查两个同名表的数据源比对；体检时识别出「47 笔成功退款但订单状态未同步」等深层数据质量问题） |
| 免费 API 稳定性 | 多并发易触发 429 RPM 限流；偶发单次上游流挂死（需超时重试） | 本轮测试未遇 429；单题耗时 50~130s 波动，完成率高、闭环稳 |
| 作为代码审查员的表现 | **单次内联代码审查极佳**：首轮 13 条多数有效，复审逐条给核验表并精准抓出「僵尸临界区」并发洞（P1-1）。让它自己多轮 grep 源码易超时 | **单次内联审查细致诚实**：指出 addedKeys 一致性、锁外写账本、重复挂全量规则等结构问题；代码片段缺失时明确声明不编造 |
| 最佳使用建议 | 快速分析执行、精准代码复审（给足上下文与已核实前提、禁工具） | 多维交叉探索、架构清单审查；提示词给明确步数预算与变量缓存约定 |

---

## 八、单元测试、CI 契约与复现指南

- **插件单元测试：142 / 142 全部通过**（`npm test` 自动 build 后执行）。其中本次复盘与审查加固在 127 个基线之上新增 **15 个测试**：
  - `test/ptc-rule-bridge.test.mjs`（5 个测试）：`results[].name` 别名与批量 name 回传、PTC deferContext 补注与按会话去重/并行锁/非 PTC 不重复 defer/退避兼容、跨源同名表命名空间隔离与 sourceId 标签、批量 read_profile 列路径兼容与去掉空 profile、脚本 stdin 与 `--cur` 生效；
  - `test/rule-ledger-edge.test.mjs`（10 个测试）：锁 Map 零泄漏、deferContext 抛错重试、非 PTC 超预算不提前记账与超大块截断不饿死、匿名 sessionId 隔离、sessionId trim 统一与锁串行、真 LRU 淘汰、锁超时自愈、僵尸临界区防迟到污染、预读异常幂等防重打远端、「所见即所记」cases 普适不变量。
- **既有硬契约保持绿色**：默认不注册 `tools/result` 监听（`regression-fixes.test.mjs`）；Skill 正文 ≤200 行且保留规范链接；公开文档契约测试（`docs-contract.test.mjs`）通过。
- **根市场管线测试：34 / 34 全部通过**；每次本地 commit 后重新构建验证 `lib/` 判脏为 **0 行**。
- 多模型评测脚本 `test/e2e-multimodel.mjs` 特意不带 `.test.` 后缀，`npm test`（匹配 `test/*.test.mjs`）与 CI 不会误执行需要联网模型的 E2E 脚本。

### 已知边界（安全方向均为「宁可重复、不可漏发」）
1. **内存账本随宿主进程重启清零**：重启后对同一未关闭会话首次查询会重新下发一次规则（只多一次、绝不漏发）。
2. **宿主 `tools/post-execute` 显式 block 的极窄边界**：宿主设计为 block 时只保留拦截方附带的上下文。本项目严守「默认不挂后台轨迹钩子」约定；普通脚本抛错、用户点停止均经源码核实不影响规则交付。
3. **用户已落盘的旧档案文案不被强改**：本机旧示例档案里的旧「反问规则」文字尊重保留，全局「反问从严」纪律已实测在旧文案下也稳定不再抛问卷。
4. **宿主级系统提示与工作区文件非数说可控**：纯业务数据分析建议把会话工作区放在干净的数据目录（而非代码仓库），避免开发仓库的 `AGENTS.md` 占用上下文。

### 复现命令

```bash
cd plugins/data-voice
npm test    # 142 个单元测试全部通过

# 多模型端到端回归（本机已启动 dsh web 且已安装数说 0.4.0）：
node test/e2e-multimodel.mjs --round my-round --out /tmp/dv-eval

# 换成任意宿主已配置的模型：
node test/e2e-multimodel.mjs --models "provider-id:model-id" --cases S1,S2 --round check --out /tmp/dv-eval
```

评测器会自动从本地启动日志换取临时 cookie（临时文件用后立删，不把凭据写进仓库），只归档自己创建的 UUID 会话，并在 `--out` 目录生成每个用例的详细 JSON 与 `SUMMARY.md` 表格。
