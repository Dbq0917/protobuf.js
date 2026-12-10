# doc-cache — 单据缓存

键是单据号，值是 protobuf 编码的二进制。为清分对账场景设计，目标是
**塞什么捞什么**，宁可慢一点，账目不许对不上。

## 用法

```js
const DocCache = require("./doc-cache");

const cache = new DocCache();
cache.put({ id: "D20261210-00000001", paid: -35, cells: [7, , -3] });
cache.get("D20261210-00000001");
// => { id, paid: -35, fee: 0, memo: "", tags: [], cells: [7, <洞>, -3], attachment: <Buffer> }
```

金额单位是分，整数。`paid` / `fee` / `cells` 只接受安全整数
（|值| ≤ 2^53-1），存不下的数在 `put` 时当场抛错，不悄悄变形。

## 对账踩过的坑 → 这里的对策

| 症状 | 根因 | 对策 |
| --- | --- | --- |
| 负角捞出来成正角 | 无符号类型/浮点吃掉符号 | 金额一律 `sint64`（zigzag），写入前校验安全整数 |
| 空栏捞出来连栏名都没了 | `toObject` 默认丢默认值字段 | `get` 走手工组装，八个栏名永远在（`DocCache.FIELD_NAMES`） |
| 掏空的格化成空值、长度不齐 | repeated 是稠密的，洞被填 0 | 列表存成 `{index, value}` 格 + 原长 `cells_len`，洞不落库 |
| 白班夜班撞不上 | 64 位解码随 long 库有无变 Long/普通对象 | 统一 `toNumber()` 成 number；同一单据编码字节确定 |
| 缓存串门 | `finish()` 池化切片、`bytes` 解码成源缓冲视图 | 入库用 `allocUnsafeSlow` 独立拷贝；出库 `bytes` 一律拷贝 |

## 测试与压测

```sh
node doc-cache/test.js              # 正确性：往返、空栏、稀疏、日夜一致、隔离
node --expose-gc doc-cache/bench.js # 20 万笔：get p99 < 3ms，内存 ≤ 基线 1.3 倍
```

本机参考结果：get 平均 1.7µs、p99 约 8.5µs、最大约 1ms；
内存约为「朴素 Map<单据号, 二进制>」基线的 0.63 倍。
