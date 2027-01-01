# @oh-summy/ui-essentials（DSH 插件共享图标与色板基础数据包）

面向 DSH 插件开发者的**纯数据、零运行时依赖**共享设计资产库。解决多个插件各自手写 SVG path、各配各的颜色 hex 导致风格不统一、重复造轮子的问题。

## 为什么采用「共享数据包 + 构建期内联」（而不是运行时跨插件互相调用）

- **运行时零耦合**：DSH 各插件在独立沙箱中打包运行，插件 C 在运行时直接 require 插件 A 的代码，一旦 A 未安装/未启用就会报错。本包只包含纯数据与纯函数（图标 SVG path 数组、颜色 token 字符串），各插件在**构建时把用到的数据内联进自己的 `lib/`** 即可独立运行。
- **体积极小**：全部 96 个图标 + 29 组色板压缩后仅约 10 KB，且支持按分类 `searchIcons` 筛选子集。
- **跨插件值一致**：只要插件 A 和插件 C 都引用同一个 `color: "mint"` 或 `icon: "rocket"`，它们渲染出的颜色 hex 与图标矢量路径 100% 一致。

## 内容清单

### 1. 图标库 `ICON_LIBRARY`（96 枚，统一 24×24 线性风格）
按 8 大业务/用途域归类（`ICON_CATEGORIES`），每枚图标可属于 1 个或多个分类，并带中英文 `keywords` 方便搜索：
- `data-analytics` 数据与分析（趋势、柱状、折线、饼图、仪表、漏斗、分层、直方、散点、基准锚点等）
- `commerce` 电商交易（购物袋、购物车、包裹、价格标签、优惠券、退款回转、活动赠品、门店、条码等）
- `finance` 财务支付（钱包、成交金额、银行卡、账单、成本、回款、银行、利润、结算对账等）
- `customer` 客户会员（用户群、VIP 皇冠、爱心留存、复购、拉新、客诉工单、地域、满意度等）
- `logistics` 仓储物流（物流车、仓库、签收、路径、库存周转、全球渠道等）
- `risk-quality` 质量风控（脉冲体检、盾牌合规、预警、筛选清洗、完整性核验、孤儿断链、异常缺陷等）
- `workflow` 流程效率（闪电提效、刷新同步、时效周期、目标达成、增长起飞、AB 分支、立即执行等）
- `general` 通用标记（灵感洞察、完成、商业经营、报告文档、收藏、关联、信息等）

### 2. 色板库 `COLOR_PALETTE`（4 大家族，每组含 bg/border/accent/text/hoverBg 完整 token）
- **`native` 原生与白底**：
  - `native` **跟随 DSH 底色**：`bg` 为 `var(--dsw-alias-card-fill, #ffffff)`，自动适配 DSH 浅色/深色主题，`accent` 和 `text` 同步跟随主题主文字色，深色模式下绝不会出现「深底深字」。
  - `white` **纯白色**：固定 `#ffffff` 底 + 柔和灰描边 `#e3e6eb` + 中性深灰图标色。
- **`pastel` 浅色系**：晴空蓝、静谧蓝、薰衣草紫、樱花粉、珊瑚红、暖杏橙、奶油琥珀、薄荷绿、青瓷青、鼠尾草绿、柠檬奶油、浅亚麻灰（12 色，`CARD_COLOR_PALETTE` = native 2 色 + pastel 12 色共 14 色，专为快捷胶囊/标签提供）。
- **`accent` 主色强调**：8 种品牌/图表强调色配套色板。
- **`semantic` 语义状态**：成功、警告、危险、信息、中性状态 5 色。


## 可复用组件与行为（`picker.js` + `recent.js`）

未来其他插件/项目如果需要「点图标换 Logo、挑配色、最近使用、顶部归类 Tab、点外部关闭选择器」这一整套交互，直接用共享包里现成的实现，不要各写各的：

### 1. 最近使用记录（`recent.js`，纯函数零 DOM 依赖）
- `loadRecentIconIds(storageKey?, storage?)`：读取最近使用图标 ID 列表（自动过滤无效 ID 并去重；无记录时返回内置常用兜底 `DEFAULT_RECENT_ICON_IDS`，保证首屏不空）。默认存 `localStorage` 键 `@oh-summy/ui-essentials:recent-icons`，也可传入自定义 `storage` 对象方便测试。
- `recordRecentIconId(iconId, storageKey?, storage?, maxItems = 24)`：将选中的图标去重置顶持久化（默认上限 24 个）。
- `getRecentIconEntries(storageKey?, limit = 16, storage?)`：直接取最近使用图标的完整 `IconEntry` 数组。
- **跨插件共享或隔离**：默认不传 `storageKey` 时多个插件共享同一份最近图标记录；若某插件想隔离自己的最近列表，传自己的 `storageKey`（如 `"@oh-summy/my-plugin:recent-icons"`）即可。

### 2. 选择面板组件（`createIconColorPicker(React)`）
通过工厂注入当前环境的 `React`，兼容 DSH 插件沙箱打包内联与常规构建，零外部运行时依赖。

```js
import { createIconColorPicker, bindPopoverOutsideDismiss, RECENT_ICON_STORAGE_KEY } from "@oh-summy/ui-essentials";

const { IconColorPanel } = createIconColorPicker(React);

// 在组件里维护 open 状态，点触发按钮 setOpen(!open)
// 面板结构（标准且统一，不要在外层再加重复的预览胶囊或「完成」按钮）：
//   - 顶部：横向紧凑分类胶囊 Tab（最近 | 全部 | 数据 | 电商 | 财务 | 客户 | 物流 | 风控 | 效率 | 通用）+ 右侧紧凑搜索框
//   - 中部：30×30 正方形紧凑宫格（repeat(auto-fill, 30px)，不拉伸变形）
//   - 底部：色板行（14 色原生/纯白/浅色 + 当前色名 + 简短操作提示）
//
// 默认交互规范：
//   - 选中图标：立即 onChange({ icon }) + 写入最近使用 + 自动调用 onClose() 关闭选择器
//   - 选中色板：立即 onChange({ color })，默认保持面板打开方便连续试色（可用 closeOnSelectColor 改为即选即关）
//   - 点击选择器外部空白处：调用 bindPopoverOutsideDismiss 自动 onClose()——只关闭选择器、不折叠底下的卡片、不拦截其他点击

// React 挂载示例：
// const logoBtnRef = React.useRef(null), panelRef = React.useRef(null);
// React.useEffect(() => {
//   if (!open) return;
//   return bindPopoverOutsideDismiss(document, (t) => logoBtnRef.current?.contains(t) || panelRef.current?.contains(t), () => setOpen(false));
// }, [open]);
// h(IconColorPanel, { icon: card.icon, color: card.color, onChange: (patch) => onChange({ ...card, ...patch }), onClose: () => setOpen(false), storageKey: RECENT_ICON_STORAGE_KEY })
```

### 常用 Props（`IconColorPanel`）
| Prop | 默认值 | 说明 |
|---|---|---|
| `icon` / `color` | 自动兜底 | 当前选中的图标 id / 色板 id |
| `onChange(patch)` | 必填 | 选中变化回调，`patch` 为 `{ icon }` 或 `{ color }` |
| `onClose()` | 可选 | 请求关闭选择面板（点图标自动关闭或外部点选时由外层调用） |
| `closeOnSelectIcon` | `true` | 选中图标后是否自动触发 `onClose()` |
| `closeOnSelectColor` | `false` | 选中色板后是否立即关闭（默认保持打开方便连试） |
| `swatches` | `CARD_COLOR_PALETTE`（原生/纯白/12 浅色共 14 色） | 可传自定义色板数组（如 `getColorsByFamily("pastel")` 只展示浅色） |
| `recentLimit` | `16` | 「最近」标签下最多展示多少个最近图标 |
| `storageKey` | `@oh-summy/ui-essentials:recent-icons` | 最近记录的 localStorage 键名 |

## 使用方式

### 在插件源码中（Node / TS 插件包）
安装本包后（或以相对路径引用 `packages/ui-essentials/src/index.js`）：

```js
import { searchIcons, ICON_CATEGORIES, CARD_COLOR_PALETTE, getColorsByFamily, getCardIconEntry, getCardColorEntry } from "@oh-summy/ui-essentials";

// 按分类 + 关键词检索图标
const list = searchIcons("退款", "commerce");

// 取图标矢量路径数组（用 <svg viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round"> 渲染 d）
const icon = getCardIconEntry("rocket"); // icon.d => ["M4.5 16.5...", ...]

// 取颜色 token（可直接写入 React/CSS 内联样式，兼容 CSS var()）
const nativeChip = getCardColorEntry("native"); // { bg: "var(--dsw-alias-card-fill, #fff)", accent: "var(--dsw-alias-label-primary, ...)", ... }
const whiteChip = getCardColorEntry("white");   // { bg: "#ffffff", ... }
```

### 仓库内插件引用的防坑规则（重要）

- **禁止在发布插件的 `package.json` `dependencies` 中写 `"file:../../packages/..."`**：市场分发、用户本机 `npm pack` 或 `installBundle` 安装时，`../../packages` 在用户的机器上不存在，会导致安装失败。
- 本仓库（`dsh-nano-market`）内插件统一采用**构建期内联**：前端构建脚本读取 `packages/ui-essentials/src/{icons,palette,resolver}.js` 剥掉 `import`/`export` 内联进 `lib/client.js`；Node/TS 单测可直接 `import "../../packages/ui-essentials/src/index.js"`（纯 ESM 免构建）。
- 未来本包发布到 npm 后，外部独立仓库插件可直接以普通 semver 版本号（如 `"@oh-summy/ui-essentials": "^0.1.0"`）依赖并打包进自己的产物。

### 内联进纯 JS 客户端包（如 `lib/client.js` 非模块打包脚本）
读取 `src/icons.js`、`src/palette.js`、`src/resolver.js`，剥离 `import ... from "./..."` 行与 `export ` 前缀，按顺序拼进模块工厂作用域即可（顶层标识符已设计为互不冲突）。数说插件 `scripts/build-client.mjs` 即采用此方式。

## 视觉统一 Token（`tokens-ui.js`）与通用二次确认按钮（`confirm-button.js`）

- **`UI_TOKENS`**：统一浅色系设计尺度，避免各插件边框粗细（1px / 1.5px / 2px）和圆角（6/7/8/12px）混用：
  - `borderWidth: "1px"`（所有边框宽度统一 `1px`）；
  - `radius`：`xs="6px"`（小色块/徽章）、`sm="8px"`（按钮/输入框/宫格格子）、`md="10px"`（卡片/面板/托盘）、`lg="16px"`（大弹窗）、`pill="999px"`（胶囊/chip/分类胶囊）；
  - `color`：`borderSoft` / `borderBase`（浅色系边框与分割线色）、`brandSoftBg` / `brandSoftBorder` / `brandSoftText`（浅蓝底选中态，保持浅色系但一眼区分选中）、`dangerBg` / `dangerBorder`（二次确认浅红底与描边）。
- **`createConfirmDeleteButton(React)` → `ConfirmDeleteButton` + `CONFIRM_DELETE_CSS`**（所有删除/关闭类操作的统一二次确认交互）：
  - 第一次点击：按钮原地播放 `dvscShake` 抖动动画（内层元素 key 重挂载保证连续触发重播），按钮变为浅红底 + `?`（`compact` 模式）或 `确认?` / 自定义 `confirmContent` 提示；**此时绝不执行删除**；
  - 第二次点击：才真正调用 `onConfirm()`；
  - 防误触复原：超时（默认 3 秒，`timeoutMs` 可调）自动复原，或点击按钮外部空白处自动取消确认（不拦截其他点击）；
  - **资源安全**：`setTimeout` 定时器在确认、超时、取消、组件卸载时全部清理；外部点击 `mousedown` 监听通过 `bindPopoverOutsideDismiss` 在 `useEffect` cleanup 中解绑——无定时器泄漏、无监听器累积。
  - 注意：使用该组件时必须把 `CONFIRM_DELETE_CSS` 拼进页面 `<style>`（如数说的 `hudCss`）以包含抖动动画样式。
