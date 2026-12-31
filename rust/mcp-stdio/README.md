# KindraAPI MCP stdio 入口

安装包将 `kindra-mcp` 或 `kindra-mcp.exe` 放在应用资源目录的 `native` 子目录中。MCP 客户端用设置页提供的绝对路径直接启动它，`args` 为空。保留 `env.KINDRAAPI_MCP_INFO`，并保持桌面端的 MCP 服务开启。客户端无需安装 Node.js。

旧配置仍可用 `node mcp-stdio.cjs`。缺少内置程序时，设置页提供这份兼容配置。已经保存到其他客户端的配置不会被改写。要回退，保留描述文件路径和自定义环境变量，将 `command` 改为 `node`，将资源目录中 `mcp-stdio.cjs` 的绝对路径放进 `args`，再重新连接。

## 运行行为

- 每行一条 JSON-RPC。标准输出只发送协议消息。初始化、心跳和退出在本地处理，通知没有响应。工具列表与调用交给桌面端，授权范围和业务校验由桌面端决定。
- 客户端可以设置 `KINDRA_DEFAULT_PROJECT_ID`、`KINDRA_DEFAULT_ENVIRONMENT_ID`、`KINDRA_DEFAULT_FOLDER_ID`、`KINDRA_DEFAULT_HOST_PATH` 和 `KINDRA_DEFAULT_BASE_PATH`。只补全缺失参数，保留显式空值。删除环境、环境服务或环境变量必须指定目标。新建 `upsert_api` 的目录仍须按需显式传入。
- 每次工具请求重新读取描述文件，支持端口变更和令牌轮换。兼容 `API_WORKBENCH_MCP_INFO` 与旧版应用目录。显式配置完整的 `KINDRAAPI_MCP_HOST`、`KINDRAAPI_MCP_PORT` 和 `KINDRAAPI_MCP_TOKEN` 时优先使用这组值，兼容旧前缀 `API_WORKBENCH_MCP_`。端口无效时拒绝请求，避免把操作转发到描述文件中的另一个实例。
- 最多同时转发 8 个工具请求，另有 64 个排队位置。队列满时返回忙碌错误，仍可处理心跳和退出。连接、读写超时各为 30 秒。连接提前断开时报告错误，程序不会自动重试写入。重试前请先核对桌面端的实际结果。
- 工具调用的嵌套参数和结果保留原始 JSON，响应正文按桌面端的 JSON 序列化顺序缩进。进程收到标准输入结束或 `shutdown` 后退出。

## 从仓库根目录验证

构建机需要项目规定的 Node.js 和稳定版 Rust。`build.rs` 通过 Node 从兼容脚本提取通用说明，传入空的默认设置。编译产物运行时直接使用内嵌说明，客户端自定义值在运行时读取。

```bash
cargo fmt --manifest-path rust/mcp-stdio/Cargo.toml --check
cargo clippy --locked --manifest-path rust/mcp-stdio/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path rust/mcp-stdio/Cargo.toml
npm run test:mcp-stdio -- --bench
```

进程对照测试使用临时目录、本机回环测试服务和空 PATH，覆盖环境变量、畸形消息、深层参数、并发响应与错误。基准从创建进程计时至收到 `initialize` 响应，预热 3 次后取 11 次的中位数。工具调用测试使用同一进程和本地回显服务，预热 19 次后取 101 次的中位数。内存为该进程完成请求后的常驻内存采样。

设置环境变量 `KINDRA_TEST_MCP_STDIO=rust` 后运行 `npm run test:documentation` 和 `npm run smoke`，在隔离的 Electron 配置下验证真实桌面服务。移除该变量后重复运行可验证 Node 入口。打包后在目标系统运行 `npm run test:native-package`，检查设置页生成的配置、工具目录、访问权限、令牌轮换和本机 HTTP 调用。

## rust-anything 对照

原入口是独立进程。下列命令生成临时测试绑定，单独检查参数补全与工具 Schema 调整。发布的可执行文件直接调用同一个 [Rust 实现](src/port.rs)。运行时无需该绑定。首次执行 `bridge`，已有测试目录时用 `rust-anything refresh .tmp/stdio/proof` 更新。

```bash
rust-anything bridge . src/main/mcp/toolProjection.ts --name mcp-stdio --out .tmp/stdio/proof --kind napi --end-state scaffold
node scripts/fixtures/mcp-stdio.cjs > .tmp/stdio/inputs.jsonl
rust-anything record .tmp/stdio/proof --sandbox --messages --inputs .tmp/stdio/inputs.jsonl
node -e "require('node:fs').copyFileSync('rust/mcp-stdio/src/port.rs', '.tmp/stdio/proof/src/port.rs')"
rust-anything build .tmp/stdio/proof
rust-anything diff .tmp/stdio/proof --redact
rust-anything bench .tmp/stdio/proof --explain
rust-anything gate .tmp/stdio/proof
rust-anything fuzz .tmp/stdio/proof --time 30 --seed 204021771
```
