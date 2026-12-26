# DataVoice 数说

> 团队数据分析工作台（DSH 插件）

> 数据分析全链路 DSH 插件：数据源配置 → 取数 → 加工 → 分析 → 看板/报告。
> 核心差异化：**自进化知识库**（分析中持续回填表业务规则，先审批后生效）+ **装配式工作流**（环节×技能按租户配置）+ **多租户隔离**。

**状态**：一期（数据源接入层）开发中 · 排期与进度见 [issue #74](https://github.com/oh-summy/dsh-nano-market/issues/74)。

## 数据源支持（一期）

六类源按配置形态归三大类，添加源时进入对应分步向导：

| 类别 | 源 | 配置形态 | 状态 |
|---|---|---|---|
| 文件类（零凭据） | 本地文件夹 / CSV / SQLite 文件 | 文件选择器 → 校验可读即用 | 一期 |
| 云服务类（授权登录） | BigQuery（bq-cli）、飞书多维表格/电子表格（lark-cli）、Google Sheets（gws） | 依赖检查 → 安装引导 → 浏览器授权 → 测试连接 | 一期 |
| 连接参数类（凭据表单） | PostgreSQL / MySQL / MongoDB（远程库） | 主机/端口/账号/库名表单 → 测试连接 | 二期 |

**空白环境友好**：安装插件后预置公共示例源（bundled CSV + SQLite 示例库），无需任何外部账号即可验证全流程；依赖按需装配——配置哪个源才检查哪个源的 CLI，没有的源绝不牵连；**绝不静默安装全局工具**。

## 凭据与安全

- 优先使用 CLI 自带的浏览器登录（`gcloud auth login` / `lark-cli auth login`），token 留在 CLI 自有存储并自动刷新，**插件不复制、不另存 token**
- 服务账号 JSON / 导出凭据文件走文件选择器，机密内容入 DSH 凭据服务（`ctx.credentials`），插件目录只存路径引用
- 每个源以「测试连接通过」为保存前提；凭据过期在面板状态灯呈现，一键重新授权

## 文档

- [DESIGN.md](./DESIGN.md) —— 架构设计（三层结构、DataAdapter 接口、知识库与装配模型）
- [issue #74](https://github.com/oh-summy/dsh-nano-market/issues/74) —— 总排期（一期 → 四期）

## License

MIT