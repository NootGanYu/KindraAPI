# MQTT 单连接消息读取和导出

## 历史读取

主进程根据项目和连接的本地索引确定分片，固定文件句柄和当时的长度。默认仅在候选分片合计达到 1 MiB 时启用原生读取。可用 `KINDRA_MQTT_READ=typescript` 或 `KINDRA_MQTT_READ=rust` 对照两个实现。原生模块缺失时，默认模式自动回退，显式 Rust 模式报错。

`src/history.rs` 按读取方向逐行筛选。最近列表从后向前查找，返回前恢复原顺序。游标从前向后找出最早一页。详情只查包含目标序号的首个分片。每次查询只跨一次 Node-API 边界，找到足够记录后停止。返回命中行的原始 JSON，由 V8 解码，沿用原来的 UTF-16 预览截断规则。

不支持的查询参数会直接交给 TypeScript。遇到截断行、孤立代理项等 Rust 无法解析的内容时，保留前面已完成分片的结果，把当前分片和后续分片的原始快照交给 TypeScript 继续筛选。兼容路径可能占用与剩余分片总量相近的额外内存。

## 消息导出

`src/lib.rs` 通过 napi-rs 分两步导出。准备阶段先在主进程固定分片句柄和字节上限，后台读取后释放句柄。保存阶段在目标目录写临时文件，写入成功后原子替换目标文件。取消保存会释放快照。导出仍需在内存中保留这一批记录，以便按 `seq` 稳定排序。

`src/port.rs` 处理 JSONL 解析、排序、CSV 转义和 JSONL 序列化。遇到不完整的行、非标准字段、超出 JavaScript 安全范围的数值或需要 JavaScript 键排序的对象时，绑定将原快照交给 TypeScript。

缺失或无读取权限的分片会跳过。索引只允许指向连接目录内的普通 `shard-数字.jsonl` 文件。若打开文件时耗尽句柄、已打开的分片在读取完成前被截短，或写入目标失败，导出会报错并保留原目标文件。

## 从仓库根目录验证

`npm run test:mqtt-history` 在隔离的 Electron 实例中检查两种模式、分页、过滤、轮转和异常回退。`--bench` 使用合成分片，每种查询预热三次，取随后十一次调用的中位数。总耗时包含打开文件、读取、跨语言传输和生成结果。`before yield` 只记录主进程首次让出执行权前的同步耗时。

`npm run test:mqtt-export` 使用真实的 Electron IPC 和临时数据目录，覆盖写入、取消、轮转、异常和兼容回退。加上 `-- --bench` 会按格式分别对照两个实现。每种组合预热一次，取后续七次从准备快照到写完文件的中位耗时，排除用户选择文件的时间，并比较完整文件的字节。

```bash
cargo fmt --manifest-path rust/mqtt-export/Cargo.toml --check
cargo clippy --locked --manifest-path rust/mqtt-export/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path rust/mqtt-export/Cargo.toml
npm run test:mqtt-history -- --bench
npm run test:mqtt-export -- --bench
```

## rust-anything 对照

以下命令使用 rust-anything 5.3.1 和 Node.js 24，在临时目录生成独立的 Node-API 对照模块。首次运行先执行 `bridge`，已有对应目录时用 `rust-anything refresh` 加目录名更新生成代码。修改参考实现或输入后重新录制。

### 读取

`selectMessageLines` 是单分片的 TypeScript 对照函数，复用应用的查询条件。这个测试会将分片文本传入 Rust，短输入的传输开销可能超过筛选时间。实际应用传入文件路径，一次调用处理整页，性能以 Electron 的查询测试为准。

```bash
rust-anything bridge . src/main/mqtt/historyQuery.ts --name mqtt-history --out .tmp/history-proof --kind napi --end-state bindings
node scripts/fixtures/mqtt-history.cjs > .tmp/history-inputs.jsonl
rust-anything record .tmp/history-proof --sandbox --messages --inputs .tmp/history-inputs.jsonl
node -e "require('node:fs').copyFileSync('rust/mqtt-export/src/history.rs', '.tmp/history-proof/src/port.rs')"
rust-anything build .tmp/history-proof
rust-anything diff .tmp/history-proof --redact
rust-anything bench .tmp/history-proof --explain
rust-anything gate .tmp/history-proof
```

### 导出

```bash
rust-anything bridge . src/main/mqtt/messageBatch.ts --name mqtt-export --out .tmp/mqtt-proof --kind napi --end-state bindings
rust-anything record .tmp/mqtt-proof --sandbox --messages --inputs scripts/fixtures/mqtt-export.jsonl
node -e "require('node:fs').copyFileSync('rust/mqtt-export/src/port.rs', '.tmp/mqtt-proof/src/port.rs')"
rust-anything build .tmp/mqtt-proof
rust-anything diff .tmp/mqtt-proof --redact
rust-anything bench .tmp/mqtt-proof --explain
rust-anything gate .tmp/mqtt-proof
```

对照模块调用内存中的 `encode_message_batch`，用于检查格式转换。实际打包使用 `src/lib.rs` 的异步文件接口。独立对照不包含 Electron、文件系统和旧数据的 JavaScript 回退，因此还要运行上面的 IPC 测试和打包后的 `npm run test:mqtt-package`。
