# DataVoice 数说 — 架构设计

> 本文是插件内架构总览；完整设计决策（含决策记录与竞品对照）见仓库外文档 `/Users/rocky/project/data-voice-design.md`（唯一事实源）与 [issue #74](https://github.com/oh-summy/dsh-nano-market/issues/74)。

## 1. 三层结构

```
┌─ 呈现层（client-src，Web UI）
│   侧边栏：数据源面板（按 3 大类分组）→ 配置向导 → 表清单 → 表档案
│   输入框 dock：@「源.表」候选补全
├─ 服务层（src，cordis.patch.yml 注入）
│   DataVoiceService —— 数据源注册表 / 适配器分发 / 知识库读写 /
│                       审批状态机 / 租户解析
│   ├─ adapters/  DataAdapter 接口 + 各源实现
│   ├─ kb/        档案库（加载/合并/检索）
│   └─ approval/  pending→approved 状态机（二期）
└─ 工具层（agent tools）
    datavoice_list_sources / datavoice_list_tables / datavoice_read_profile
    datavoice_propose_rule / datavoice_review_rules（二期）
    datavoice_workflow_hint（三期）
```

## 2. DataAdapter 接口

```ts
interface DataAdapter {
  id: string;                       // 'bq' | 'local' | 'lark-base' | 'lark-sheet' | 'gws-sheet' | 'sqlite'
  prerequisites: Prereq[];          // 按需装配声明（CLI 名 / 检查命令 / 安装引导链接）
  auth: 'cli-login' | 'file-picker' | 'connection-params';
  listTables(config): Promise<TableRef[]>;
  describeSchema(config, table): Promise<ColumnSchema>;   // 各库 schema 差异在此归一化
  sampleRows?(config, table, n): Promise<Row[]>;
}
```

- 一期 6 个实现均为现有 CLI 能力的薄封装（bq-cli / lark-cli / gws CLI / 本地文件），不重写驱动
- 取数分析复用宿主已有 skill；本插件只负责「让数据源可用 + 让上下文正确」

## 3. 环境自举（空白环境友好）

- 零依赖源开箱即用：bundled 公共示例 CSV + SQLite 示例库
0
- 依赖按需装配：适配器 manifest 声明 `prerequisites`，配置某源时只检查并引导该源依赖
- 凭据三路径：CLI 浏览器登录（token 留 CLI 自有存储）/ 文件选择器 / 连接参数；机密统一入 `ctx.credentials`
- 保存前提 = 测试连接通过；全程无静默安装

## 4. 知识库（二期）

- 文件树档案：`~/.datavoice/workspaces/<tenantId>/sources/<sourceId>/tables/<tableId>/profile.md`（YAML 头 + Markdown 正文）
- 规则五类：enum-meaning / join-spec / glossary / usage-condition / pitfall（开放枚举）
- 审批状态机：提案 → pending → 工程师 approve/reject → 正式档案；未批规则仅提案租户生效（读档案时合并并署名）

## 5. 装配式工作流（三期）

- 环节：source → fetch → clean → analyze → report（开放枚举）
- `workspaces/<tenantId>/assembly.json` 声明每环节启用技能；三档预置（简单/标准/全）+ custom 逐环节增删
- `datavoice_workflow_hint(stage)` 返回环节 briefing（提示词 + 技能清单 + 约束）；装配以文件为事实源，即改即生效

## 6. client 通道实测（2026-12-26，v1 定案）

- **ctx.remote**：官方固定命名空间挂载（dsh-api-remotes/src/client/index.ts 的 contributions 列表），**无插件自定义远程通道** → 面板不能直连 ctx.dataVoice
- **数据通道（v1）**：host 把注册表+表索引派生快照写 `<dataDir>/index.json` 与 `<workspace cwd>/.datavoice/index.json`；client 经 `ctx.remote.workspaceFiles.read({ absolutePath })` 读取（10s 轮询）
- **composer 读写**：session 级 slot 收到标准注入 `useInput`（读 draft）+ `inputActions`（setDraft/insertText）——@ 浮层走 `conversation.input.overlay`（composer 卡片内浮动条目，slots 契约实证）
- **v1 范围调整**：源登记走对话 + `datavoice_add_source`/`datavoice_remove_source` 工具（探针前置、visibility 仅登记）；侧边栏面板与添加向导 UI 后补（dev 验证后按需）
- 待真机验证：workspaceFiles.read 对宿主任意绝对路径的可达边界（若 `~/.datavoice/index.json` 可读则可去掉工作区副本）；深色模式配色；useInput/inputActions 在 overlay slot 的实际注入面

## 7. 测试

- 知识库状态机 / 适配器契约（fake transport）离线单测；真实云源手动冒烟（README 记录步骤）
- CI：仓库插件守卫自动纳入（npm ci → build → test → lib/ 判脏）