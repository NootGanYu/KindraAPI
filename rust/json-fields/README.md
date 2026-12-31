# JSON 字段推导

主进程的 [documentFields.ts](../../src/main/docs/documentFields.ts) 每次同步传入一份 JSON 原文和字段说明。Rust 按 JSON Pointer 合并数组元素，保留字段首次出现的顺序、类型和文档规则。含重复键或乱序整数键的对象会按 JavaScript 的覆盖与枚举顺序重新处理。

- 字段提取返回有序的 `[pointer, type, synthetic]` 列表。主进程按指针补回字段名、路径和原始说明，用于 MCP、Agent 和数据字典。
- OpenAPI 导出返回 `schema` 和 `hasFields`。示例内容留在主进程。
- 编辑、HTML 和 Markdown 仍需要示例值与完整字段行，使用 [共享实现](../../src/shared/jsonFields.ts)。

默认只在 `raw.length >= 8192`、包含 `[` 且匹配 `/}\s*,\s*{/` 时尝试原生调用。这个条件用来筛选可能包含重复对象的数组，完整输入仍由解析器校验。设置 `KINDRA_JSON_FIELDS=typescript` 可禁用原生调用，`KINDRA_JSON_FIELDS=rust` 会跳过筛选并报告模块异常。

原文含孤立的 UTF-16 代理码元时，主进程直接使用 TypeScript。Rust 遇到无法解析的输入、非对象且非数组的根值、不支持的字段说明或含 `__proto__` 的 Schema 时返回 `{}`，调用方用 TypeScript 对完整输入重新推导。空字段列表和兼容回退有独立的返回格式。

## 从仓库根目录验证

```bash
cargo fmt --manifest-path rust/json-fields/Cargo.toml --check
cargo clippy --locked --manifest-path rust/json-fields/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path rust/json-fields/Cargo.toml
npm run test:json-fields -- --bench
npm run test:documentation
npm run test:dictionary-data
```

测试用合成数据比较字段、序列化后的 Schema、兼容回退和实际加载的原生模块。基准在独立的 Electron Node 进程中分别测量两种实现，覆盖不同长度的嵌套数组和单个宽对象。每项预热三次，报告随后十一次调用的中位时间，包含跨语言转换。峰值 RSS 是单个进程运行两项基准时的最高常驻内存。打包后可在目标系统执行 `npm run test:native-package`，验证实际应用中的字段提取和 OpenAPI 导出。

## rust-anything 对照

以下命令使用 rust-anything 5.3.1 和 Node.js 24。首次执行 `bridge` 生成独立的 Node-API 对照模块，已有目录时用 `rust-anything refresh .tmp/fields/proof` 更新。修改参考实现或样本后重新录制。

```bash
rust-anything bridge . src/main/docs/fieldProjection.ts --name json-fields --out .tmp/fields/proof --kind napi --end-state bindings
node scripts/fixtures/json-fields.cjs > .tmp/fields/inputs.jsonl
rust-anything record .tmp/fields/proof --sandbox --messages --inputs .tmp/fields/inputs.jsonl
node -e "require('node:fs').copyFileSync('rust/json-fields/src/port.rs', '.tmp/fields/proof/src/port.rs')"
rust-anything build .tmp/fields/proof
rust-anything diff .tmp/fields/proof --redact
rust-anything bench .tmp/fields/proof --explain
rust-anything gate .tmp/fields/proof
```

对照模块检查 [TypeScript 参考函数](../../src/main/docs/fieldProjection.ts) 和 [Rust 核心](src/port.rs) 的输出。实际应用通过 [src/lib.rs](src/lib.rs) 传输紧凑的 JSON 结果，评估应用内耗时请使用上面的 Electron 基准。
