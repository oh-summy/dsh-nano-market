// 内置预置模拟数据源：首次启动生成两个业务域完全独立的 CSV 文件夹并注册为 local 数据源，预写丰富的已生效数据档案。
// 设计约束：
// 1. 零外部依赖（不需要 PG/SQLite/网络/凭据），任何环境开箱即用；
// 2. 两个源主题不重复：A=电商零售全链路（订单/客户/SKU/退款/交易/物流），B=SaaS 产品运营与客户成功（账户/功能使用/工单/版本/事故），表名零交集；
// 3. 一次性 seed（marker 文件防重）：用户后续删除预置源、修改规则或概述，重启绝不强行加回或覆盖；
// 4. 数据与档案均明确标注「模拟数据」，预写规则全部通过 store 官方校验与串行写锁落盘。
import fs from 'node:fs';
import path from 'node:path';
import type { DataVoiceStore } from './store.js';
import type { SourceKind } from './types.js';
import { refreshTableProfile } from './tools.js';

export const BUILTIN_SAMPLE_SOURCE_IDS = ['builtin-ecommerce', 'builtin-saas'] as const;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Row = Record<string, string | number>;

function makePicker(rnd: () => number) {
  return {
    pick<T>(arr: readonly T[]): T { return arr[Math.floor(rnd() * arr.length)]; },
    weighted(pairs: Array<[string, number]>): string {
      const total = pairs.reduce((s, p) => s + p[1], 0);
      let r = rnd() * total;
      for (const [k, w] of pairs) { r -= w; if (r <= 0) return k; }
      return pairs[pairs.length - 1][0];
    },
    int(min: number, max: number): number { return min + Math.floor(rnd() * (max - min + 1)); },
    money(min: number, max: number): number { return Math.round((min + rnd() * (max - min)) * 100) / 100; },
  };
}

function pad(n: number, w = 2): string { return String(n).padStart(w, '0'); }

function fmtDateTime(base: Date, offsetSec: number): string {
  const d = new Date(base.getTime() + offsetSec * 1000);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function fmtDate(d: Date): string {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function toCsv(rows: Row[], columns: string[]): string {
  const esc = (v: unknown): string => {
    const s = v === undefined || v === null ? '' : String(v);
    return '"' + s.split('"').join('""') + '"';
  };
  const head = columns.map(esc).join(',');
  const body = rows.map((r) => columns.map((c) => esc(r[c])).join(',')).join('\n');
  return head + '\n' + body + '\n';
}

interface TableSpec {
  tableId: string;
  displayName: string;
  columns: string[];
  rows: Row[];
  summary: string;
  grain: string;
  when_to_use: string;
  when_not_to_use: string;
  keywords: string[];
  rules: Array<{ kind: string; rules_name: string; content: string; sql?: string; cases?: Array<{ scene: string; values: string[] }>; origin?: 'engineer' | 'business' }>;
}

interface SourceSpec {
  id: string;
  name: string;
  folderName: string;
  tags: string[];
  overview: { summary: string; when_to_use: string; when_not_to_use: string; keywords: string[] };
  rules: Array<{ kind: string; rules_name: string; content: string; sql?: string; cases?: Array<{ scene: string; values: string[] }>; origin?: 'engineer' | 'business' }>;
  tables: TableSpec[];
}

function buildEcommerceSpec(): SourceSpec {
  const p = makePicker(mulberry32(20261201));
  const regions = ['华东', '华南', '华北', '西南', '华中', '东北'];
  const campaigns = ['日常平销', '日常平销', '日常平销', '双11大促', '双12大促', '618返场', '会员日'];
  const payBase = new Date('2026-09-01T00:00:00').getTime();
  const rangeSec = 115 * 24 * 3600;

  const surnames = ['林', '陈', '苏', '周', '许', '叶', '沈', '顾', '陆', '江', '唐', '方', '宋', '韩', '梁', '郑'];
  const given = ['晓', '安然', '子墨', '一诺', '清禾', '景行', '雨桐', '知远', '若曦', '书瑶', '亦辰', '星野', '嘉树', '明轩', '念青', '语汐'];
  const customers: Row[] = [];
  for (let i = 1; i <= 120; i++) {
    const regOffset = p.int(0, 960) * 86400;
    customers.push({
      customer_id: 'C' + pad(i, 4),
      customer_name: p.pick(surnames) + p.pick(given),
      gender: p.pick(['女', '男', '女', '女']),
      age_group: p.weighted([['18-24岁', 18], ['25-30岁', 30], ['31-40岁', 28], ['41-50岁', 16], ['50岁以上', 8]]),
      region: p.pick(regions),
      city_tier: p.weighted([['一线', 20], ['新一线', 32], ['二线', 30], ['三线及以下', 18]]),
      member_level: p.weighted([['普通会员', 42], ['银卡会员', 28], ['金卡会员', 20], ['黑金会员', 10]]),
      register_date: fmtDate(new Date(new Date('2024-01-01').getTime() + regOffset * 1000)),
      acquisition_channel: p.weighted([['自然搜索', 26], ['直播投流', 28], ['老客推荐', 18], ['线下门店', 12], ['内容种草', 16]]),
    });
  }

  const cats: Array<[string, string, string[]]> = [
    ['女装服饰', '针织衫/连衣裙', ['森野针织衫', '沐岚碎花裙', '简语阔腿裤', '北屿风衣外套']],
    ['男装服饰', '卫衣/T恤', ['青禾重磅卫衣', '森野纯棉T恤', '简语工装衬衫', '北屿休闲夹克']],
    ['美妆个护', '护肤/洗护', ['沐岚修护精华', '青禾氨基酸洁面', '简语保湿面霜', '森野香氛沐浴露']],
    ['家居日用', '收纳/床品', ['北屿四件套', '简语桌面收纳盒', '青禾保温杯', '森野香薰蜡烛']],
    ['食品饮料', '茶饮/零食', ['青禾冷萃茶包', '森野每日坚果', '沐岚黑巧克力', '北屿冻干咖啡']],
    ['数码配件', '充电/音频', ['繁星磁吸充电宝', '繁星降噪耳机', '简语机械键盘', '青禾桌面支架']],
  ];
  const brands = ['森野', '沐岚', '简语', '青禾', '北屿', '繁星'];
  const skuRows: Row[] = [];
  for (let i = 1; i <= 80; i++) {
    const cat = cats[(i - 1) % cats.length];
    const listPrice = p.money(39, 499);
    const salePrice = Math.round(listPrice * p.pick([0.75, 0.85, 0.9, 1]) * 100) / 100;
    const costPrice = Math.round(salePrice * (0.42 + (i % 5) * 0.04) * 100) / 100;
    skuRows.push({
      sku_id: 'SKU' + (1000 + i),
      product_name: cat[2][(i - 1) % cat[2].length] + ' ' + (['经典款', '轻享款', 'Pro款', '限定色'][i % 4]),
      category_l1: cat[0],
      category_l2: cat[1],
      brand: p.pick(brands),
      cost_price: costPrice,
      list_price: listPrice,
      sale_price: salePrice,
      stock_qty: p.int(20, 580),
      shelf_status: p.weighted([['在售', 76], ['清仓', 15], ['下架', 9]]),
    });
  }

  const orderStatusPairs: Array<[string, number]> = [
    ['已完成', 44], ['已支付', 24], ['部分退款', 7], ['全额退款', 9], ['已取消', 8], ['待付款', 8],
  ];
  const orders: Row[] = [];
  for (let i = 1; i <= 300; i++) {
    const sku = skuRows[Math.floor(p.int(0, skuRows.length - 1))];
    const qty = p.weighted([['1', 60], ['2', 26], ['3', 10], ['4', 4]]);
    const quantity = Number(qty);
    const campaign = p.pick(campaigns);
    const unitPrice = Number(sku.sale_price);
    const discount = campaign === '双11大促' || campaign === '618返场' ? Math.round(unitPrice * quantity * 0.12 * 100) / 100 : (p.int(0, 3) === 0 ? p.money(3, 15) : 0);
    const freight = unitPrice * quantity >= 99 ? 0 : 6;
    const payAmount = Math.round((unitPrice * quantity - discount + freight) * 100) / 100;
    const st = p.weighted(orderStatusPairs);
    orders.push({
      order_id: 'SO' + (20260900 + i),
      customer_id: p.pick(customers).customer_id as string,
      sku_id: sku.sku_id,
      order_time: fmtDateTime(new Date(payBase), p.int(0, rangeSec)),
      channel: p.weighted([['天猫', 28], ['抖音', 26], ['京东', 20], ['拼多多', 16], ['私域小程序', 10]]),
      region: p.pick(regions),
      campaign,
      quantity,
      sale_price: unitPrice,
      discount_amount: discount,
      freight_amount: freight,
      pay_amount: payAmount,
      order_status: st,
    });
  }

  const refundReasons = ['尺码不合适', '质量问题', '物流破损', '拍错多拍', '不想要了', '与描述不符'];
  const refunds: Row[] = [];
  const refundableOrders = orders.filter((o) => o.order_status !== '待付款' && o.order_status !== '已取消');
  for (let i = 1; i <= 70; i++) {
    const ord = refundableOrders[i * 2 - 1];
    const amt = Math.round(Number(ord.pay_amount) * (i % 3 === 0 ? 0.5 : 1) * 100) / 100;
    refunds.push({
      refund_id: 'RF' + pad(i, 4),
      order_id: ord.order_id,
      apply_time: ord.order_time,
      refund_amount: amt,
      refund_reason: refundReasons[i % refundReasons.length],
      refund_type: amt < Number(ord.pay_amount) || i % 4 !== 0 ? '仅退款' : '退货退款',
      refund_status: p.weighted([['退款成功', 80], ['审核中', 10], ['已拒绝', 10]]),
    });
  }

  const transactions: Row[] = [];
  const paidCandidateOrders = orders.filter((o) => o.order_status !== '待付款');
  for (let i = 1; i <= 260; i++) {
    const ord = paidCandidateOrders[i % paidCandidateOrders.length];
    const okTxn = p.weighted([['支付成功', 88], ['支付失败', 12]]) === '支付成功';
    const payAmt = okTxn ? Number(ord.pay_amount) : Math.round(Number(ord.pay_amount) * 0.5 * 100) / 100;
    transactions.push({
      txn_id: 'TX' + pad(i, 6),
      order_id: ord.order_id,
      pay_method: p.weighted([['微信支付', 38], ['支付宝', 34], ['云闪付', 10], ['银行卡', 10], ['花呗分期', 8]]),
      pay_time: ord.order_time,
      pay_amount: payAmt,
      channel_fee: okTxn ? Math.round(payAmt * 0.006 * 100) / 100 : 0,
      txn_status: okTxn ? '支付成功' : '支付失败',
    });
  }

  const logistics: Row[] = [];
  const shipCandidateOrders = orders.filter((o) => ['已完成', '已支付', '部分退款', '全额退款'].indexOf(String(o.order_status)) >= 0);
  for (let i = 1; i <= 240; i++) {
    const ord = shipCandidateOrders[i % shipCandidateOrders.length];
    const lst = p.weighted([['已签收', 82], ['运输中', 14], ['派送异常', 4]]);
    logistics.push({
      shipment_id: 'LG' + pad(i, 6),
      order_id: ord.order_id,
      carrier: p.weighted([['中通快递', 24], ['圆通速递', 22], ['顺丰速运', 20], ['韵达快递', 20], ['京东物流', 14]]),
      ship_time: ord.order_time,
      dest_region: ord.region,
      logistics_status: lst,
      transit_hours: lst === '已签收' ? p.int(18, 108) : '',
      shipping_cost: p.money(4.5, 16),
    });
  }

  const validStatusSql = "'已支付', '已完成', '部分退款'";

  return {
    id: 'builtin-ecommerce',
    name: '示例 · 电商零售全链路（模拟数据）',
    folderName: 'ecommerce',
    tags: ['示例数据', '电商零售', '模拟'],
    overview: {
      summary: '电商零售全链路模拟数据集（全部为程序合成的虚构数据，含订单、客户、SKU、退款、交易、物流 6 张表）',
      when_to_use: '适合零配置体验与学习多表分析：GMV 与大促渠道表现、会员分层复购、品类与 SKU 销售及毛利估算、退款原因分布、支付成功率与物流履约时效。',
      when_not_to_use: '所有金额、人名与品牌均为虚构模拟值，严禁用于真实经营决策或财务汇报；分析软件产品运营指标请切换到另一示例源（SaaS 产品运营）。',
      keywords: ['示例数据', '模拟数据', '电商', '零售', 'GMV', '大促', '客单价', '会员复购', '品类毛利', '物流时效'],
    },
    rules: [
      { kind: '业务规则', rules_name: '模拟数据使用边界', origin: 'business', content: '本数据源所有记录均由固定随机种子程序生成（姓名、品牌、金额均为虚构），仅用于功能体验、找表演示与分析练习；输出分析结论时必须说明是模拟数据，不得包装成真实企业经营成果。' },
      { kind: '连表规则', rules_name: '六表主外键关联关系', origin: 'engineer', content: 'orders.customer_id = customers.customer_id；orders.sku_id = sku_products.sku_id；refunds.order_id、transactions.order_id、logistics.order_id 均关联 orders.order_id。后三张表与订单为一对多或尝试记录关系，关联后直接 SUM(orders.pay_amount) 会造成金额重复放大，必须先聚合子表或去重订单号。' },
      { kind: '业务规则', rules_name: '金额单位与统计基数约定', origin: 'business', content: '所有金额字段单位均为人民币元（保留 2 位小数）。涉及一对多子表（退款、支付尝试）关联主表时，统计订单总额必须先对 orders.order_id 去重（如按订单子查询预聚合），子表金额则按各表自身口径汇总。' },
    ],
    tables: [
      {
        tableId: 'orders', displayName: '订单主表', columns: ['order_id', 'customer_id', 'sku_id', 'order_time', 'channel', 'region', 'campaign', 'quantity', 'sale_price', 'discount_amount', 'freight_amount', 'pay_amount', 'order_status'], rows: orders,
        summary: '电商订单主表（模拟数据，一行对应一笔订单，记录成交商品、实付金额、优惠、渠道、大促活动与订单状态）',
        grain: '一行 = 一笔订单（order_id 唯一）',
        when_to_use: '分析 GMV/成交额、订单量、客单价、渠道占比、大促活动（如双11/会员日）拉动效果、区域销售分布与订单状态结构时使用。',
        when_not_to_use: '不要单独用本表分析退款原因明细（需关联退款表）、物流运输时效（需关联物流表）或支付通道成功率（需关联交易流水表）。',
        keywords: ['订单', 'GMV', '成交额', '客单价', '大促', '渠道', '区域销售', '双11', '销量'],
        rules: [
          { kind: '业务规则', rules_name: '有效成交额 GMV 口径', origin: 'business', content: '默认有效成交额（GMV）统计 order_status 为「已支付」「已完成」「部分退款」的订单 pay_amount 之和（pay_amount 为优惠后含运费实付金额）；待付款、已取消与全额退款均不计入有效成交额（全额退款订单的退款损失由退款率单独度量）。若用户要求不含运费的商品口径，需说明改用 quantity*sale_price-discount_amount 计算。' },
          { kind: '计算公式', rules_name: '客单价计算公式', origin: 'business', content: '客单价（AOV）= 有效订单实付总额 / 有效去重订单数，即 SUM(pay_amount) / COUNT(DISTINCT order_id)（限定有效 order_status）。' },
          { kind: '反问规则', rules_name: '销售额口径与时间范围确认', origin: 'business', content: '仅当用户完全笼统地只问「卖得怎么样/生意好不好」且未给出任何时间范围或具体指标时，才先简要确认统计月份与是否限定活动/渠道；若用户已明确给出时间窗口或具体指标（如成交额趋势、环比、某月GMV），不触发打断，直接按默认口径（有效成交、按 order_time 统计）计算并给出完整结论，仅在末尾用一行说明默认口径与可切换维度。' },
          { kind: '枚举场景', rules_name: '订单状态枚举对照', origin: 'business', content: 'order_status 取值含义如下，统计收入与履约漏斗时不可混用：', cases: [
            { scene: '计入有效成交额', values: ['已支付', '已完成', '部分退款'] },
            { scene: '不计入有效成交额（含已全额退款订单）', values: ['待付款', '已取消', '全额退款'] },
          ] },
          { kind: '示例 SQL', rules_name: '各渠道有效 GMV 与客单价排行', origin: 'engineer', content: '对比各销售渠道的有效成交额、成交笔数与客单价：', sql: 'SELECT channel, COUNT(DISTINCT order_id) AS order_cnt, ROUND(SUM(pay_amount), 2) AS gmv, ROUND(SUM(pay_amount) / COUNT(DISTINCT order_id), 2) AS aov FROM orders WHERE order_status IN (' + validStatusSql + ') GROUP BY channel ORDER BY gmv DESC' },
        ],
      },
      {
        tableId: 'customers', displayName: '客户维度表', columns: ['customer_id', 'customer_name', 'gender', 'age_group', 'region', 'city_tier', 'member_level', 'register_date', 'acquisition_channel'], rows: customers,
        summary: '客户会员维度表（虚构模拟会员档案，记录会员等级、年龄带、城市线级、注册日期与获客渠道）',
        grain: '一行 = 一位模拟客户（customer_id 唯一）',
        when_to_use: '分析会员等级结构、城市线级与年龄段人群分布、获客渠道来源占比，以及与订单关联计算会员复购率、各等级人均贡献时使用。',
        when_not_to_use: '本表不含消费金额，不能单独分析客单价或销售额；也不要在对外汇报中展示具体姓名名单（虽为虚构合成名）。',
        keywords: ['客户', '会员', '会员等级', '人群画像', '城市线级', '获客渠道', '复购', '年龄段'],
        rules: [
          { kind: '业务规则', rules_name: '虚构会员说明与名单输出约束', origin: 'business', content: 'customer_name 为程序合成的虚构中文名，不代表真实自然人。画像分析优先按 member_level / city_tier / age_group / acquisition_channel 聚合并给出占比，非用户明确要求不逐条罗列姓名清单。' },
          { kind: '连表规则', rules_name: '客户与订单关联键', origin: 'engineer', content: '通过 customer_id 与订单主表 orders.customer_id 关联（1:N）。统计下单客户数或复购人数时使用 COUNT(DISTINCT c.customer_id) 避免重复计数。' },
          { kind: '计算公式', rules_name: '会员复购率公式', origin: 'business', content: '复购率 = 窗口内有效订单数 ≥ 2 的去重客户数 / 窗口内至少有 1 笔有效订单的去重客户数；必须先按 customer_id 子查询聚合 COUNT(order_id) 后再用 CASE 统计，不能直接在明细行上求平均。' },
          { kind: '示例 SQL', rules_name: '各会员等级人数与新增分布', origin: 'engineer', content: '查看不同会员等级与获客渠道的客户规模（纯客户维度统计）：', sql: 'SELECT member_level, acquisition_channel, COUNT(*) AS customer_cnt FROM customers WHERE register_date >= \'2024-06-01\' GROUP BY member_level, acquisition_channel ORDER BY customer_cnt DESC' },
        ],
      },
      {
        tableId: 'sku_products', displayName: 'SKU 商品维度表', columns: ['sku_id', 'product_name', 'category_l1', 'category_l2', 'brand', 'cost_price', 'list_price', 'sale_price', 'stock_qty', 'shelf_status'], rows: skuRows,
        summary: 'SKU 商品维度表（模拟商品档案，含一级/二级品类、虚构品牌、吊牌价、日常售价、成本价、库存与上下架状态）',
        grain: '一行 = 一个商品 SKU（sku_id 唯一）',
        when_to_use: '分析品类结构、品牌分布、商品成本与定价倍率、库存水位，以及与订单关联估算品类销售额与毛利贡献时使用。',
        when_not_to_use: '本表 sale_price 是当前日常标价快照；分析历史某笔订单的实际成交单价应以订单表 orders.sale_price 为准，而非直接取本表当前标价。',
        keywords: ['SKU', '商品', '品类', '品牌', '成本价', '毛利', '库存', '吊牌价', '上下架'],
        rules: [
          { kind: '业务规则', rules_name: '历史成交价与当前标价区分', origin: 'business', content: 'sku_products.sale_price 是商品当前售价快照，可能随调价变化；订单成交时的单价在 orders.sale_price。计算订单级成交金额与毛利时优先使用 orders.sale_price，仅在估算未成交商品潜在毛利时使用本表 sale_price。' },
          { kind: '计算公式', rules_name: '订单成交毛利估算公式', origin: 'business', content: '单 SKU 估算毛利 = (orders.sale_price - sku_products.cost_price) * orders.quantity；估算毛利率 = (orders.sale_price - cost_price) / orders.sale_price。注意未扣除平台佣金与履约运费成本（需说明这是商品毛利估算口径）。' },
          { kind: '枚举场景', rules_name: '品类与上架状态枚举', origin: 'business', content: '商品维度常用分组字段取值集合：', cases: [
            { scene: '一级品类 category_l1', values: ['女装服饰', '男装服饰', '美妆个护', '家居日用', '食品饮料', '数码配件'] },
            { scene: '上架状态 shelf_status', values: ['在售', '清仓', '下架'] },
          ] },
          { kind: '示例 SQL', rules_name: '各一级品类销量与估算毛利贡献', origin: 'engineer', content: '关联订单与 SKU 表，按一级品类统计已支付/已完成订单的销量与商品毛利估算：', sql: 'SELECT p.category_l1, SUM(o.quantity) AS sold_qty, ROUND(SUM((o.sale_price - p.cost_price) * o.quantity), 2) AS est_gross_profit FROM orders o JOIN sku_products p ON o.sku_id = p.sku_id WHERE o.order_status IN (\'已支付\', \'已完成\') GROUP BY p.category_l1 ORDER BY est_gross_profit DESC' },
        ],
      },
      {
        tableId: 'refunds', displayName: '退款售后表', columns: ['refund_id', 'order_id', 'apply_time', 'refund_amount', 'refund_reason', 'refund_type', 'refund_status'], rows: refunds,
        summary: '退款售后记录表（模拟退款申请，含退款原因、退款类型、申请时间与退款状态）',
        grain: '一行 = 一笔退款申请（refund_id 唯一，同一订单理论上最多对应一次主退款记录）',
        when_to_use: '分析退款原因排行、仅退款与退货退款结构、退款审核/拒绝情况、退款金额损失与整体退款率时使用。',
        when_not_to_use: '未统计全部退款时（审核中/已拒绝）不要把 refund_amount 全额当作实际退款损失；查正常成交额不要用本表。',
        keywords: ['退款', '售后', '退款原因', '退货退款', '仅退款', '退款率', '退款金额'],
        rules: [
          { kind: '业务规则', rules_name: '实际退款损失只计退款成功', origin: 'business', content: '统计实际退款金额与资金损失时，必须过滤 refund_status = \'退款成功\'；「审核中」与「已拒绝」只能计入申请量，不得直接计入实际退款支出。' },
          { kind: '计算公式', rules_name: '金额退款率公式', origin: 'business', content: '金额退款率 = 退款成功的 refund_amount 合计 / 同期有效支付订单（已支付、已完成、部分退款）的 pay_amount 合计；按笔数口径需用去重后的退款成功订单数除以有效支付订单数，计算前向用户说明用的是哪一种。' },
          { kind: '反问规则', rules_name: '退款率分子分母口径澄清', origin: 'business', content: '仅当用户只问「退款率高不高」且完全未说明统计时间范围时，先确认时间窗口；若已给出时间范围或具体退款指标，默认按金额口径（退款成功的 refund_amount 合计 ÷ 同期有效支付 GMV、按原订单下单时间对齐）直接算出结论，末尾一行注明所用口径及可按笔数切换即可，不做问卷式追问。' },
          { kind: '枚举场景', rules_name: '退款原因枚举清单', origin: 'business', content: 'refund_reason 常见归因类别：', cases: [
            { scene: '商品自身问题', values: ['尺码不合适', '质量问题', '与描述不符'] },
            { scene: '履约与主观原因', values: ['物流破损', '拍错多拍', '不想要了'] },
          ] },
          { kind: '示例 SQL', rules_name: '退款原因金额与笔数分布', origin: 'engineer', content: '统计退款成功记录中各退款原因的笔数与金额排行：', sql: 'SELECT refund_reason, COUNT(*) AS refund_cnt, ROUND(SUM(refund_amount), 2) AS refund_total FROM refunds WHERE refund_status = \'退款成功\' GROUP BY refund_reason ORDER BY refund_total DESC' },
        ],
      },
      {
        tableId: 'transactions', displayName: '交易流水表', columns: ['txn_id', 'order_id', 'pay_method', 'pay_time', 'pay_amount', 'channel_fee', 'txn_status'], rows: transactions,
        summary: '支付交易流水表（模拟支付尝试记录，含支付方式、支付金额、通道手续费与交易状态）',
        grain: '一行 = 一次支付尝试流水（txn_id 唯一；同一 order_id 可能出现多次尝试）',
        when_to_use: '分析支付渠道偏好、支付成功率、通道手续费成本，以及订单支付转化漏斗时使用。',
        when_not_to_use: '同一订单可能有多条流水，不能直接 SUM(pay_amount) 当作订单成交额（会包含失败尝试金额），成交额口径请用订单主表 orders.pay_amount。',
        keywords: ['交易', '支付流水', '支付方式', '支付成功率', '手续费', '支付失败'],
        rules: [
          { kind: '业务规则', rules_name: '支付流水与订单成交额区分', origin: 'business', content: 'transactions 记录每次支付尝试（含支付失败记录），一笔订单可能有多条记录。汇总平台成交额请用 orders.pay_amount（限定有效订单状态），本表仅用于支付渠道行为、成功率与手续费分析。' },
          { kind: '计算公式', rules_name: '支付成功率公式', origin: 'business', content: '交易笔数成功率 = txn_status = \'支付成功\' 的笔数 / 全部交易尝试笔数 COUNT(*)；支付成功金额 = SUM(CASE WHEN txn_status = \'支付成功\' THEN pay_amount ELSE 0 END)。' },
          { kind: '示例 SQL', rules_name: '各支付方式成功率与手续费统计', origin: 'engineer', content: '按支付方式汇总支付尝试次数、成功次数与成功交易的手续费合计：', sql: 'SELECT pay_method, COUNT(*) AS attempts, SUM(CASE WHEN txn_status = \'支付成功\' THEN 1 ELSE 0 END) AS success_cnt, ROUND(SUM(CASE WHEN txn_status = \'支付成功\' THEN channel_fee ELSE 0 END), 2) AS fee_sum FROM transactions GROUP BY pay_method ORDER BY attempts DESC' },
        ],
      },
      {
        tableId: 'logistics', displayName: '物流履约表', columns: ['shipment_id', 'order_id', 'carrier', 'ship_time', 'dest_region', 'logistics_status', 'transit_hours', 'shipping_cost'], rows: logistics,
        summary: '物流履约配送表（模拟发货包裹记录，含承运快递、物流状态、运输时长小时与运费成本）',
        grain: '一行 = 一个物流包裹运单（shipment_id 唯一，对应一笔发货订单）',
        when_to_use: '分析各快递公司承运份额、平均运输时效（小时）、区域物流表现、异常派送率与物流运费成本时使用。',
        when_not_to_use: '待付款、已取消订单没有物流记录；计算平均运输时长必须过滤未签收（transit_hours 为空的记录），不能把空值当 0 参与平均。',
        keywords: ['物流', '快递', '发货', '运输时效', '签收', '派送异常', '运费成本', '顺丰'],
        rules: [
          { kind: '业务规则', rules_name: '运输时效只统计已签收非空值', origin: 'business', content: 'transit_hours 仅在已签收记录上有数值，运输中与派送异常记录为空字符串；计算平均运输时长或签收时效达标率时必须限定 logistics_status = \'已签收\'，避免把未送达包裹混入或把空值当 0。' },
          { kind: '枚举场景', rules_name: '物流状态枚举', origin: 'business', content: 'logistics_status 取值及含义：', cases: [
            { scene: '已完成履约', values: ['已签收'] },
            { scene: '在途或异常', values: ['运输中', '派送异常'] },
          ] },
          { kind: '示例 SQL', rules_name: '各快递公司平均签收时效与运费对比', origin: 'engineer', content: '对比各承运商已签收包裹的平均运输小时数、平均物流成本与包裹量：', sql: 'SELECT carrier, COUNT(*) AS signed_cnt, ROUND(AVG(transit_hours), 1) AS avg_hours, ROUND(AVG(shipping_cost), 2) AS avg_cost FROM logistics WHERE logistics_status = \'已签收\' GROUP BY carrier ORDER BY avg_hours ASC' },
        ],
      },
    ],
  };
}

function buildSaasSpec(): SourceSpec {
  const p = makePicker(mulberry32(20261202));
  const industries = ['互联网软件', '教育培训', '智能制造', '金融服务', '医疗健康', '新能源', '文化传媒'];
  const nameA = ['远山', '青木', '星火', '云梯', '白鹭', '峰行', '澄明', '瀚海', '微光', '蓝湾'];
  const nameB = ['科技', '网络', '智能', '数字', '信息', '创新', '云科', '数据'];

  const accounts: Row[] = [];
  for (let i = 1; i <= 100; i++) {
    const tier = p.weighted([['免费版', 28], ['标准版', 30], ['专业版', 28], ['旗舰版', 14]]);
    const seatQuota = tier === '免费版' ? p.int(5, 20) : tier === '标准版' ? p.int(20, 80) : tier === '专业版' ? p.int(80, 300) : p.int(300, 1200);
    accounts.push({
      account_id: 'AC' + (1000 + i),
      company_code: nameA[i % nameA.length] + nameB[(i * 3) % nameB.length] + (i > 80 ? String(i) : ''),
      industry: p.pick(industries),
      size_band: p.weighted([['1-50人', 30], ['51-200人', 32], ['201-500人', 22], ['501-1000人', 12], ['1000人以上', 4]]),
      plan_tier: tier,
      region: p.weighted([['华东', 34], ['华北', 24], ['华南', 24], ['西南', 12], ['海外', 6]]),
      onboard_month: '2026-' + pad(p.int(1, 11)),
      success_owner: 'CSM-0' + p.int(1, 8),
      seat_quota: seatQuota,
    });
  }

  const modules = ['协同文档', '自动化流程', '数据看板', '开放接口', '权限管理', '智能问答'];
  const featureAdoption: Row[] = [];
  for (const m of ['2026-10', '2026-11', '2026-12']) {
    for (const acc of accounts) {
      const seats = Number(acc.seat_quota);
      const actSeats = Math.max(1, Math.min(seats, Math.round(seats * (0.25 + p.int(0, 55) / 100))));
      featureAdoption.push({
        stat_month: m,
        account_id: acc.account_id,
        module_name: p.pick(modules),
        active_seats: actSeats,
        action_count: actSeats * p.int(15, 120),
        ai_call_count: p.int(0, actSeats * 12),
        storage_gb: Math.round(p.money(0.5, seats * 1.8) * 10) / 10,
      });
    }
  }

  const supportTickets: Row[] = [];
  const ticketCats = ['账号与权限', '数据导入导出', '同步异常', '计费疑问', '功能建议', '缺陷反馈'];
  for (let i = 1; i <= 200; i++) {
    const pr = p.weighted([['P0紧急', 5], ['P1高', 20], ['P2中', 45], ['P3低', 30]]);
    const baseMin = pr === 'P0紧急' ? p.int(3, 25) : pr === 'P1高' ? p.int(10, 60) : p.int(20, 240);
    supportTickets.push({
      ticket_id: 'TK' + pad(i, 5),
      account_id: p.pick(accounts).account_id as string,
      created_at: fmtDateTime(new Date('2026-10-01T00:00:00'), p.int(0, 86 * 86400)),
      channel: p.weighted([['在线客服', 40], ['工单系统', 30], ['邮件', 18], ['专属服务群', 12]]),
      priority: pr,
      category: p.pick(ticketCats),
      first_reply_min: baseMin,
      resolve_hours: Math.round((pr === 'P0紧急' ? p.money(0.5, 8) : p.money(1, 48)) * 10) / 10,
      csat_score: p.weighted([['5', 45], ['4', 30], ['3', 12], ['未评价', 13]]),
    });
  }

  const releases: Row[] = [];
  for (let i = 1; i <= 48; i++) {
    const major = i % 12 === 0;
    releases.push({
      release_id: 'REL' + pad(i, 3),
      version_tag: 'v' + (3 + Math.floor((i - 1) / 24)) + '.' + (Math.floor((i - 1) / 4) % 6) + '.' + ((i - 1) % 4),
      release_date: fmtDate(new Date(new Date('2025-12-01').getTime() + i * 7 * 86400 * 1000)),
      release_type: i % 9 === 0 ? '紧急热修复' : (major ? '功能大版本' : '常规迭代'),
      feature_count: major ? p.int(8, 20) : p.int(1, 8),
      bugfix_count: p.int(3, 25),
      lead_time_days: Math.round(p.money(3, 28) * 10) / 10,
      rollback_flag: i % 11 === 0 ? 1 : 0,
    });
  }

  const incidents: Row[] = [];
  for (let i = 1; i <= 36; i++) {
    const sev = p.weighted([['S1致命', 8], ['S2严重', 32], ['S3一般', 60]]);
    incidents.push({
      incident_id: 'IN' + pad(i, 4),
      component: p.pick(['统一登录', '文件存储', '实时同步', '消息推送', '报表引擎']),
      severity: sev,
      start_time: fmtDateTime(new Date('2026-07-01T00:00:00'), p.int(0, 175 * 86400)),
      duration_min: sev === 'S1致命' ? p.int(60, 240) : sev === 'S2严重' ? p.int(25, 120) : p.int(5, 45),
      cause_type: p.pick(['代码缺陷', '配置变更', '云资源故障', '流量突增', '慢查询']),
      review_status: p.weighted([['已复盘', 78], ['待复盘', 22]]),
    });
  }

  return {
    id: 'builtin-saas',
    name: '示例 · SaaS 产品运营与客户成功（模拟数据）',
    folderName: 'saas',
    tags: ['示例数据', 'SaaS运营', '模拟'],
    overview: {
      summary: 'SaaS 软件产品运营与客户成功模拟数据集（虚构数据，含企业账户、功能使用、支持工单、版本发布、服务事故 5 张表，不含任何电商订单/SKU 数据）',
      when_to_use: '适合练习软件行业 SaaS 运营分析：套餐层级与行业分布、功能模块渗透率与活跃度、客户成功工单响应与满意度、版本交付节奏与回滚率、服务稳定性与故障根因复盘。',
      when_not_to_use: '全部为虚构模拟数据，仅用于功能体验与分析练习；电商零售成交额、商品毛利或物流分析请使用电商零售示例源。',
      keywords: ['示例数据', '模拟数据', 'SaaS', '产品运营', '客户成功', '功能渗透', '工单满意度', '版本发布', '服务可用性'],
    },
    rules: [
      { kind: '业务规则', rules_name: 'SaaS 模拟数据边界声明', origin: 'business', content: '本数据源公司与工单数据均由固定种子算法虚构生成，不包含任何真实企业商业机密；分析结论仅用于产品运营分析演示与 SQL 练习，回答时应提示数据为模拟数据。' },
      { kind: '连表规则', rules_name: '五表关联键与粒度差异', origin: 'engineer', content: 'accounts.account_id 与 feature_adoption.account_id、support_tickets.account_id 关联；releases 与 incidents 是平台侧事件表（无 account_id 外键，不要强行按账户 JOIN）。feature_adoption 的粒度是「月份 + 账户 + 模块」，汇总单账户活跃席位数时若跨模块 SUM(active_seats) 会重复计算同一人，必须说明口径或用模块去重分析。' },
      { kind: '计算公式', rules_name: '服务可用性损失分钟估算口径', origin: 'business', content: '平台侧月度不可用时长可基于 incidents 表按 start_time 所在月份汇总 duration_min（注意：incidents 为合成样本事件而非全量监控探针，输出时需说明是按样本事故记录统计的累计故障时长，非严格 SLA 百分比，除非用户给出月度总分钟数 43200 作为分母假设）。' },
    ],
    tables: [
      {
        tableId: 'accounts', displayName: '企业账户维度表', columns: ['account_id', 'company_code', 'industry', 'size_band', 'plan_tier', 'region', 'onboard_month', 'success_owner', 'seat_quota'], rows: accounts,
        summary: 'SaaS 企业团队账户维度表（模拟签约企业档案，含行业、团队规模带、套餐版本、区域、开通月份与席位数配额）',
        grain: '一行 = 一个企业团队账户（account_id 唯一）',
        when_to_use: '分析套餐层级结构、不同行业与团队规模分布、各客户成功负责人（CSM）名下客户数与席位配额，以及与功能使用或工单表关联做分层运营分析。',
        when_not_to_use: '本表不含月度实际活跃使用数据或具体工单明细，需关联 feature_adoption 或 support_tickets 才能分析使用深度。',
        keywords: ['企业账户', '套餐', '行业分布', '客户成功', '席位配额', '开通月份', 'CSM'],
        rules: [
          { kind: '业务规则', rules_name: '套餐版本与席位数关系说明', origin: 'business', content: 'plan_tier（免费版/标准版/专业版/旗舰版）决定大致席位数配额范围；统计客户数量按 COUNT(*) 或 COUNT(DISTINCT account_id)，统计潜在席位规模用 SUM(seat_quota)，两者含义不同需在汇报中区分。' },
          { kind: '连表规则', rules_name: '账户维度与明细事实关联', origin: 'engineer', content: 'accounts.account_id 一对多关联 feature_adoption.account_id 与 support_tickets.account_id；按套餐统计工单数或月均使用量时建议先按 account_id + 月份/类别预聚合再 JOIN，防止一对多放大。' },
          { kind: '枚举场景', rules_name: '套餐与行业枚举值', origin: 'business', content: '常用分组字段取值集合：', cases: [
            { scene: '套餐层级 plan_tier', values: ['免费版', '标准版', '专业版', '旗舰版'] },
            { scene: '所属行业 industry', values: ['互联网软件', '教育培训', '智能制造', '金融服务', '医疗健康', '新能源', '文化传媒'] },
          ] },
          { kind: '示例 SQL', rules_name: '各套餐层级账户数与席位配额汇总', origin: 'engineer', content: '查看各套餐的客户账户数量与总席位配额：', sql: 'SELECT plan_tier, COUNT(*) AS account_cnt, SUM(seat_quota) AS total_seat_quota FROM accounts GROUP BY plan_tier ORDER BY total_seat_quota DESC' },
        ],
      },
      {
        tableId: 'feature_adoption', displayName: '功能使用月度表', columns: ['stat_month', 'account_id', 'module_name', 'active_seats', 'action_count', 'ai_call_count', 'storage_gb'], rows: featureAdoption,
        summary: '产品功能模块月度使用明细表（模拟数据，按月份 × 账户 × 模块记录活跃席位、使用动作次数、AI 调用量与存储用量）',
        grain: '一行 = 一个账户在某个月对某一个功能模块的使用汇总（stat_month + account_id + module_name）',
        when_to_use: '分析各功能模块活跃席位规模、动作使用频次、AI 功能渗透与调用趋势、模块间月度对比（2026-10 至 2026-12）时使用。',
        when_not_to_use: '由于同一账户在同一月份会使用多个模块，不能直接把不同模块的 active_seats 相加当作「总活跃用户数」；跨模块去重人数需要用户级明细（本表为模块粒度汇总）。',
        keywords: ['功能使用', '活跃席位', '模块渗透', '使用频次', 'AI调用', '存储用量', '月度趋势'],
        rules: [
          { kind: '业务规则', rules_name: '跨模块活跃席位不可直接相加', origin: 'business', content: '本表粒度是「月份+账户+模块」，同一员工在同月可能使用多个模块。跨模块汇总时说明这是「模块活跃席位人次」而非去重人数；只有按单一模块跨月对比或单账户内看单模块时才直接聚合 active_seats。' },
          { kind: '计算公式', rules_name: 'AI 功能调用渗透率参考公式', origin: 'business', content: 'AI 人均调用强度 = SUM(ai_call_count) / NULLIF(SUM(active_seats), 0)（在同一 stat_month 和 module_name 内比较，避免跨模块分母重复放大）；月度环比增长率 = (本月值 - 上月值) / 上月值。' },
          { kind: '示例 SQL', rules_name: '各功能模块月度活跃席位与动作趋势', origin: 'engineer', content: '按月与功能模块汇总活跃席位数（人次口径）与操作动作总数：', sql: 'SELECT stat_month, module_name, SUM(active_seats) AS seat_hits, SUM(action_count) AS total_actions FROM feature_adoption WHERE stat_month >= \'2026-10\' GROUP BY stat_month, module_name ORDER BY stat_month ASC, seat_hits DESC' },
        ],
      },
      {
        tableId: 'support_tickets', displayName: '支持工单表', columns: ['ticket_id', 'account_id', 'created_at', 'channel', 'priority', 'category', 'first_reply_min', 'resolve_hours', 'csat_score'], rows: supportTickets,
        summary: '客户服务支持工单表（模拟售后工单记录，含优先级、问题类别、首次响应分钟、解决耗时与满意度评分）',
        grain: '一行 = 一张支持工单（ticket_id 唯一）',
        when_to_use: '分析工单量趋势、P0/P1 高优工单占比、各问题类别（权限/导入导出/同步/缺陷等）分布、首次响应时长、解决时效与满意度评分时使用。',
        when_not_to_use: 'csat_score 含「未评价」文本值，不能直接对整列求平均；满意度均值需只统计数字评分记录。',
        keywords: ['工单', '客户支持', '响应时长', '解决耗时', '满意度', 'CSAT', '优先级', '售后问题'],
        rules: [
          { kind: '业务规则', rules_name: '满意度评分排除「未评价」', origin: 'business', content: 'csat_score 混合了数字评分（1~5）与文本「未评价」。计算平均满意度或好评率时必须先过滤 csat_score <> \'未评价\'（或 CAST 为数值），并同时报告评价回收率（已评价工单数 / 总工单数）。' },
          { kind: '计算公式', rules_name: '高优工单占比公式', origin: 'business', content: '高优先级工单占比 = priority IN (\'P0紧急\', \'P1高\') 的工单数 / 全部工单数 COUNT(*)；平均首次响应分钟 = AVG(first_reply_min)。' },
          { kind: '枚举场景', rules_name: '优先级与工单类别枚举', origin: 'business', content: '工单核心分类字段取值：', cases: [
            { scene: '优先级 priority', values: ['P0紧急', 'P1高', 'P2中', 'P3低'] },
            { scene: '问题类别 category', values: ['账号与权限', '数据导入导出', '同步异常', '计费疑问', '功能建议', '缺陷反馈'] },
          ] },
          { kind: '示例 SQL', rules_name: '各优先级工单响应与满意度表现', origin: 'engineer', content: '按优先级统计工单量、平均首次响应分钟及已评价工单满意度均值：', sql: 'SELECT priority, COUNT(*) AS ticket_cnt, ROUND(AVG(first_reply_min), 1) AS avg_reply_min, ROUND(AVG(CASE WHEN csat_score <> \'未评价\' THEN CAST(csat_score AS REAL) END), 2) AS avg_csat FROM support_tickets GROUP BY priority ORDER BY ticket_cnt DESC' },
        ],
      },
      {
        tableId: 'releases', displayName: '版本发布表', columns: ['release_id', 'version_tag', 'release_date', 'release_type', 'feature_count', 'bugfix_count', 'lead_time_days', 'rollback_flag'], rows: releases,
        summary: '产品版本发布记录表（模拟研发发版数据，含版本号、发布类型、新特性数、缺陷修复数、交付周期与回滚标记）',
        grain: '一行 = 一次软件版本发布（release_id 唯一）',
        when_to_use: '分析发版频率、功能大版本与热修复节奏、平均需求交付周期（lead_time_days）、缺陷修复强度与发版回滚率时使用。',
        when_not_to_use: '本表是平台研发发版指标，与企业账户（accounts）无直接外键关联，不要按账户拆分版本发布数。',
        keywords: ['版本发布', '发版频率', '交付周期', '回滚率', '研发效能', '热修复'],
        rules: [
          { kind: '计算公式', rules_name: '版本回滚率公式', origin: 'business', content: '回滚率 = SUM(rollback_flag) / COUNT(*)（rollback_flag 取值 1 表示回滚、0 表示未回滚）；平均交付周期 = AVG(lead_time_days)。' },
          { kind: '业务规则', rules_name: '交付周期分析排除极端热修复建议', origin: 'business', content: '分析常规功能迭代交付效率时，建议按 release_type 分组对比（紧急热修复 lead_time_days 口径往往为补丁当天上线，与功能版本混合求均值会拉低均值）。' },
          { kind: '枚举场景', rules_name: '版本发布类型枚举', origin: 'business', content: 'release_type 三种发版类型：', cases: [{ scene: '版本发布类型', values: ['功能大版本', '常规迭代', '紧急热修复'] }] },
          { kind: '示例 SQL', rules_name: '各发布类型平均交付周期与回滚次数', origin: 'engineer', content: '按版本发布类型统计发布次数、平均交付周期与回滚次数：', sql: 'SELECT release_type, COUNT(*) AS release_cnt, ROUND(AVG(lead_time_days), 1) AS avg_lead_days, SUM(rollback_flag) AS rollback_cnt FROM releases WHERE release_date >= \'2025-12-01\' GROUP BY release_type ORDER BY release_cnt DESC' },
        ],
      },
      {
        tableId: 'incidents', displayName: '服务事故表', columns: ['incident_id', 'component', 'severity', 'start_time', 'duration_min', 'cause_type', 'review_status'], rows: incidents,
        summary: '线上服务稳定性事故表（模拟故障事件记录，含故障组件、严重级别、持续分钟数、根因类型与复盘状态）',
        grain: '一行 = 一次线上故障事故记录（incident_id 唯一）',
        when_to_use: '分析各系统组件（登录/存储/同步/推送/报表）故障次数、S1/S2 严重事故分布、故障持续时长、根因归因 Top 榜与复盘完成率时使用。',
        when_not_to_use: '记录数为抽样模拟的故障清单，不应直接外推为全公司正式 SLA 达标率（除非用户明确以给定月份总分钟数为分母估算不可用占比）。',
        keywords: ['故障', '事故', '稳定性', 'S1故障', '根因分析', '持续时长', '复盘'],
        rules: [
          { kind: '业务规则', rules_name: '事故时长聚合粒度说明', origin: 'business', content: '统计故障影响时长时按 start_time 归属月份或组件分组 SUM(duration_min)；注意同一起事故跨组件若存在多条独立 incident_id 记录应分别按事件计数，跨月长事故如需精确分摊需额外说明简化口径。' },
          { kind: '枚举场景', rules_name: '事故级别与影响组件枚举', origin: 'business', content: 'severity 与 component 常用取值：', cases: [{ scene: '严重级别 severity', values: ['S1致命', 'S2严重', 'S3一般'] }, { scene: '故障组件 component', values: ['统一登录', '文件存储', '实时同步', '消息推送', '报表引擎'] }] },
          { kind: '示例 SQL', rules_name: '各根因类型事故次数与累计时长排行', origin: 'engineer', content: '统计不同根因类型导致的故障次数与累计持续分钟数：', sql: 'SELECT cause_type, COUNT(*) AS incident_cnt, SUM(duration_min) AS total_downtime_min FROM incidents WHERE duration_min >= 10 GROUP BY cause_type ORDER BY incident_cnt DESC, total_downtime_min DESC' },
        ],
      },
    ],
  };
}

function buildAllSpecs(): SourceSpec[] {
  return [buildEcommerceSpec(), buildSaasSpec()];
}

/** 检查预置源注册时不覆盖同名但已存在的用户自建源 */
async function addSourceIfAbsent(store: DataVoiceStore, spec: SourceSpec, folder: string): Promise<void> {
  const existing = await store.listSources();
  if (existing.some((s) => s.id === spec.id)) return;
  await store.addSource({
    id: spec.id,
    kind: 'local' as SourceKind,
    name: spec.name,
    visibility: 'personal',
    owner: 'data-voice-builtin',
    params: { rootPath: folder },
    tags: spec.tags.slice(),
  });
}

/**
 * 首次初始化两个内置模拟数据源（CSV 文件夹 + 完整预置数据档案）。
 * 幂等保护：marker 文件存在时直接返回（不重新注册已删除的源、不覆盖用户改过的档案）。
 */
export async function ensureBuiltinSamplesSeeded(
  store: DataVoiceStore,
  dataDir: string,
  tenant: string,
): Promise<{ seeded: boolean; sourceIds: string[] }> {
  const baseDir = path.join(dataDir, 'builtin-samples');
  const markerPath = path.join(baseDir, 'seed-v1.json');
  if (fs.existsSync(markerPath)) return { seeded: false, sourceIds: Array.from(BUILTIN_SAMPLE_SOURCE_IDS) };

  const specs = buildAllSpecs();
  fs.mkdirSync(baseDir, { recursive: true });

  for (const spec of specs) {
    const folder = path.join(baseDir, spec.folderName);
    fs.mkdirSync(folder, { recursive: true });
    for (const t of spec.tables) {
      const fp = path.join(folder, t.tableId + '.csv');
      if (!fs.existsSync(fp)) fs.writeFileSync(fp, toCsv(t.rows, t.columns), 'utf8');
    }
    await addSourceIfAbsent(store, spec, folder);

    // 源级概述与规则（仅在还没有正式源规则时初始化，保护已有内容）
    const existSrcProf = await store.readProfile(tenant, spec.id, undefined, 'local').catch(() => null);
    if (!existSrcProf || existSrcProf.rules.length === 0) {
      await store.approveRule(tenant, {
        sourceId: spec.id, sourceKind: 'local', displayName: spec.name,
        direct: { action: 'update_overview', overview: spec.overview, rationale: '预置模拟数据源初始概述（模拟数据说明）' } as never,
      });
      for (const r of spec.rules) {
        await store.approveRule(tenant, {
          sourceId: spec.id, sourceKind: 'local',
          direct: { action: 'add_rule', kind: r.kind, rules_name: r.rules_name, content: r.content, origin: r.origin || 'business', ...(r.sql ? { sql: r.sql } : {}), ...(r.cases ? { cases: r.cases } : {}), rationale: '预置模拟数据源跨表通用规则' } as never,
        });
      }
    }

    // 表级字段快照 + 概述 + 规则（同样先读已有档案避免覆盖）
    for (const t of spec.tables) {
      const exist = await store.readProfile(tenant, spec.id, t.tableId, 'local').catch(() => null);
      await refreshTableProfile(store, tenant, spec.id, t.tableId, t.displayName).catch(() => {});
      if (!exist || exist.rules.length === 0) {
        await store.approveRule(tenant, {
          sourceId: spec.id, tableId: t.tableId, sourceKind: 'local', displayName: t.displayName,
          direct: { action: 'update_overview', overview: { summary: t.summary, when_to_use: t.when_to_use, when_not_to_use: t.when_not_to_use, grain: t.grain, keywords: t.keywords }, rationale: '预置模拟表初始概述（模拟数据说明）' } as never,
        });
        for (const r of t.rules) {
          await store.approveRule(tenant, {
            sourceId: spec.id, tableId: t.tableId, sourceKind: 'local',
            direct: { action: 'add_rule', kind: r.kind, rules_name: r.rules_name, content: r.content, origin: r.origin || 'business', ...(r.sql ? { sql: r.sql } : {}), ...(r.cases ? { cases: r.cases } : {}), rationale: '预置模拟表业务规则与示例' } as never,
          });
        }
      }
    }
  }

  fs.writeFileSync(markerPath, JSON.stringify({ version: 1, seededAt: new Date().toISOString(), sourceIds: specs.map((s) => s.id) }, null, 2) + '\n', 'utf8');
  return { seeded: true, sourceIds: specs.map((s) => s.id) };
}
