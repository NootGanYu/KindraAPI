<p align="center">
  <img src="src/renderer/public/icon.png" width="88" height="88" alt="KindraAPI 金龙图标">
</p>

<h1 align="center">KindraAPI</h1>

<p align="center"><strong>让 AI Agent 跑回归，让内网同事点开链接就能测 API。</strong></p>

<p align="center">
  <a href="https://github.com/NootGanYu/KindraAPI/releases/latest">下载安装包</a> ·
  <a href="#接入-mcp">接入 MCP</a> ·
  <a href="#内网分享">内网分享</a> ·
  <a href="#试跑一个接口">试跑一个接口</a> ·
  <a href="#本地开发">本地开发</a>
</p>

KindraAPI 是一款本地优先的 API 调试与协作工具。你在桌面端调通的接口，可以直接交给 AI Agent 通过 **MCP** 复测，也可以生成一条**能在浏览器里发请求的分享链接**。三端复用同一份接口定义，项目数据默认保存在本机，无需注册云端账号或另外部署文档站。

![桌面端查询订单 order_001，响应 JSON 与字段说明逐行对齐，下方显示三项断言全部通过](.github/screenshots/desktop-debug.png)

*桌面端查到演示订单 `order_001` 已通过审核。三项断言分别核对了 HTTP 状态码、审核状态和状态说明。*

## 接入 MCP

一笔订单已通过，另一笔已驳回。查询两次都返回 `HTTP 200`，怎么确认后端没有把两笔都标成「通过」？

接入 MCP 后，你可以把这样的任务直接交给 Agent。

> 在测试环境调用「订单详情」。订单 `order_001` 已通过，预期 `state = 1`。订单 `order_002` 已驳回，预期 `state = 2`。
> 逐笔列出 HTTP 状态码、预期值、实测值、耗时和 `run_id`。再跑一遍这个接口已启用的用例，列出失败的断言。不要覆盖响应示例。

`execute_api` 发出真实请求，返回执行摘要和 `run_id`。Agent 再用 `get_execution_result` 读取实际请求与响应，逐项核对业务字段。你也可以在桌面端的「最近」里打开这次请求，查看当时的响应原文。

<details>
<summary>查看 Agent 通过 MCP 查询第二笔订单的实际响应</summary>

`order_002` 同样返回 `200 OK`，但 `state = 2` 表示订单已驳回。右侧的字段说明帮你定位到 `reason`，这笔订单缺少完整的收货地址。

![桌面端「最近」里的 MCP 请求记录，订单 order_002 的驳回原因为收货地址不完整](.github/screenshots/mcp-history.png)

</details>

| 工作 | Agent 可以做什么 | 常用 MCP 工具 |
| --- | --- | --- |
| 接口调试 | 从授权项目中找到接口，切换测试参数，检查响应体、响应头和耗时 | `list_apis` · `execute_api` · `get_execution_result` |
| 回归测试 | 重跑单条用例，或批量执行一个接口下所有已启用的用例，检查断言结果 | `run_api_case` · `run_api_cases` |
| 业务流程 | 运行「登录 → 提取令牌 → 查询订单 → 校验订单列表」这样的多步流程，追踪失败步骤 | `start_flow_run` · `get_flow_run` |
| 文档维护 | 根据代码补齐参数、字段含义和枚举，用稳定标识更新同一个接口 | [`upsert_api`](#用-agent-维护接口文档) |

### 连接你的 Agent

![MCP 服务运行中，可独立设置写入和执行权限，选择授权项目并复制 Claude Desktop 配置](.github/screenshots/mcp-settings.png)

1. 打开 **设置 → 集成 → MCP 服务**，开启服务，勾选允许 Agent 访问的项目。
2. 发请求、跑用例时开启「执行权限」，维护接口文档时开启「写入权限」。只查接口定义时，两项都可以关闭。点击「保存 MCP 配置」。
3. 点击「复制 Claude Desktop 配置」，将 KindraAPI 条目加入客户端的 MCP 配置并重新连接。其他支持 stdio 的客户端可沿用其中的 `command`、`args` 和 `env`。安装包内置 `kindra-mcp`，客户端无需另装 Node.js。连接期间请保持 KindraAPI 运行。
4. 让 Agent 调用 `list_projects` 核对授权范围。按图中配置，Agent 只能看到「商城开放平台」。当前版本提供 [75 个 MCP 工具](src/main/mcp/tools.ts)，可在设置页展开「已注册工具」查看。

## 内网分享

**把同一个「订单详情」接口发给前端和 QA。** 开启在线调试后，同事用浏览器打开链接，把订单号从 `order_001` 改成 `order_002`，点击「发送请求」就能看到状态码、耗时、响应头和响应体。对方无需安装 KindraAPI，也不用导入接口集合。

![浏览器分享页在线调试，修改 Query 参数为 order_002 并发送请求，返回 200 OK 和驳回原因「收货地址不完整」](.github/screenshots/share-debug.png)

### 创建可调试的分享链接

1. 在 **文档 → 分享服务** 中开启「启用本地分享服务」，点击「保存并重启」。
2. 点击 **新建分享**，选择单个接口、多个目录或整个项目。同事可以按接口名或路径搜索。按需设置展示环境、访问密码和有效期。
3. 要让同事发请求，勾选「请求参数」并开启 **允许在线调试**。需要编辑 JSON 时同时勾选「请求体」。只发文档时保持在线调试关闭即可。
4. 保存后复制链接。同事打开链接，点击「在线调试」即可修改参数。联调结束后，删除这条分享即可让链接失效。

<p align="center">
  <img src=".github/screenshots/share-settings.png" width="600" alt="新建分享时选择联调环境，设置密码访问和 7 天有效期，勾选请求参数并开启允许在线调试">
</p>

> [!IMPORTANT]
> 即使 API 只在开发机上运行，同事也可以通过分享页联调。**请求由分享者的电脑发出**，仅限这次分享的接口，且不会运行接口的前置脚本和测试脚本。请保持 KindraAPI 和分享服务运行，确保同事能访问分享地址。建议使用测试环境，分享前检查变量替换后的内容、凭据与响应示例。

需要离线交付时，可导出 HTML、ZIP 或 Markdown，也可按需开放 OpenAPI 3.1、3.0 或 Swagger 2.0 下载。在线调试需要访问运行中的分享服务。

## 试跑一个接口

仓库自带[演示服务](scripts/demo-server.cjs)，可以用它体验从 Agent 测试到浏览器联调的全过程。按[本地开发](#本地开发)启动 KindraAPI，在仓库根目录另开终端运行 `npm run demo`。

在「APIs」中新建 `POST` 接口，地址为终端打印的服务地址加上 `/users`。请求体选择 JSON，填入 `{"name":"Ada"}` 并保存。

| 发送的 JSON | 预期状态码 | 要核对的响应 |
| --- | --- | --- |
| `{"name":"Ada"}` | `201` | `name` 为 `Ada`，`created` 为 `true` |
| `{}` | `422` | `error` 为 `name is required` |

让 Agent 通过 MCP 分别发送这两组数据。再把这个接口分享给同事，开启在线调试，让对方在浏览器里把请求体改成 `{}`，复现同一个 `422`。

## 日常开发

| 场景 | 能力 |
| --- | --- |
| 调试 HTTP 请求 | 搜索并切换环境，复用全局变量与 Cookie。公共参数默认收起，按需展开。编辑 Path、Query、Header 和多种请求体，校验 JSON，按实际请求生成 cURL。 |
| 读懂长 JSON | 实时响应、已保存示例和「最近」记录都能逐行对照字段说明。拖动分隔线调整栏宽，双击复位，单独复制 JSON 或说明，也可跨行选择。 |
| 复现历史问题 | 历史保留发送时的原文，按接口和 HTTP 状态码匹配当前设计中的字段说明。 |
| 整理项目 | 在接口树中多选、拖动、克隆，保留版本快照。重新打开应用时恢复项目、标签页、模式和窗口。 |
| 维护团队文档 | 用富文本和 Mermaid 图解释调用流程，随时在应用内预览。在线分享和离线 HTML 支持请求体与响应示例分栏对照、独立复制。 |
| 自动化测试 | 用请求、脚本、断言、条件、循环和等待编排流程，让后续请求复用前一步的结果。 |
| 复用数据结构 | 维护数据字典、可视化编辑模型，或从 MySQL 表结构导入。 |
| 调试消息 | 通过 [MQTT](#mqtt) 建立持久会话，同时订阅多个主题，发布消息并搜索收件箱。 |

本文介绍当前源码的功能。请在[版本发布说明](https://github.com/NootGanYu/KindraAPI/releases)中核对安装包版本，标注为 Pre-release 的版本供试用。

### 在大型 API 项目中工作

- 左上角搜索框支持接口名称、URL 和请求方法。选择「仅接口」时仍会显示匹配接口所在的目录。清空关键词后恢复搜索前的目录展开状态和滚动位置。
- 调试大 JSON 时，编辑器按可见区域显示内容。在「美化」或「原生」视图搜索响应，按 Enter 跳到下一项，按 Shift + Enter 返回上一项。一次最多显示 5,000 个匹配，可输入更具体的关键词定位后面的内容。
- 「复制响应体」和「下载响应」使用应用保留的原文。实时响应超过 2 MiB 时请留意截断提示。设计页可以滚动到末尾编辑字段说明，修改完整内容时使用「示例」或「Raw编辑」。
- 接口历史保留最近 100 个未标记版本和所有带标签的版本。保存新版本时，应用只写入新增快照和历史索引。已有的单文件历史仍可查看，首次保存或打标签时会按需转换。旧客户端无法显示转换后的历史，切换版本前请备份用户数据目录中的 `offline-data-local` 及项目目录。
- OpenAPI 和 Postman 批量导入会保留文件夹层级，每批只更新一次接口索引。

试用版和正式版默认使用同一份本地数据。切换前请保存工作、完全退出应用并备份重要项目。Windows 用户可以把 ZIP 解压到独立目录运行，避免替换已安装的程序。需要隔离数据时，可在启动前将 `KINDRAAPI_USER_DATA` 设为单独的空目录。

## 技术栈

Electron 45 · electron-vite 6 · React 18 · Ant Design 5 · Zustand 5 · postman-runtime · TypeScript · Rust (Node-API)

## 环境要求

- Node.js >= 22.12
- npm >= 10

## 本地开发

```bash
npm install
npm run dev
```

开发时可以用以下命令验证项目。

```bash
npm run typecheck   # 类型检查
npm run build       # 构建主进程 / preload / 渲染层产物到 out/
npm run smoke       # 端到端冒烟测试
npm run demo        # 本地演示 HTTP 服务
```

### API 搜索和大 JSON 性能回归

先运行 `npm run build`，再执行 `npm run test:api-performance`。测试会在独立的 Electron 数据目录创建 5,000 个接口，用本机回环服务返回模拟数据，检查中文搜索、清空后恢复目录、调试与设计切换、末尾字段编辑、全文搜索、复制和下载。

```bash
npm run test:api-performance -- --bench              # 预热后测量 20 次
npm run test:api-performance -- --bench --tree-1500  # 单测 1,500 个接口的搜索
npm run test:api-performance -- --bench --packaged   # 运行 release 下已解包的 Windows x64 或 macOS arm64 应用
```

计时从输入或点击事件开始，到第二次动画帧回调结束，输出中位数和第 95 百分位，单位为毫秒。对比前后版本时请使用同一台机器、窗口大小和数据规模。

### API 保存与版本历史回归

`npm run test:api-storage` 在临时项目验证旧历史转换、标签和恢复、文件占用、跨项目复制与移动以及导入回滚。加 `-- --bench` 会分别导入 1,000 个 OpenAPI 接口和 1,000 个 Postman 请求。Electron 退出后自动移除本轮临时目录。

用 `npm run test:client-sync` 检查树内改名、编辑说明，以及保存与外部修改、继续输入、关闭标签同时发生的情况。用 `npm run test:agent-editor-lifecycle` 检查重新打开接口和恢复会话时的 Agent 草稿冲突。

构建后运行 `npm run test:api-save-performance -- --bench`。测试在含 5,000 个接口的项目中修改 URL，测量点击保存到按钮恢复且未保存标记消失的耗时，分别报告第一次和随后 20 次的结果。大接口带有约 1 MiB 的 JSON 请求正文和 100 个旧版本。测试还会在正文末尾写入字段，检查最新快照。加 `--packaged` 可验证已解包的应用。

### API 标签恢复与刷新回归

启动或切换项目时，应用先按索引还原标签和顺序，优先读取当前接口。后台标签在点开时读取，未打开的 Agent 草稿保留未保存标记，退出时继续暂存。打开和刷新接口时，应用会按需核对父目录的服务器配置。若发送前发现服务器前置地址与编辑器显示不符，应用会停止发送，请刷新项目并核对地址。

顶部「刷新项目」会核对接口树、环境、已加载和正在打开的接口。文件被占用或损坏时，可在文件恢复后点「重试读取」。如果项目索引无法读取导致启动失败，可以重试、打开其他项目或退出。

用 `npm run test:session-tabs` 检查服务器继承、并发刷新、关闭重开、项目切换、文件异常和草稿冲突。测试还会检查批量删除时的索引读取次数，并确认 1、10、30、60 个已加载的小接口无变化时，刷新不会重新发布状态或写入会话。

先运行 `npm run build`，再执行以下界面测试。测试会在临时目录创建 5,000 个接口，退出后自动清理。

```bash
npm run test:session-performance -- --matrix     # 小接口 1、10、30、60 个，混合接口 10、30 个
npm run test:session-performance -- --check-ui   # 读取重试、重启、右键批量关闭与保存后台草稿
npm run test:session-performance -- --bench      # 60 个小接口与 30 个混合接口，预热后各测 20 次
npm run test:session-performance -- --loaded --bench  # 先点开全部 60 个小接口，再测刷新
```

混合场景中首个接口很小，其余接口各有约 1 MiB 的 JSON。测试记录启动、顶部刷新、刷新期间的最长帧间隔、切回项目和首次点开第二个标签的耗时。刷新计时到出现「项目已是最新」，其余操作计时到 URL 可编辑，均再等两帧。

启动总耗时 `startup` 包含进程启动和自动化连接开销。`navigation` 从页面导航开始计时，`beforeNavigation` 估算此前的耗时。`windowReady` 记录测试程序取得首个窗口的时间，与导航可能重叠。加 `--packaged` 测试已解包的应用，配合 `--baseline <旧版可执行文件路径>` 可在同一台电脑交替测量两个版本，输出中位数、P95 和各次耗时（毫秒）。

### Rust 原生模块

普通开发可以只用 TypeScript。要启用原生模块，请安装稳定版 Rust 和对应平台的编译工具（macOS 使用 Xcode Command Line Tools，Windows 使用 MSVC C++ Build Tools 和 Windows SDK），再执行以下命令。

```bash
npm run build:native                 # 构建并验证两个原生模块和 MCP 程序，重启开发应用后生效
npm run test:mqtt-history            # 对照历史列表、游标、详情和旧分片回退
npm run test:mqtt-history -- --bench # 比较不同数据量的查询耗时
npm run test:mqtt-export             # 在隔离的 Electron 实例中验证导出
npm run test:mqtt-export -- --bench  # 加测 1 万条消息的耗时和文件内容
npm run test:json-fields             # 对照字段、Schema 和兼容回退
npm run test:json-fields -- --bench  # 加测不同规模的数组和宽对象
npm run test:mcp-stdio               # 对照 Rust 和 Node 的 stdio 通信
npm run test:mcp-stdio -- --bench    # 加测启动、工具调用和常驻内存
```

#### MQTT 消息读取和导出

最近消息列表、MCP 游标拉取和单条详情共用一个读取入口。候选分片合计达到 1 MiB 时，Rust 在后台筛选，TypeScript 负责生成预览。较小的查询直接用 TypeScript。设置 `KINDRA_MQTT_READ=typescript` 可关闭原生读取，设置 `KINDRA_MQTT_READ=rust` 可忽略大小阈值并在模块加载失败时报错。两种模式均保留旧数据兼容处理。

单连接 CSV 和 JSONL 导出使用 [Rust 模块](rust/mqtt-export/README.md)。主进程在点击导出时固定消息范围，后台线程读取、排序，在用户选定文件后写入并原子替换目标。多连接导出、配置和连接日志仍由 TypeScript 处理。

原生模块不可用或历史数据需要 JavaScript 的序列化规则时，应用自动使用 TypeScript。可在启动前设置环境变量 `KINDRA_MQTT_EXPORT=typescript` 强制回退，或设置 `KINDRA_MQTT_EXPORT=rust` 让模块加载失败直接报错。两种设置都保留旧数据兼容处理。

#### JSON 字段和 OpenAPI Schema

主进程在 OpenAPI 导出、MCP 和 Agent 文档检查、数据字典提取接口字段时使用[字段推导模块](rust/json-fields/README.md)。默认仅在原文至少有 8,192 个 UTF-16 码元，且看起来包含多个相邻对象的数组时尝试 Rust。其他输入、缺少模块或需要兼容处理的情况自动使用 TypeScript。编辑器、HTML 和 Markdown 文档继续使用共享的 TypeScript 实现。

启动前设置 `KINDRA_JSON_FIELDS=typescript` 可以关闭原生字段推导。设置 `KINDRA_JSON_FIELDS=rust` 可跳过大小和形状筛选并暴露模块加载错误，便于验证。两种模式都保留数据兼容处理。

#### MCP 客户端入口

[kindra-mcp](rust/mcp-stdio/README.md) 是可直接启动的本地程序。设置页优先给出程序的绝对路径和空参数列表。开发环境未构建该程序或找不到可执行文件时，设置页会生成使用 Node.js 的兼容配置。已有客户端仍可使用原来的 `node mcp-stdio.cjs` 配置。要切换到内置程序，请从设置页重新复制配置，保留自己添加的默认项目、环境等变量，然后让客户端重新连接。移动应用后也请更新启动路径。

## 打包

打包使用 [electron-builder](https://www.electron.build/)，配置见 `electron-builder.yml`，产物输出到 `release/`。

在目标系统上打包时会自动编译原生模块和 MCP 程序。若在 macOS 上打 Windows 包，先在 Windows x64 上用同一份源码运行 `npm run build:native`，再复制整个 `resources/native/win32-x64/` 目录到打包机的相同位置。打包时会核对源码、目标平台和产物的摘要。打包完成后，在目标系统运行 `npm run test:native-package` 可用隔离数据验证应用内的 MQTT 导出、数据字典字段提取、OpenAPI Schema、MCP 配置与工具调用。原来的 `npm run test:mqtt-package` 也会执行同一套检查。

### macOS

```bash
npm run pack:mac
```

默认生成 Apple Silicon（arm64）的 `.dmg` 与 `.zip`。

### Windows

```bash
npm run pack:win
```

生成 x64 的 NSIS 安装包与免安装 `.zip`。

> macOS 构建会通过 `scripts/after-pack.cjs` 自动执行 ad-hoc 签名，但未做 Apple 公证。首次打开如被拦截，请先确认安装包来源可信。可在 Finder 中右键选择“打开”，或对已核实的本地安装执行以下命令。
>
> ```bash
> xattr -dr com.apple.quarantine /Applications/KindraAPI.app
> ```
>
> Windows 构建未签名，可能出现 SmartScreen 提示，选择“仍要运行”即可。

### 手动指定目标

```bash
npx electron-builder --mac dmg zip --arm64
npx electron-builder --win nsis zip --x64
```

## 数据目录

- **macOS**　`~/Library/Application Support/KindraAPI`
- **Windows**　`%APPDATA%/KindraAPI`

项目数据、发送历史、分享文档与 MCP 配置均保存在该目录下。

## MQTT

左侧导航的「MQTT」提供独立的项目级工作区。你可以同时订阅多个主题，发布一条测试消息，在收件箱里追踪设备回执。Agent 也能通过 MCP 测试连接、订阅主题、发布和拉取消息。

<details>
<summary>查看 MQTT 协议、消息存储和 MCP 工具</summary>

| 功能 | 支持范围 |
| --- | --- |
| 连接配置 | TCP、TLS、WS、WSS，MQTT 3.1.1 与 5.0，认证、遗嘱消息、MQTT 5 连接属性与保留策略 |
| 会话 | 连接测试、可选往返验证、持久会话、指数退避重连和自动重订阅。同一配置全局只保留一个会话。 |
| 消息 | JSON、Plain、Hex、Base64 视图，1 MB 限制，分片 JSONL 落盘与轮转。支持搜索已加载消息、清空和导出。 |
| 发布 | QoS 0/1/2、retain、MQTT 5 User Properties、最近历史和带限制的定时或循环发布 |
| 配置管理 | 保留最近 20 个版本快照，支持克隆、连接配置 JSON、消息 JSONL 或 CSV、连接尝试记录 JSONL 导出 |

MQTT 独立于接口树、环境变量、文档分享、OpenAPI 和 HTTP 发送记录。当前不支持载荷脚本变换、压测、CLI、HTTP/SOCKS 代理、MQTT 3.1、流程自动化节点与配置导入。

- 连接配置及其版本位于 `offline-data/<project_id>/mqtt/`，随项目 Git 版本管理。**配置导出文件包含明文凭据**，导出前应用会提示风险。
- 消息、连接尝试记录与发布历史位于 `offline-data-local/projects/<project_id>/mqtt/`，仅在本地保存。

| MCP 操作 | 工具 |
| --- | --- |
| 管理配置 | `mqtt_list_profiles`、`mqtt_create_profile`、`mqtt_update_profile`、`mqtt_delete_profile` |
| 管理连接 | `mqtt_test_connection`、`mqtt_connect`、`mqtt_list_sessions`、`mqtt_disconnect` |
| 收发消息 | `mqtt_subscribe`、`mqtt_unsubscribe`、`mqtt_publish`、`mqtt_drain_messages` |

修改配置需要 `allow_write`，连接测试、连接、订阅、发布和断开需要 `allow_execute`。消息使用游标拉取，MCP 会话空闲 5 分钟后自动回收。

</details>

## 用 Agent 维护接口文档

按[接入 MCP](#接入-mcp)完成配置并开启写入权限。内置程序和兼容脚本 [`mcp-stdio.cjs`](mcp-stdio.cjs) 都将客户端的 stdio 调用转发给仅监听本机回环地址的桌面端 TCP 服务。工具执行和项目、写入、执行权限检查均由桌面端完成。

让 Agent 用 `list_projects` 获取已授权的项目 ID，再调用 `upsert_api`。下例先写入订单详情的请求参数和响应字段规则。重复提交同一个 `source_key` 会更新原接口，也可以直接指定已有的 `target_id`。

```json
{
  "project_id": "项目 ID",
  "source_key": "OrderController.detail",
  "name": "订单详情",
  "description": "按订单标识查询订单的审核状态。",
  "method": "GET",
  "url": "{{baseUrl}}/orders/detail",
  "query": [{
    "key": "id", "value": "order_001", "type": "string",
    "description": "订单标识", "required": true, "nullable": false, "enum": null
  }],
  "body": { "mode": "none" },
  "success_response": {
    "code": 200,
    "field_docs": [{
      "path": "state", "type": "integer", "description": "订单状态",
      "required": true, "nullable": false,
      "enum": [0, 1, 2], "enum_descriptions": ["待审核", "通过", "驳回"],
      "default": 0, "example": 1
    }]
  }
}
```

### 字段规则与增量更新

- **新建接口**时填写接口说明 `description` 和完整的 HTTP(S) URL。使用 `{{baseUrl}}/path` 时，确保当前环境能把 `baseUrl` 解析为完整地址。目录和数据模型也应填写用途说明。
- **描述字段**时，为每个已知请求参数、请求体字段和响应字段填写 `description`、`type`、`required`、`nullable`、`enum`。`required` 表示请求必填或响应必有，`nullable` 表示是否允许 `null`。嵌套字段的必填规则仅在父对象存在时生效。
- **定义枚举**时保留值的 JSON 类型，并按顺序填写 `enum_descriptions`。`enum: null` 表示不限制取值。无法从业务代码确认的含义应先核实。
- **更新接口**时，参数按 `key` 合并，JSON 字段按路径合并。路径可用 `data.items[].id` 或 JSON Pointer `/data/items/*/id`，字段可以先于响应示例定义。未提交的内容保持原样。
- **删除或解绑**时，`{ "path": "data.note", "remove": true }` 会同时删除子字段和示例中的对应值。`{ "path": "state", "unset": ["default"] }` 只清除默认值。模型引用继承完整字段规则，传 `model_id: null` 可解除引用并保留当前定义。

接口、目录和模型说明用纯文本分段，段落间空一行。建议依次说明用途、调用方式、配置、状态含义、响应内容、接口依赖与实测结果。MCP 在初始化和工具说明中提供编写约定，服务端清洗富文本，不强制段落格式。

写入结果包含 `target_id`、完整的 `api` 和 `documentation.issues`。新建时缺少必填文档会拒绝整次写入。更新时只校验显式提交的字段，历史缺项会标为「待补充」。让 Agent 根据 `path` 和 `missing` 逐项核实。`create_api`、`update_api` 也支持上述字段，批量导入可用 `sync_openapi`。

### 保存实测响应

普通发送和保存操作不会自动覆盖示例。桌面端可用「保存为响应示例」新增或更新。通过 MCP 实测时，在确认可以保存测试数据后，给 `execute_api` 传入 `save_response: true`。只有 HTTP 2xx 且执行无错误的响应才会尝试保存，请核对返回的 `response_saved` 和实际业务结果。

请求头、Cookie 和请求体可能随示例一起保存。分享前请检查敏感信息，负向测试保持 `save_response: false`。

### 文档导出与验证

字段说明可用于应用内查看、在线分享、离线 HTML、Markdown 和 OpenAPI。OpenAPI 用 `x-enum-descriptions` 保存枚举含义，用 `x-kindra-rules` 保留未说明状态，其他工具可能忽略这些扩展字段。

分享和导出会跳过编辑器标记为「孤立」的字段说明。需要保留时，可在设计页重新映射字段。显式添加的仅文档字段和 Schema 规则仍可展示。关闭请求展示后，分享内容保留接口路径，省略查询参数。隐藏请求体或响应时，对应的模型警告也会隐藏。

以下测试使用隔离的临时数据目录。

| 验证命令 | 检查内容 |
| --- | --- |
| `npm run test:documentation` | stdio MCP 文档写入、分享页和文档导出 |
| `npm run test:client-sync` | 外部变更同步、冲突保护与标签刷新 |

完整字段编写能力自 0.2.4 提供，新建接口的必填文档校验自 0.2.6 起生效。升级后重启 KindraAPI 并让 Agent 重新连接 MCP 以刷新工具列表。原有 `mcp-stdio.cjs` 和 `KINDRAAPI_MCP_INFO` 配置路径不变。

## 许可

[MIT](LICENSE)
