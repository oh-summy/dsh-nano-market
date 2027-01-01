# 多表关联与时间口径对齐（join-and-time）

## 目录
- JOIN 前先想清楚三种粒度关系
- 防膨胀预聚合与复核 SQL
- INNER / LEFT / FULL 的业务后果
- 时间与周期对齐规范（时区、自然周、未走完窗口）

## JOIN 前先想清楚三种粒度关系
每次关联两张表前，先判断左右两边连接键的唯一性组合：
1. **一对一 / 多对一（维表关联）**：主表是订单，右表是商品维表（`sku_id` 唯一）。直接关联安全，但若右表同一 `sku_id` 有历史多版本，必须先取当前有效版本。
2. **一对多（主表 → 子表）**：订单关联退款记录（一单可能有多次退款）、订单关联支付流水（一单可能尝试支付 3 次）。**直接 JOIN 后 `SUM(order.pay_amount)` 必然翻倍**。
3. **多对多**：学生选课、标签与商品。直接 JOIN 再 SUM 两边任何原始指标都会交叉放大，必须先确定「事实落在哪张表」，把另一方去重到主键再关联。

## 防膨胀预聚合与复核 SQL
**子表预聚合（推荐默认姿势）**：
```sql
SELECT
  o.region,
  COUNT(DISTINCT o.order_id) AS order_cnt,   -- 订单数用 DISTINCT 更稳
  SUM(o.pay_amount) AS gmv,                  -- 主表金额不被退款笔数放大
  SUM(r.refund_amt) AS refund_amt            -- 子表金额在子查询已按单汇总好
FROM orders o
LEFT JOIN (
  SELECT order_id, SUM(refund_amount) AS refund_amt
  FROM refunds
  WHERE refund_status = '退款成功'   -- 过滤放子查询里！放外层 WHERE 会把 LEFT JOIN 变成 INNER JOIN
  GROUP BY order_id
) r ON r.order_id = o.order_id
GROUP BY o.region
```
**两个极易忽略的细节**：
- **过滤条件放错位置毁掉 LEFT JOIN**：上面子查询里的 `WHERE refund_status = 退款成功` 如果写到外层 `WHERE r.refund_status = ...`，没有退款（`r` 为 NULL）的订单会被全部过滤掉——左连接名存实亡，有效订单分母直接变小。LEFT JOIN 的子表过滤一律放进 `ON` 条件或右表子查询。
- **金额合计复核**：跑完 JOIN 查询后，顺手对同一主表范围单独跑一句 `SELECT SUM(pay_amount) FROM orders WHERE ...` 对账。若 JOIN 后的 GMV 高于单独查的 GMV，立刻停下查膨胀（先跑 `scripts/join_audit.mjs` 定位是哪边键重复）。

## INNER / LEFT / FULL 的业务后果
- `INNER JOIN`：只保留两边都能匹配上的记录。**问「所有客户中有多少人下单」时，对客户表 INNER JOIN 订单表会丢掉没下单的客户，算出的下单率是错的**。
- `LEFT JOIN`：保留左表全集（分母完整），右表匹配不上填 NULL。**只要左表是分析主体（如「所有注册用户」「所有已支付订单」），默认优先 LEFT JOIN**。
- `FULL OUTER JOIN`（部分库不支持可用左右 LEFT 合并模拟）：两边并集，适合对账找差异（A 系统有 B 系统没有、B 有 A 没有），统计指标时按 `COALESCE(a.id, b.id)` 作主体键。

## 时间与周期对齐规范（时区、自然周、未走完窗口）
1. **时区先确认**：数据库 `DATETIME` 存的是 UTC 还是本地时间？前端传的 `2026-12-01 00:00:00` 是北京时间还是 UTC？跨时区业务（如跨境、海外服务器）务必统一用带时区偏移的时间比较或显式转换（按源方言写，不瞎猜）。
2. **自然周起点**：不同库一周从周日起还是周一起不同（MySQL `WEEK()` 默认周日，`DATE_TRUNC(week)` 在 PG 是周一）。跨库对比或连续多周同环比时，优先直接写日期区间（`BETWEEN` 两个明确日期）或显式算 `DATE(col)` 偏移，保证相邻周都是完整 7 天。
3. **不完整窗口（本期还没过完）**：今天月中问「本月比上月」，本月数据必然只覆盖部分天数！三种处理选一并说明：
   - **截断对齐（最推荐）**：两边都只取前 N 天的同一时段（如 12月1~30日 对比 11月1~30日）；
   - **日均口径**：本期累计 ÷ 已覆盖完整天数 vs 上期日均（注意末天还没过完不要算进分母）；
   - **同星期对齐**：本季度第 N 周对比上季度第 N 周（避免春节、大促日期漂移）。
4. **时间归属字段统一**：下单时间 `order_time`、支付时间 `pay_time`、退款时间 `refund_time` 是三件事。算 GMV 用哪个时间在数据档案里通常有明确规定；没有时默认先与用户确认或明确写明本次采用哪个时间字段。
