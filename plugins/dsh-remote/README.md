# @oh-summy/dsh-remote

Secure remote access to **DeepSeek Harness (DSH)** from anywhere — **Cloudflare tunnel → password gate → DSH web profile**, with **Feishu (Lark) notifications** pushed to your phone whenever the entry URL or service state changes.

两种隧道模式（v0.7.0 起，管理页「隧道模式」切换）：

- **临时隧道（默认）**：免 Cloudflare 账号零配置，地址随重启变化，新地址经飞书自动送达；
- **固定域名**：你自己域名（需已托管在 Cloudflare）的恒定地址，重启/重拉后链接不变，需一次性 Cloudflare 授权（见下文「固定域名」）。

## Quick Start

1. **安装**：从市场 Discover 页或直接 `dsh plugin --profile web add @oh-summy/dsh-remote`
2. **启用**：Plugins 页找到 dsh-remote，打开 `enabled` 开关，重启宿主
3. **配置**：在 Plugins → Nano Market → dsh-remote → 「配置」打开详情页，里面就是完整的远程访问管理面（隧道地址、密码门、飞书通知）
4. **验证**：访问 Cloudflare 隧道地址，输入密码门进入 DSH

> **注意**：旧版独立脚本网关（仓库 oh-summy/dsh-remote-control）已退役——远程访问的唯一实现与控制面是本插件，终端入口 `dsh-web` 命令现在由插件自带（见下文「dsh-web 命令」）。若 4080 仍被旧网关占用，插件会明确报错而不是抢端口。

## 致谢与参考

本插件是 oh-summy 原创实现，设计参考了以下项目：

| 类型 | 项目 | 许可 | 参考内容 |
|---|---|---|---|
| A 代码依赖 | @deepseek-ai/dsh-credentials | MIT | DSH 凭据缝 |
| A 代码依赖 | zod | MIT | 配置校验 |

## Install

From DSH's Discover tab (this market), or directly (npm registry 发行，无「批准构建」步骤):

```sh
dsh plugin --profile web add @oh-summy/dsh-remote@0.7.0
```

> **遗留 git 源路径（仍可用）**：`dsh plugin --profile web add github:oh-summy/dsh-nano-market#<commit>`。
> git 源有 pnpm 的固有限制——每个新 commit 需在 profile 的 `pnpm-workspace.yaml` 加一行
> `allowBuilds: { '@oh-summy/dsh-remote@https://codeload.github.com/.../<commit>': true }` 才能通过
> 「批准构建」（pnpm 11 对 git 源包默认阻止构建脚本，哪怕本插件 lib/ 已提交、实际不需要构建）。
> npm 安装没有这一步；新版本请一律走 npm 源。

## 机器身份（v0.5.0 起）

多台机器都开远程访问时，推送与登录页据此分辨是哪一台：

- **卡片标题**：所有飞书推送标题形如 `远程访问已开启 · <别名> · <主机名> · <IP前两段>.***.***`（别名留空则只有主机名 · IP 掩码）。
- **登录页**：密码门标题下显示同一行机器身份（远程用户输密码前先确认连的是哪台机器）。
- **别名**：在插件详情页管理面的「机器别名」填写（≤64 字符），存 settings.json，跨重启与插件更新保留。
- **公开范围**：登录页为未鉴权页面，可见别名/主机名/IP 掩码（前两段）；完整内网 IP 仅在管理面 state 接口（鉴权后）出现。

## Enable

The bundle ships disabled (`cordis.patch.yml`: `enabled: false`). Flip it to `true` and restart the host — the plugin starts the chain and its management page appears on the plugin's own detail page (Plugins → Nano Market → dsh-remote → 配置), showing the entry URL, the password gate, and the notification configuration.

> v0.3.0 起，管理页从 Plugins 页的独立页签迁到插件详情页；页签由 @oh-summy/nano-market 提供的「Nano Market」市场页承担。

## 部署清单：新电脑 / 服务器（v0.7.0 实测路径）

前提：一台机器 = 一个 DSH web profile + 一个 Cloudflare 托管域名下的子域名 + 一个**独占的隧道名**（同一 Cloudflare 账号下多台机器不得共用隧道名，如本机 `dsh-pc`、服务器 `sami`；域名可以同属一个 zone）。

1. **装插件**：Discover 加源（`https://oh-summy.github.io/dsh-nano-market/index.json`）→ 安装 dsh-remote；或 `dsh plugin --profile web add …`。安装即装齐 `lib/` 与 `bin/`，无需本地构建。
2. **首次配置**：Plugins → dsh-remote → 配置 → 管理面。环境缺 `cloudflared`/`caddy` 时会出现「安装缺失组件」按钮（官方发布直下 + `--version` 自检，无需 brew/root）。
3. **选模式**：隧道模式选「固定域名」→ 填接入域名（如 `sami.30gmcyt.com`）与隧道名（如 `sami`）。
4. **授权（每台机器一次性）**：点「发起授权」→ 授权链接经飞书推送并显示在管理面 → **任意设备**打开并选择该域名所在 zone（服务器无需浏览器）→ `cert.pem` 落地后插件自动收尾。
5. **启动**：点「启动远程访问」→ 同名隧道不存在则自动创建、已存在则直接复用 → 幂等绑定 CNAME → 飞书推送「远程访问已开启」卡片（恒定地址 + 访问密码）。
6. **日常**：`autoStart` 开着时每次 DSH 启动自动拉起并推卡；地址恒定不变；`autoRestart` 开着时隧道进程意外退出自动重拉。

以上路径已于 2026-12-19 在 macOS 实机验证：固定地址启动即飞书推卡（dshStarted，含完整密码）；外网访问 `/` 302 → `/rc-login` 登录门 200；重启宿主地址不变；同名既有隧道被幂等复用（不重复创建、不重复绑 DNS）。

## dsh-web 命令（v0.4.0 起，随插件走）

装好本插件且 entry 打开后，机器上就有 `dsh-web` 命令——插件装载时把包内 `bin/dsh-web.mjs` 以**软链**物化到 `~/.dsh/bin/dsh-web`，再软链 `~/.npm-global/bin/dsh-web`（该目录已在 PATH 内）。

> **本机入口 vs 公网入口**：本机入口是 DSH 自带的免登录直连地址（带启动 token，仅本机可访问），
> 每次启动都会换——`dsh-web start` 从 DSH 的启动日志里取**最新一条**并先探测再使用，
> 历史旧 token 一律不采纳；公网入口走 Cloudflare 隧道 + 密码门（见上文）。两者互不影响。

> **软链生命周期（0.5.0 起，规范定版）**：软链只在**装载**时创建（已存在且目标一致则跳过；绝不覆盖用户自建文件）；**停用/卸载一律不删除**——普通 stop/disposer 无法安全区分「本插件创建的软链」与用户自建文件，而悬空软链天然失效（命令不存在），无副作用。卸载后软链**保留为悬空状态**（宿主 `dsh plugin remove` 与插件自身都不删除）；如需清理，手动删除 `~/.dsh/bin/dsh-web` 与 `~/.npm-global/bin/dsh-web` 即可。
>
> **例外（0.7.1 起）**：指向**已退役独立网关**（`~/.remote-control/app/bin/`，旧 dsh-remote-control 时代）的遗留软链是旧安装形态的残留而非用户文件——装载时会被**定向升级**为本插件 CLI（2026-12-20 sami 服务器实测：旧指针抢占 PATH，`dsh-web start` 拉起旧 app 链与插件链打架）。指向其他工具的软链照旧绝不触碰。

| 命令 | 行为 |
|---|---|
| `dsh-web` | **= start**：后台拉起 DSH（detached + unref，终端可关）→ 起隧道 → 打印**本机入口**（`http://127.0.0.1:3080/?token=…`，探测通过后**自动在浏览器打开**）+ **公网入口** + 访问密码 + 速查表；幂等（已在跑时不重复拉起） |
| `dsh-web help` | 只打印命令速查表 |
| `dsh-web stop` | 停隧道（本机 API toggle）+ 停 DSH 进程（按 3080 端口属主核对后终止，非 DSH 拒绝）；装了开机自启 agent 的机器会先 `bootout` 卸载 agent，防止 KeepAlive 复活 |
| `dsh-web restart` | stop → start |
| `dsh-web status` | DSH 进程 / 插件装载 / 隧道 / 本机入口 / 通知通道 / 开机自启 agent 在不在 |
| `dsh-web url` | 当前公网入口 URL（附本机入口） |
| `dsh-web password` | 访问密码明文（仅本机打印） |
| `dsh-web logs [caddy\|cloudflared\|access\|dsh]` | 尾部日志（缺省 `cloudflared`） |

### 闸门语义：插件是唯一入口（三态探测，顺序不可调换）

| 插件状态 | 命令 | 行为 |
|---|---|---|
| 未安装（profile 里没有插件包） | 不该存在 | 报「插件未安装：`dsh plugin --profile web add @oh-summy/dsh-remote`」并退出，**不产生任何副作用进程** |
| 已安装未打开（profile entry `enabled` 非 true） | 不该存在 | 报「插件未打开：Plugins → Nano Market → dsh-remote → 配置 → 打开 enabled」并退出，**不产生任何副作用进程** |
| 已打开、DSH 没跑 | 存在 | detached 后台拉起 DSH → 等插件 API 就绪 → 起隧道 → 打印 URL + 密码 |
| 已打开、DSH 在跑 | 存在 | 幂等：只打印 URL + 密码 |

判定依据（全部本机级检查，CLI 不依赖宿主）：① 插件包在不在（`~/.dsh/profiles/web/node_modules/@oh-summy/dsh-remote`）；② profile `cordis.patch.yml` 中 `- id: dsh-remote` 块的 `enabled`（entry 级优先，config 级兜底）；③ 插件本机 API `127.0.0.1:9091/rc-api/state`。

**两个开关不要混**：插件装载开关（profile entry `enabled`）决定命令是否存在；隧道运行时开关（插件 settings 的 `enabled`/`autoStart`）决定隧道在不在——`start` 发现隧道没开会经本机 API 自动打开。

### PATH 说明

- 首选落点 `~/.npm-global/bin/dsh-web`（`dsh` 本身就在那儿）；该目录不可写，或同名路径已存在普通文件/指向别处的软链时，插件**只创建、绝不覆盖**，跳过并告警（日志写明被占路径与现有指向）；两级链接都就绪才打「命令已就绪」。
- 物化是软链不是拷贝：插件卸载后软链悬空，命令随之消失；不会留下「能敲但啥也干不了」的僵尸命令。
- 端口硬约束：整条链路写死 DSH 默认端口 **3080**（插件 Caddy 上游 `UPSTREAM_HOST`），改端口会打断链路。
- **launchd 协同**（装了开机自启 agent 的 macOS）：DSH 的启停只归一方管理，绝不双实例——`start` 在 DSH 未运行时优先 `bootstrap` 重新装载 agent（由 launchd 拉起）；`stop` 停隧道后 `bootout` 卸载 agent（否则 KeepAlive 会立刻复活 DSH，「已停止」就是假的）；无 agent 的机器由 CLI 直接 detached 拉起。

### 进程身份与启停安全（v0.7.3）

- **精简容器（无 `ps`/`lsof`）**：插件与 `dsh-web` CLI 在 `ps`/`lsof` 不可用时自动降级读取 Linux `/proc`（`cmdline` NUL 参数、`stat` `starttime` 启动令牌、socket inode 属主），macOS 保留 `ps`/`lsof` 链；所有内核来源均不可用或身份不明时一律 fail closed 不杀进程、不抢端口。
- **绝不凭进程名回收**：caddy 必须精确匹配 `--config` 为本插件 `Caddyfile`，cloudflared 须匹配完整参数形状并在遗留无记录时具备本插件日志 fd 归属证据；PID 复用（`starttime` 不一致）一律不杀。身份记录写为原子 `*.owner.json`，确认进程退出后才删记录。
- **幂等启停与互斥**：CLI 开关隧道发送显式 `{ enabled: true }` / `{ enabled: false }` 请求，不会因隧道处于崩溃退避窗口而误把开关关掉；`dsh-web start` 带跨进程启动锁（防 PID 复用误判与偷锁竞态）与端口预检，launchd 托管下不裸拉第二个 `dsh web`。
- **Caddy 就绪检查点与串行队列**：启动隧道前先等 Caddy 监听就绪，Caddy 未就绪绝不拉 cloudflared；`boot(autoStart)` 与手动启停共用串行队列；`named` 预检失败不会把 `enabled=true` 写入配置，`/rc-api/state` 额外提供 `enabled` 与 `phase` 字段。

## How it works

```
Browser ──HTTPS──▶ Cloudflare edge
                     │  quick: https://<random>.trycloudflare.com（默认，免账号，地址会变）
                     │  named: https://<你的固定域名>（恒定地址，需一次性授权）
                     │  outbound-only connection, no inbound ports opened
                     ▼
              cloudflared ──▶ password gate (signed session cookie)
                     │  http://127.0.0.1:3080
                     ▼
              DSH web profile (loopback only, zero modification)
```

- **No inbound ports** — the machine only makes outbound connections through the tunnel.
- **Password gate in front of DSH** — login page + signed session cookie (7 days), per-IP lockout after 5 failed attempts. DSH itself stays untouched.
- **Feishu notifications are a necessity, not a nice-to-have** — Quick Tunnel assigns a new random URL on every start; without a push channel you lose the entry. Every start / URL change / failure / recovery pushes a card message.
- **Survives DSH upgrades** — the chain only talks HTTP to 127.0.0.1:3080; no DSH internal APIs.

## 固定域名（Cloudflare 命名隧道，v0.7.0 起）

想把入口从「每次重启都换的 trycloudflare 地址」换成恒定地址，在管理页三步完成，**做成通用配置——任何有 Cloudflare 托管域名的人都能用**：

1. **切换模式**：管理页「隧道模式」选「固定域名」，填入接入域名（如 `pc.example.com`，需已托管在你的 Cloudflare 账号），隧道名默认 `dsh-remote`（可改）。
2. **发起授权**（仅首次）：点「发起授权」，插件拉起 `cloudflared tunnel login` 并**把授权链接推到飞书 + 显示在管理页**——在任意设备的浏览器打开、选择域名所在 zone 授权即可（远端场景主人就在手机上）。授权凭据（`~/.cloudflared/cert.pem`）落地后监视器自动收尾。
3. **启动**：点「启动远程访问」。插件自动完成剩下的全部：同名隧道不存在就**创建**、把域名 **CNAME 绑定**到隧道（已存在则幂等跳过）、写插件自有 config（`~/.remote-control/run-plugin/cloudflared-named.yml`，**绝不碰** `~/.cloudflared/config.yml`——那里可能挂着你别的隧道）、拉起 `cloudflared tunnel run`。隧道注册成功后，飞书推送「远程访问已开启」卡片：**固定地址 + 访问密码**，形态与临时隧道完全一致。

行为约定（与临时隧道逐项对齐）：

- **两种模式互斥，永不并存**（负责人 2026-12-16 硬要求）：管理页切换模式的瞬间，在跑的隧道子进程立即按新模式重启——固定模式下临时隧道进程**不存在**，反之亦然；启动前孤儿回收也会把两种自有形状的残留进程都清掉。飞书推送永远只带**当前模式**的地址，不会出现「两张卡两个入口」。
- 密码门、会话、飞书通知、宿主看门狗、退避重拉、故障事件状态机——**全部复用同一套实现**；固定模式下「地址已变化」永远不触发（地址本来就恒定）。
- 预检失败（未授权 / 域名未填 / cloudflared 报错）**不是故障事件**：只出现在页面故障横幅与事件日志里，不推飞书、不循环重试——授权是主人主动的一次性动作，循环通知只会变成噪音。
- 授权卡（「Cloudflare 需要授权」）**只发链接、不发密码**：授权动作本身不需要凭据，少一分暴露。
- 临时隧道与固定隧道可随时互切（即时生效）；快速隧道链路的排障经验（TUN/代理劫持等）对固定隧道同样适用。

## Notification setup

Credentials never land in configuration files — they go through DSH's credential seam (`~/.dsh/.credentials.yaml`), and the page shows masked values only.

- **Bot DM (direct message):** Feishu app id + app secret + your `open_id` (`ou_…`) from the **same app** configured as `notifyAppId`. An `open_id` is app-scoped: a value copied from another app (including a test app) is rejected. The app needs the `im:message` send permission and must be able to DM you.
- **Group chat via app (recommended):** pick a `chat_id` via the page's "Fetch group chats" action under the `notifyAppId` app identity (needs `im:chat` and the bot already in the group and allowed to post).
- **Group custom-bot webhook (fallback only):** works without `App ID`. Webhook is used **only when no `chat_id` group is selected in `group` mode** — never as a silent fallback after an app send fails. Delivery checks the webhook business response (`code`/`StatusCode`), so an invalid token, bad signature, or IP allowlist block reports a real error instead of a false "sent".
- **Strict channel routing (Issue #38):** messages go only to the channel currently selected on the page. Switching from group to DM never uses a leftover `chat_id` (cards with the password cannot leak into the old group); switching to `group` without a `chat_id` never falls back to your DM `open_id`. Drafts of other channels are kept but unused until selected.
- **`union_id` (`on_…`):** shared only among apps owned by the **same developer account**, not across arbitrary developers; when in doubt, prefer `open_id` from the `notifyAppId` app.
- **Credentials OK ≠ recipient reachable:** a green credential check only proves App ID/Secret can mint a tenant token — it does not guarantee the `open_id` belongs to this app, the user is within availability scope, or the bot is still in the group.
- **Actionable errors (`code`/`msg`/`log_id` preserved):** send errors keep the original identifiers (`log_id` read from `error.log_id` with top-level fallback) plus next steps for `99992361` (open_id belongs to another app), `230002` (bot not in target group), `230013` (recipient out of scope, permission disabled, or user deactivated), and `230018` (posting restricted by group rules, mute, or bot removal). Unknown codes are left untranslated.

> Use the `测试通知` button on the page to verify real delivery before relying on it. 中文要点：私聊 `open_id` 必须取自当前通知应用（测试与正式应用不混用）；切换群/私聊只影响当前生效通道，不会把私聊误发进旧群，也不会在未选群时擅自发给个人；webhook 返回业务错误会如实报错。

### 通知节奏（v0.6.0 起，不再刷屏）

四类消息，一眼分清「remote 挂了」还是「DSH 停了」：

| 事件 | 卡片 | 颜色 | 内容 |
|---|---|---|---|
| **remote 挂了**（隧道/密码门退出，DSH 还活着） | 远程访问已断开 | 🔴 红 | 失败原因；**自动重启**（指数退避 5s→60s） |
| **remote 恢复** | 远程访问已恢复 | 🟢 绿 | 新地址 + 访问密码 |
| **DSH 本体停止**（remote 随之自动停止，不重启 remote） | DSH 本体已停止 · 远程访问已关闭 | ⚪ 灰 | 纯说明（无链接无密码——链接已失效）；下次 DSH 启动自动回来 |
| **DSH 本体启动**（remote 跟随启动后） | DSH 已启动 · 远程访问已开启 | 🔵 蓝 | 新地址 + 访问密码 |

- remote 挂了的节流：故障持续中不重复打扰（10 分钟内最多一条）；恢复之后又坏了立刻再报
  （上一条是「已恢复」，不能让你以为一切正常）。
- 「DSH 本体已停止」由 `dsh-web stop` 在杀 DSH 之前请插件发出（可达性最高：本机直连、先于停机）；
  非 CLI 停止（Ctrl-C / launchctl bootout）由插件退出钩子兜底尽力发——仅在 remote 当时在跑时才发；
  SIGKILL / 断电等来不及跑退出钩子的场景：灰卡**通知**没有兜底，
  但 caddy/cloudflared 进程会被**宿主看门狗**自动回收（见下节）。
- remote 从未开启时（或插件重载）不发灰卡——没有「关闭」可言，也不发假消息。

- 重拉采用指数退避：5s → 10s → 20s → 40s → 60s（封顶），网络不通时不会每 5 秒烧一次隧道请求。
- 「远程访问已开启 / 访问地址已变化」只在**拿到真实隧道地址**时推——地址取自 cloudflared 成功日志，
  绝不会把 `api.trycloudflare.com`（Cloudflare 的 API 端点）误当成隧道地址推给你。
- 投递本身带重试（4 次，约 30s）：一次网络抖动不该让你收不到地址。
- 隧道一死，对应地址立刻下架：页面与 CLI 不会继续显示打不开的旧链接。
- **重置访问密码会立刻推一张带新密码的卡片**——重置会让所有远程会话失效，
  不推送的话你就再也进不去、也拿不到新密码了。

### 排障：链接打不开 / 收不到消息

插件详情页顶部的**红色横幅**直接写着最近一次失败原因（隧道故障 / 通知没送达 / DSH 上游未就绪），
不用翻日志：

- **「连接被重置」/ 报文里出现 `198.18.x.x`** —— 本机代理（Clash Verge 等）的 fake-ip / TUN 模式把
  Cloudflare 的域名劫持了。关掉 TUN 模式，或把 `api.trycloudflare.com` 加进直连规则。
- **「DNS 解析失败」** —— 同上，先查 DNS。
- **「本机代理端口拒绝连接」** —— 代理软件没开，但环境变量还指着它的端口；DSH 会读取
  `http_proxy` / `https_proxy`，启动前 `unset` 掉或把代理开起来。（这一条出现在
  「飞书通知未送达」里：它是**投递**失败，不是隧道失败。）
- **「DSH 上游未就绪（127.0.0.1:3080 无响应）」** —— DSH 的 web 还没起来。
  已经通过密码门登录的远端请求会收到明确的 503 提示，而不是被弹回登录页反复要求输密码；
  未登录的请求仍会先看到登录页（那是正常的门禁行为）。

## 宿主看门狗（DSH 崩溃时不留孤儿）

remote 的 caddy/cloudflared 是 DSH 宿主进程的子进程——宿主被 SIGKILL/断电时插件的退出钩子
根本不跑，它们会变孤儿继续占着 4080 和隧道。为此 remote 在启动隧道时顺带生一个**一次性
`/bin/sh` 看门狗**（约 1.2MB 内存，每秒轮询宿主 pid）：宿主一死，按 pid 文件收掉
caddy/cloudflared（TERM → 1s → KILL）、清掉 pid/url 文件、自己退出。

- 正常停止 / 条目重载 / 优雅退出时由插件显式杀掉看门狗——**不留任何进程**；
- 它不是 launchd 服务、不是常驻 agent：只在 remote 运行期存在，机器重启后自然消失；
- remote 自己挂了（隧道/密码门退出而 DSH 活着）→ 与看门狗无关，走自动重启（指数退避）。

## 网络与代理（与 Clash 解耦）

插件的全部出网请求（飞书通知、隧道链路自检）走 **node:http/https 直连**（`agent: false`），
不经过 DSH 宿主的进程级代理 dispatcher、也不读 shell 的代理环境变量：

- **Clash 开着（TUN 模式）**：流量在网络层按你的规则自动分流——国内（飞书）直连、国外（Cloudflare）走代理；
- **Clash 关了**：纯直连，`open.feishu.cn` 与 Cloudflare 边缘实测均可直连——通知照发、隧道照建；
- 已知例外：**DSH 官方自己的出网**（如 LLM 供应商调用）会按环境变量走代理，代理死了会失败——
  那是官方行为，本插件不干预；`open.feishu.cn` 的通知不受此影响。

## Requirements

- macOS (x86_64 / arm64) or Linux (x86_64 / arm64). **组件不必预装**（v0.7.0 起，负责人 2026-12-16 要求「首次配置时一起装好」）：管理页环境检查发现缺 `cloudflared` / `caddy` 时，点「安装缺失组件」一键从**官方发布**直下到插件自有目录 `~/.remote-control/bin/`（无需 brew、无需 root，装完自动 `--version` 自检）；也可以手动 `brew install caddy cloudflared`，插件按 `~/.remote-control/bin/` → `PATH` 顺序探测。下载失败（网络受限）会明确报错并留事件线索，手动装好后环境检查同样转绿。
- DSH web profile (engines.dsh: `>=0.2.1-rc.4 || >=0.2.2-0`). Windows is not officially supported — PRs welcome with real test evidence.

## Security notes

- DSH keeps binding to `127.0.0.1` only; the only public surface is the Cloudflare edge behind the password gate.
- Password: 128-bit random, stored locally with `600` permissions; failed logins lock the source IP for 5 minutes (HTTP 429).
- Session cookie is `HttpOnly` + `SameSite=Strict` + `Secure`, valid 1–30 days (default 7).
- Runtime data (password, token, logs) lives in `~/.remote-control/` with `600` permissions and never enters git.

## Development

```sh
npm install && npm run build   # tsc --noEmit + tsdown (lib/) + client bundle (lib/client.js)
npm run typecheck              # tsc --noEmit only
```

Layout: `src/index.ts` (host plugin), `client-src/client.js` (management page source), `cordis.patch.yml` (bundle patch). Built artifacts in `lib/` are committed so the `pkg/dsh-remote` mirror branch (what the market installs) needs no build step.

## License

MIT — see [LICENSE](../LICENSE) at the repo root.
