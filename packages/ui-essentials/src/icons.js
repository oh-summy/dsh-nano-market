// @oh-summy/ui-essentials — 共享线性图标库（96 款，统一 24x24 线性描边风格）。
// 每条结构：{ id, label, categories: string[], keywords: string[], d: string[] }（d 为 SVG <path> 的 d 属性数组，便于按需构建任意框架或纯 DOM 图标）。

export const ICON_CATEGORIES = [
  { id: "all", label: "全部" },
  { id: "data-analytics", label: "数据与分析" },
  { id: "commerce", label: "电商交易" },
  { id: "finance", label: "财务支付" },
  { id: "customer", label: "客户会员" },
  { id: "logistics", label: "仓储物流" },
  { id: "risk-quality", label: "质量风控" },
  { id: "workflow", label: "流程效率" },
  { id: "general", label: "通用标记" },
];

export const ICON_LIBRARY = [
  // ===== data-analytics 数据与分析（16） =====
  { id: "activity", label: "脉冲体检", categories: ["data-analytics", "risk-quality"], keywords: ["体检", "健康", "波动", "activity", "pulse", "monitor"], d: ["M22 12h-4l-3 9L9 3l-3 9H2"] },
  { id: "trending-up", label: "上升趋势", categories: ["data-analytics"], keywords: ["增长", "上升", "环比涨", "trend", "up", "growth"], d: ["M22 7l-8.5 8.5-5-5L2 17", "M16 7h6v6"] },
  { id: "trending-down", label: "下降趋势", categories: ["data-analytics"], keywords: ["下滑", "下跌", "下降", "trend", "down"], d: ["M22 17l-8.5-8.5-5 5L2 7", "M16 17h6v-6"] },
  { id: "bar-chart", label: "柱状排行", categories: ["data-analytics"], keywords: ["柱状图", "排行", "渠道", "bar", "chart"], d: ["M3 3v18h18", "M8 17v-6", "M13 17V7", "M18 17v-9"] },
  { id: "line-chart", label: "折线走势", categories: ["data-analytics"], keywords: ["折线", "曲线", "走势", "line", "chart"], d: ["M3 3v18h18", "M7 15l4-4 3 3 5-6"] },
  { id: "pie-chart", label: "占比饼图", categories: ["data-analytics"], keywords: ["饼图", "占比", "份额", "pie", "share"], d: ["M21.2 15.9A10 10 0 1 1 8 2.8", "M22 12A10 10 0 0 0 12 2v10z"] },
  { id: "gauge", label: "速度仪表", categories: ["data-analytics"], keywords: ["仪表盘", "达成率", "kpi", "gauge", "speed"], d: ["M12 14l4-4", "M3.34 19a10 10 0 1 1 17.32 0"] },
  { id: "layers", label: "层级分层", categories: ["data-analytics"], keywords: ["分层", "金字塔", "层级", "layers"], d: ["M12 2 2 7l10 5 10-5-10-5z", "M2 17l10 5 10-5", "M2 12l10 5 10-5"] },
  { id: "funnel", label: "转化漏斗", categories: ["data-analytics"], keywords: ["漏斗", "转化率", "留存", "funnel", "conversion"], d: ["M22 3H2l8 9.46V19l4 2v-8.54L22 3z"] },
  { id: "grid", label: "矩阵总览", categories: ["data-analytics", "general"], keywords: ["矩阵", "宫格", "四象限", "grid", "matrix"], d: ["M3 3h7v7H3z", "M14 3h7v7h-7z", "M14 14h7v7h-7z", "M3 14h7v7H3z"] },
  { id: "database", label: "数据库源", categories: ["data-analytics"], keywords: ["数据库", "数据源", "sql", "database", "db"], d: ["M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3z", "M21 12c0 1.66-4 3-9 3s-9-1.34-9-3", "M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"] },
  { id: "table", label: "数据表格", categories: ["data-analytics"], keywords: ["表格", "字段", "明细", "table"], d: ["M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-4", "M3 9h18", "M9 21V9"] },
  { id: "sigma", label: "汇总求和", categories: ["data-analytics"], keywords: ["求和", "汇总", "聚合", "sum", "sigma", "sum"], d: ["M18 7V5H6l6 7-6 7h12v-2"] },
  { id: "calculator", label: "指标计算", categories: ["data-analytics", "finance"], keywords: ["计算器", "计算", "指标", "calc", "calculator"], d: ["M5 2h14a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z", "M7 6h10", "M7 11h.01M12 11h.01M17 11h.01M7 15h.01M12 15h.01M17 15h.01M7 19h.01M12 19h.01M17 19h.01"] },
  { id: "scatter", label: "散点分布", categories: ["data-analytics"], keywords: ["散点图", "分布", "相关性", "scatter", "correlation"], d: ["M3 3v18h18", "M8 16a1.5 1.5 0 1 0 0-.01", "M12 11a1.5 1.5 0 1 0 0-.01", "M17 14a1.5 1.5 0 1 0 0-.01", "M15 7a1.5 1.5 0 1 0 0-.01"] },
  { id: "histogram", label: "频次直方", categories: ["data-analytics"], keywords: ["直方图", "分布", "区间", "histogram"], d: ["M3 21h18", "M5 21v-6h4v6", "M10 21V5h4v16", "M15 21v-11h4v11"] },

  // ===== commerce 电商交易（12） =====
  { id: "shopping-bag", label: "购物袋", categories: ["commerce"], keywords: ["订单", "购买", "成交", "bag", "shop"], d: ["M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z", "M3 6h18", "M16 10a4 4 0 0 1-8 0"] },
  { id: "shopping-cart", label: "购物车", categories: ["commerce"], keywords: ["购物车", "加购", "cart"], d: ["M2 3h2.5l2.6 12.4a2 2 0 0 0 2 1.6h8.9a2 2 0 0 0 2-1.6L21.5 7H6", "M9 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4z", "M19 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"] },
  { id: "package", label: "包裹商品", categories: ["commerce", "logistics"], keywords: ["包裹", "商品", "sku", "sku商品", "package"], d: ["M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z", "M3.27 6.96 12 12.01l8.73-5.05", "M12 22.08V12"] },
  { id: "tag", label: "价格标签", categories: ["commerce", "general"], keywords: ["标签", "定价", "类目", "tag", "price"], d: ["M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z", "M7.5 7.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0"] },
  { id: "percent", label: "比率折扣", categories: ["commerce", "data-analytics"], keywords: ["折扣", "优惠", "百分比", "转化率", "percent"], d: ["M19 5 5 19", "M6.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z", "M17.5 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z"] },
  { id: "rotate-ccw", label: "退款回转", categories: ["commerce", "workflow"], keywords: ["退款", "退货", "售后", "回转", "refund", "return"], d: ["M3 2v6h6", "M3.5 13a9 9 0 1 0 2.1-7.7L3 8"] },
  { id: "gift", label: "活动赠品", categories: ["commerce", "customer"], keywords: ["礼品", "大促", "活动", "赠品", "gift"], d: ["M20 12v10H4V12", "M2 7h20v5H2z", "M12 22V7", "M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z", "M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"] },
  { id: "store", label: "门店渠道", categories: ["commerce", "logistics"], keywords: ["门店", "店铺", "渠道", "store"], d: ["M4 10v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9", "M2 7l2-4h16l2 4a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z", "M9 21v-6h6v6"] },
  { id: "coupon", label: "优惠券票", categories: ["commerce"], keywords: ["券", "优惠券", "促销", "coupon"], d: ["M3 9V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-4z", "M13 5v2M13 17v2M13 11v2"] },
  { id: "barcode", label: "条码SKU", categories: ["commerce", "logistics"], keywords: ["条码", "sku", "编码", "barcode"], d: ["M3 5v14M7 5v14M11 5v14M14 5v14M18 5v14M21 5v14"] },
  { id: "flame", label: "热销爆款", categories: ["commerce", "workflow"], keywords: ["爆款", "热销", "火爆", "hot", "fire"], d: ["M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"] },
  { id: "boxes", label: "多品组合", categories: ["commerce", "logistics"], keywords: ["组合", "捆绑", "多品", "boxes"], d: ["M2.97 12.92A2 2 0 0 0 2 14.63v3.24a2 2 0 0 0 .97 1.71l3 1.8a2 2 0 0 0 2.06 0L12 19v-5.5l-5-3-4.03 2.42zM7 16.5l-4.74-2.85M7 16.5l5-3M7 16.5v5.17M12 13.5V19l3.97 2.38a2 2 0 0 0 2.06 0l3-1.8a2 2 0 0 0 .97-1.71v-3.24a2 2 0 0 0-.97-1.71L17 10.5l-5 3zM17 16.5l-5-3M17 16.5l4.74-2.85M17 16.5v5.17M7.97 4.42A2 2 0 0 0 7 6.13v4.37l5 3 5-3V6.13a2 2 0 0 0-.97-1.71l-3-1.8a2 2 0 0 0-2.06 0l-3 1.8zM12 8 7.26 5.15M12 8l4.74-2.85M12 13.5V8"] },

  // ===== finance 财务支付（12） =====
  { id: "wallet", label: "钱包余额", categories: ["finance"], keywords: ["钱包", "余额", "账户", "wallet"], d: ["M21 12V7H5a2 2 0 0 1 0-4h14v4", "M3 5v14a2 2 0 0 0 2 2h16v-5", "M18 12a2 2 0 0 0 0 4h4v-4Z"] },
  { id: "dollar", label: "成交金额", categories: ["finance", "commerce"], keywords: ["金额", "gmv", "收入", "营收", "钱", "dollar", "money"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M15 9.5c-.6-1-1.7-1.5-3-1.5-1.8 0-3 1-3 2.5s1.2 2 3 2.5 3 1 3 2.5-1.2 2.5-3 2.5c-1.3 0-2.4-.5-3-1.5", "M12 6v12"] },
  { id: "credit-card", label: "支付银行卡", categories: ["finance"], keywords: ["支付", "银行卡", "刷卡", "card", "payment"], d: ["M3 5h18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z", "M1 10h22", "M6 15h4"] },
  { id: "receipt", label: "订单账单", categories: ["finance", "commerce"], keywords: ["账单", "小票", "发票", "流水", "receipt", "bill"], d: ["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1z", "M8 7h8", "M8 11h8", "M8 15h5"] },
  { id: "coins", label: "成本费用", categories: ["finance"], keywords: ["成本", "费用", "佣金", "利润", "coins", "cost"], d: ["M8 14a6 6 0 1 0 0-12 6 6 0 0 0 0 12z", "M18.09 10.37A6 6 0 1 1 10.34 18", "M7 6h1v4", "m16.71 13.88.7.71-2.82 2.82"] },
  { id: "banknote", label: "现金回款", categories: ["finance"], keywords: ["现金", "回款", "现金流入", "cash", "banknote"], d: ["M2 6h20v12H2z", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M6 12h.01M18 12h.01"] },
  { id: "landmark", label: "银行机构", categories: ["finance"], keywords: ["银行", "金融机构", "对公", "bank"], d: ["M3 21h18", "M3 10h18", "M5 6l7-4 7 4", "M5 10v11M9 10v11M15 10v11M19 10v11"] },
  { id: "trend-coins", label: "毛利利润", categories: ["finance", "data-analytics"], keywords: ["利润", "毛利", "利润率", "margin", "profit"], d: ["M16 7h6v6", "m22 7-8.5 8.5-5-5L2 17", "M3 21h18"] },
  { id: "scale", label: "盈亏平衡", categories: ["finance", "risk-quality"], keywords: ["平衡", "盈亏", "权重", "天平", "balance", "scale"], d: ["m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1z", "m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1z", "M7 21h10", "M12 3a6 6 0 0 0 9 4 6 6 0 0 0-9-4 6 6 0 0 0-9 4 6 6 0 0 0 9-4", "M12 3v18"] },
  { id: "hand-coins", label: "补贴佣金", categories: ["finance"], keywords: ["佣金", "补贴", "返点", "commission"], d: ["M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17", "m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9", "M2 16h5"] },
  { id: "piggy-bank", label: "储蓄预算", categories: ["finance"], keywords: ["预算", "储蓄", "省钱", "budget", "saving"], d: ["M19 5c-1.5 0-2.8 1.4-3 0-3.5-1.5-11-.3-11 5 0 1.8 0 3 2 4.5V20h4v-2h3v2h4v-4c1-.5 1.7-1 2-2h2v-4h-2c0-1-.5-1.5-1-2h0V5z", "M2 9v3c0 1 .4 1.8 1 2.5"] },
  { id: "receipt-euro", label: "结算对账", categories: ["finance"], keywords: ["结算", "对账", "核对", "settlement"], d: ["M4 3h16v18l-2-1-2 1-2-1-2 1-2-1-2 1-2-1-2 1z", "M9 13h6M15 10H11.5a3.5 3.5 0 0 0 0 7H15"] },

  // ===== customer 客户会员（12） =====
  { id: "users", label: "客户群体", categories: ["customer"], keywords: ["客户", "人群", "用户群", "会员数", "users", "segment"], d: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0", "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75"] },
  { id: "user", label: "单个用户", categories: ["customer"], keywords: ["用户", "单人", "会员", "user"], d: ["M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2", "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0"] },
  { id: "crown", label: "皇冠会员", categories: ["customer", "commerce"], keywords: ["vip", "高级会员", "黑金", "会员等级", "crown", "vip"], d: ["M2 18h20", "M4 16l-1-9 5.5 4L12 4l3.5 7L21 7l-1 9H4z"] },
  { id: "star", label: "星标优选", categories: ["customer", "general"], keywords: ["星标", "评分", "满意", "收藏", "star"], d: ["M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"] },
  { id: "heart", label: "喜爱留存", categories: ["customer"], keywords: ["留存", "喜欢", "忠诚", "复购", "heart", "loyalty"], d: ["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"] },
  { id: "repeat", label: "复购循环", categories: ["customer", "workflow"], keywords: ["复购", "回购", "循环", "repeat", "repurchase"], d: ["m17 2 4 4-4 4", "M3 11V9a4 4 0 0 1 4-4h14", "M7 22l-4-4 4-4", "M21 13v2a4 4 0 0 1-4 4H3"] },
  { id: "user-check", label: "新客转化", categories: ["customer"], keywords: ["新客", "转化", "拉新", "user-check"], d: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0", "m16 11 2 2 4-4"] },
  { id: "user-plus", label: "拉新增量", categories: ["customer"], keywords: ["新增用户", "拉新", "增长", "user-plus"], d: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0", "M19 8v6M22 11h-6"] },
  { id: "message-circle", label: "客诉反馈", categories: ["customer"], keywords: ["反馈", "工单", "评价", "客服", "feedback", "ticket"], d: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"] },
  { id: "award", label: "优质勋章", categories: ["customer", "general"], keywords: ["勋章", "优质", "榜单", "荣誉", "award"], d: ["M12 15a7 7 0 1 0 0-14 7 7 0 0 0 0 14z", "M8.21 13.89 7 23l5-3 5 3-1.21-9.12"] },
  { id: "map-pin", label: "地域分布", categories: ["customer", "logistics"], keywords: ["地域", "城市", "区域", "地区", "地图", "location", "map"], d: ["M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z", "M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"] },
  { id: "smile", label: "满意度", categories: ["customer"], keywords: ["满意", "好评", "体验", "satisfaction", "csat"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M8 14s1.5 2 4 2 4-2 4-2", "M9 9h.01M15 9h.01"] },

  // ===== logistics 仓储物流（8） =====
  { id: "truck", label: "物流发货", categories: ["logistics"], keywords: ["物流", "配送", "快递", "发货", "shipping", "truck"], d: ["M14 17h-8V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v12z", "M14 17h-3", "M6 17H4a2 2 0 0 1-2-2v-4", "M19 17h2a1 1 0 0 0 1-1v-4l-3-4h-5v8", "M10 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z", "M17.5 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"] },
  { id: "globe", label: "全球渠道", categories: ["logistics", "general"], keywords: ["全球", "跨境", "国际", "globe", "world"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M2 12h20", "M12 2a14.5 14.5 0 0 1 4 10 14.5 14.5 0 0 1-4 10 14.5 14.5 0 0 1-4-10 14.5 14.5 0 0 1 4-10z"] },
  { id: "warehouse", label: "仓储库存", categories: ["logistics"], keywords: ["仓库", "库存", "仓储", "库存水位", "warehouse", "stock"], d: ["M3 21V8l9-5 9 5v13", "M7 21v-8h10v8", "M7 17h10", "M3 21h18"] },
  { id: "package-check", label: "签收完成", categories: ["logistics"], keywords: ["签收", "送达", "妥投", "履约", "delivered"], d: ["M16 16h6", "M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14", "m7.5 4.27 9 5.15", "M3.29 7 12 12l8.71-5", "M12 22V12", "m17 13 2 2 3-3"] },
  { id: "route", label: "履约路径", categories: ["logistics"], keywords: ["路径", "线路", "路由", "时效", "route"], d: ["M6 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M18 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M12 19h4.5a3.5 3.5 0 0 0 0-7h-9a3.5 3.5 0 0 1 0-7H12"] },
  { id: "boxes-stack", label: "库存周转", categories: ["logistics"], keywords: ["周转", "库存", "堆叠", "turnover"], d: ["M12 3 3 7.5v9L12 21l9-4.5v-9L12 3z", "M3 12l9 4.5 9-4.5", "M12 21v-4.5", "M12 12V3"] },
  { id: "compass", label: "方向罗盘", categories: ["logistics", "general"], keywords: ["罗盘", "方向", "导航", "compass"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M16.24 7.76l-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12z"] },
  { id: "send", label: "触达发送", categories: ["logistics", "workflow"], keywords: ["发送", "推送", "触达", "send"], d: ["m22 2-7 20-4-9-9-4Z", "M22 2 11 13"] },

  // ===== risk-quality 质量与风控（10） =====
  { id: "shield", label: "安全盾牌", categories: ["risk-quality"], keywords: ["安全", "防护", "风险", "shield"], d: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"] },
  { id: "shield-check", label: "风控合规", categories: ["risk-quality"], keywords: ["合规", "风控", "审核通过", "shield", "compliance"], d: ["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1 1 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z", "M9 12l2 2 4-4"] },
  { id: "alert", label: "风险预警", categories: ["risk-quality"], keywords: ["预警", "告警", "异常", "风险", "alert", "warning"], d: ["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3z", "M12 9v4", "M12 17h.01"] },
  { id: "search", label: "检索诊断", categories: ["risk-quality", "general"], keywords: ["搜索", "诊断", "排查", "search"], d: ["M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0z", "m21 21-6-6"] },
  { id: "filter", label: "筛选清洗", categories: ["risk-quality", "data-analytics"], keywords: ["筛选", "清洗", "过滤", "filter"], d: ["M22 3H2l8 9.46V19l4 2v-8.54L22 3z", "M14 5h5"] },
  { id: "scan-check", label: "完整性核验", categories: ["risk-quality"], keywords: ["核验", "检查", "质量检查", "校验", "check"], d: ["M3 7V5a2 2 0 0 1 2-2h2", "M17 3h2a2 2 0 0 1 2 2v2", "M21 17v2a2 2 0 0 1-2 2h-2", "M7 21H5a2 2 0 0 1-2-2v-2", "m9 12 2 2 4-4"] },
  { id: "unlink", label: "断链孤儿", categories: ["risk-quality"], keywords: ["孤儿行", "断链", "关联缺失", "orphan", "unlink"], d: ["m18.84 12.25 1.72-1.71a5.003 5.003 0 0 0-7.07-7.07l-1.72 1.71", "m5.17 11.75-1.72 1.71a5.004 5.004 0 0 0 7.07 7.07l1.71-1.71", "M8 2v3M2 8h3M16 19v3M19 16h3"] },
  { id: "scale-balance", label: "口径一致", categories: ["risk-quality"], keywords: ["一致性", "口径", "对比", "consistency"], d: ["M12 3v18", "M5 7h14", "M5 7l-3 7h6L5 7z", "M19 7l-3 7h6l-3-7z"] },
  { id: "eye", label: "可视监控", categories: ["risk-quality", "general"], keywords: ["监控", "观察", "查看", "监控看板", "eye"], d: ["M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"] },
  { id: "bug", label: "异常缺陷", categories: ["risk-quality"], keywords: ["缺陷", "bug", "脏数据", "异常", "bug"], d: ["m8 2 1.88 1.88M14.12 3.88 16 2M9 7.13v-1a3.003 3.003 0 1 1 6 0v1", "M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6z", "M12 20v-9M6.53 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4"] },

  // ===== workflow 流程与效率（10） =====
  { id: "zap", label: "闪电提效", categories: ["workflow"], keywords: ["提效", "快速", "自动", "zap", "fast"], d: ["M13 2 3 14h9l-1 8 10-12h-9l1-8z"] },
  { id: "refresh", label: "刷新回流", categories: ["workflow"], keywords: ["刷新", "更新", "同步", "refresh", "sync"], d: ["M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16", "M16 16h5v5"] },
  { id: "clock", label: "时效周期", categories: ["workflow"], keywords: ["时间", "周期", "时效", "耗时", "clock", "time"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 6v6l4 2"] },
  { id: "calendar", label: "月度日历", categories: ["workflow", "data-analytics"], keywords: ["日历", "月份", "周期", "同比", "calendar"], d: ["M8 2v4", "M16 2v4", "M3 8h18", "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"] },
  { id: "target", label: "目标达成", categories: ["workflow", "data-analytics"], keywords: ["目标", "kpi", "达成", "靶心", "target"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z", "M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"] },
  { id: "rocket", label: "增长起飞", categories: ["workflow"], keywords: ["增长", "起飞", "突破", "增长策略", "rocket"], d: ["M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z", "M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z", "M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0", "M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"] },
  { id: "git-branch", label: "流程分支", categories: ["workflow"], keywords: ["分支", "流程", "实验", "ab测试", "branch", "flow"], d: ["M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 9v6M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 9a9 9 0 0 1-9 9"] },
  { id: "play", label: "立即执行", categories: ["workflow"], keywords: ["运行", "执行", "启动", "run", "play"], d: ["m6 3 14 9-14 9V3z"] },
  { id: "workflow", label: "流程编排", categories: ["workflow"], keywords: ["工作流", "编排", "自动化", "workflow"], d: ["M3 3h6v6H3zM15 15h6v6h-6zM15 3h6v6h-6zM3 15h6v6H3z", "M6 9v6M18 9v6M9 6h6M9 18h6"] },
  { id: "settings", label: "参数配置", categories: ["workflow", "general"], keywords: ["设置", "配置", "参数", "齿轮", "settings"], d: ["M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"] },

  // ===== general 通用标记（8） =====
  { id: "sparkles", label: "灵感洞察", categories: ["general"], keywords: ["洞察", "灵感", "ai", "亮点", "sparkles", "insight"], d: ["m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3z"] },
  { id: "check", label: "完成达成", categories: ["general"], keywords: ["完成", "通过", "达成", "check"], d: ["M22 11.08V12a10 10 0 1 1-5.93-9.14", "M22 4 12 14.01l-3-3"] },
  { id: "briefcase", label: "商业经营", categories: ["general"], keywords: ["经营", "业务", "商业", "生意", "business"], d: ["M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16", "M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z"] },
  { id: "mail", label: "消息触达", categories: ["general", "customer"], keywords: ["消息", "邮件", "通知", "mail", "message"], d: ["M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z", "m22 6-10 7L2 6"] },
  { id: "file-text", label: "报告文档", categories: ["general"], keywords: ["报告", "文档", "总结", "report", "doc"], d: ["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4", "M10 9H8M16 13H8M16 17H8"] },
  { id: "bookmark", label: "收藏常备", categories: ["general"], keywords: ["收藏", "常备", "书签", "bookmark"], d: ["M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"] },
  { id: "link", label: "关联合并", categories: ["general", "data-analytics"], keywords: ["关联", "连表", "合并", "join", "link"], d: ["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"] },
  { id: "info", label: "说明信息", categories: ["general"], keywords: ["信息", "说明", "提示", "info"], d: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 16v-4M12 8h.01"] },
  { id: "headphones", label: "客服坐席", categories: ["customer"], keywords: ["客服", "坐席", "服务", "support", "service"], d: ["M3 11a9 9 0 0 1 18 0", "M21 17a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2h3v4z", "M3 17a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-2a2 2 0 0 0-2-2H3v4z"] },
  { id: "bell", label: "消息提醒", categories: ["general", "risk-quality"], keywords: ["提醒", "通知", "铃铛", "alert", "bell"], d: ["M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9", "M10.3 21a1.94 1.94 0 0 0 3.4 0"] },
  { id: "calendar-days", label: "排期计划", categories: ["workflow"], keywords: ["排期", "计划", "排班", "schedule"], d: ["M8 2v4M16 2v4", "M3 8h18", "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", "M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01"] },
  { id: "lightbulb", label: "建议点子", categories: ["general"], keywords: ["建议", "点子", "想法", "idea", "tip"], d: ["M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5", "M9 18h6", "M10 22h4"] },
  { id: "anchor", label: "基准锚点", categories: ["data-analytics"], keywords: ["基准", "基期", "对照", "锚点", "baseline"], d: ["M12 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M12 22V8", "M5 12H2a10 10 0 0 0 20 0h-3"] },
  { id: "blocks", label: "模块组件", categories: ["general"], keywords: ["模块", "组件", "积木", "模块组合", "blocks"], d: ["M10 22v-6.57", "M12 11.66V2", "m21.25 10.62-8.05-4.64a2.14 2.14 0 0 0-2.4 0L2.75 10.62a2.15 2.15 0 0 0-1 1.81v7.04a2.15 2.15 0 0 0 1 1.81l7.8 4.5a2.15 2.15 0 0 0 2.3 0l7.8-4.5a2.15 2.15 0 0 0 1-1.81v-7.04a2.15 2.15 0 0 0-1-1.81z"] },
  { id: "swap", label: "AB 对比", categories: ["data-analytics"], keywords: ["对比", "ab测试", "比较", "compare", "swap"], d: ["M8 3 4 7l4 4", "M4 7h16", "m16 21 4-4-4-4", "M20 17H4"] },
  { id: "history", label: "历史回溯", categories: ["workflow", "data-analytics"], keywords: ["历史", "回溯", "复盘", "history"], d: ["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2"] },
];

// 去重防御性自检（模块加载时幂等检查一次 ID 唯一性，重复则抛错防止打包进错误数据）
(function ensureUniqueIds() {
  const seen = new Set();
  for (const it of ICON_LIBRARY) {
    if (seen.has(it.id)) throw new Error("Duplicate icon id in ui-essentials: " + it.id);
    seen.add(it.id);
  }
})();

// 兼容别名：快捷卡片历史代码引用的名称
export const CARD_ICON_LIBRARY = ICON_LIBRARY;

export function searchIcons(query = "", category = "all") {
  const q = String(query || "").trim().toLowerCase();
  const cat = String(category || "all");
  return ICON_LIBRARY.filter((it) => {
    if (cat !== "all" && !it.categories.includes(cat)) return false;
    if (!q) return true;
    if (it.id.toLowerCase().includes(q) || it.label.toLowerCase().includes(q)) return true;
    return (it.keywords || []).some((k) => String(k).toLowerCase().includes(q));
  });
}
