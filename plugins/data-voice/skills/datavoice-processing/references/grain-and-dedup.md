# 粒度识别与去重策略（grain-and-dedup）

## 目录
- 第一步：用一句话说出「一行是什么」
- 三种重复成因与完全不同的对策
- 状态流水/变更日志取「最新一条」模板
- 一对多明细表如何归一到主表粒度
- 去重常见翻车点自查

## 第一步：用一句话说出「一行是什么」
在写任何清洗 SQL 前，先强制写出这句话：「这张表的一行代表 ______ 的一个 ______」。例如：
- 「一行代表一笔订单主单」 vs 「一行代表订单里的一个商品行」——同一张订单表可能一行一单（订单头表），也可能一行一商品（订单明细表）。
- 「一行代表某客户在某天的一次余额快照」——同一天可能出现多条快照（每次变动一条），主键其实是 `(customer_id, snapshot_time)` 而不是 `customer_id`。
**检验方法**：找候选主键列跑 `COUNT(*) AS rows, COUNT(DISTINCT key_col) AS uniq_keys`；`rows > uniq_keys` 就说明该列不是唯一主键，直接拿它去重或 `GROUP BY` 会丢行。

## 三种重复成因与完全不同的对策
| 重复成因 | 业务特征 | 错误处理 | 正确对策 |
|---|---|---|---|
| ① 重复采集/重复上报 | 所有字段完全一样，或只有采集时间戳不同、业务发生时间相同 | 保留全部（虚增总量） | 按全部业务字段（或业务主键）去重 |
| ② 一单多明细 | `order_id` 重复，但 `sku_id`、`quantity` 不同 | `DISTINCT order_id` 后丢掉部分商品，或直接 `SUM(quantity)` 当订单数 | 明确要算「订单数」就 `COUNT(DISTINCT order_id)`，要算「件数/明细」才用明细行 |
| ③ 同一对象多次状态更新 | 同一 `order_id` / `user_id` 有多行，只是状态和时间变了 | 简单 `GROUP BY id` 随便取一行状态 | 按业务主键取「最新时间戳那一行」（见下） |

## 状态流水/变更日志取「最新一条」模板
大多数现代 SQL 引擎（SQLite / PostgreSQL / MySQL 8+ / BigQuery / ClickHouse）通用窗口函数写法：
```sql
WITH ranked AS (
  SELECT t.*,
         ROW_NUMBER() OVER (PARTITION BY order_id ORDER BY updated_at DESC, id DESC) AS rn
  FROM raw_orders t
  WHERE order_time >= '2026-11-01'
)
SELECT * FROM ranked WHERE rn = 1
```
- `ORDER BY` 里加第二个排序键（如主键 `id DESC`）是为了防止同一毫秒多条记录导致每次查询结果不稳定（可重复性）。
- BigQuery 也可用 `QUALIFY rn = 1` 省一层外层查询；ClickHouse 可用 `argMax(status, updated_at)` 聚合，但跨源不要硬写方言技巧，优先用窗口函数通用形式。
- **注意过滤时机**：如果业务口径是「统计期内新创建的订单」，时间过滤要放在内层（按 `created_at` 筛）；如果是「统计期内最后状态」，窗口内取最新后再看状态，二者结果不同，先想清楚再写。

## 一对多明细表如何归一到主表粒度
当把明细表关联到主表时，先在子查询里把明细聚合到「主表键」粒度：
```sql
SELECT o.order_id, o.pay_amount, o.order_time, t.sku_count, t.total_qty
FROM orders o
LEFT JOIN (
  SELECT order_id, COUNT(*) AS sku_count, SUM(quantity) AS total_qty
  FROM order_items
  GROUP BY order_id
) t ON t.order_id = o.order_id
```
聚合结果放到子查询里，主表一单仍然只匹配一行，`SUM(o.pay_amount)` 绝不多算。

## 去重常见翻车点自查
1. **字符串去重前没洗空格和大小写**：`VIP `、`vip`、`Vip` 被当成三个不同键。先 `TRIM()` 并按需统一大小写再判重。
2. **把 NULL 主键行当成同一行全部去掉**：SQL 里 NULL 不等于 NULL，`COUNT(DISTINCT key)` 通常不计 NULL，但 `ROW_NUMBER() PARTITION BY key` 会把所有 NULL 分到同一组只留 1 行！去重时单独统计主键为空的行数，不要悄悄合并丢掉。
3. **浮点金额直接拼键**：金额 `100.0` 与 `100.00` 字符串形式不同会被误判为不同记录。主键用业务 ID（整型/字符串 ID），不要用浮点金额拼复合键。
