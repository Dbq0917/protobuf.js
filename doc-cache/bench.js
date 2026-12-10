/* eslint-disable no-process-exit -- 压测脚本以退出码报告达标与否 */
"use strict";

/* 压测：二十万笔单据
 *  - get 单次延迟不许越过 3ms
 *  - 缓存占地不许超过「朴素 Map<单据号, 二进制>」基线的 1.3 倍
 * 跑法：node --expose-gc doc-cache/bench.js
 */

var DocCache = require("./index");

var N = 200000;
var SAMPLES = 20000;

// 确定性伪随机，白班夜班跑出来的账都一样
function mulberry32(seed) {
    return function () {
        seed |= 0; seed = seed + 0x6D2B79F5 | 0;
        var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

function makeDoc(rand, i) {
    var doc = {
        id: "D20261210-" + String(i).padStart(8, "0"),
        paid: -Math.floor(rand() * 100000),          // 负角是常态
        fee: Math.floor(rand() * 1000) - 500,
        memo: rand() < 0.5 ? "" : "批次" + Math.floor(rand() * 100)
    };
    if (rand() < 0.5) {
        var len = Math.floor(rand() * 8);
        var cells = new Array(len);
        for (var j = 0; j < len; ++j)
            if (rand() < 0.6)
                cells[j] = Math.floor(rand() * 2000) - 1000; // 其余留洞
        doc.cells = cells;
    }
    if (rand() < 0.3)
        doc.tags = [ "t" + Math.floor(rand() * 50) ];
    return doc;
}

function rss() {
    if (global.gc) global.gc();
    return process.memoryUsage().rss;
}

var i;
var rand = mulberry32(42);
var docs = new Array(N);
for (i = 0; i < N; ++i)
    docs[i] = makeDoc(rand, i);

// ---- 基线：朴素 Map<id, 原始编码字节>（模拟「现在」的缓存） ----
var protobuf = require("..");
var path = require("path");
var DocType = protobuf.loadSync(path.join(__dirname, "schema.proto")).lookupType("doccache.Doc");
var base = new Map();
var baseRss0 = rss();
for (i = 0; i < N; ++i) {
    var d = docs[i];
    var cells = [];
    if (d.cells)
        for (var j = 0; j < d.cells.length; ++j)
            if (j in d.cells)
                cells.push({ index: j, value: d.cells[j] });
    var buf = DocType.encode({
        id: d.id, paid: d.paid, fee: d.fee, memo: d.memo,
        tags: d.tags || [], cells: cells, cellsLen: d.cells ? d.cells.length : 0
    }).finish();
    base.set(d.id, Buffer.from(buf));
}
var baseRss = rss() - baseRss0;
base = null;

// ---- DocCache ----
var c = new DocCache();
var cacheRss0 = rss();
var t0 = process.hrtime.bigint();
for (i = 0; i < N; ++i)
    c.put(docs[i]);
var putMs = Number(process.hrtime.bigint() - t0) / 1e6;
var cacheRss = rss() - cacheRss0;

// ---- get 延迟 ----
var lat = new Float64Array(SAMPLES);
for (i = 0; i < SAMPLES; ++i) {
    var id = docs[Math.floor(rand() * N)].id;
    var s = process.hrtime.bigint();
    c.get(id);
    lat[i] = Number(process.hrtime.bigint() - s) / 1e6;
}
lat.sort();
var sum = 0;
for (i = 0; i < SAMPLES; ++i) sum += lat[i];

var ratio = cacheRss / baseRss;
console.log("单据数:            " + N);
console.log("put 总耗时:        " + putMs.toFixed(0) + " ms (" + (putMs / N * 1000).toFixed(2) + " µs/笔)");
console.log("get 延迟 avg:      " + (sum / SAMPLES).toFixed(4) + " ms");
console.log("get 延迟 p99:      " + lat[Math.floor(SAMPLES * 0.99)].toFixed(4) + " ms");
console.log("get 延迟 max:      " + lat[SAMPLES - 1].toFixed(4) + " ms");
console.log("缓存载荷字节:      " + (c.bytes / 1048576).toFixed(1) + " MiB");
console.log("基线驻留内存:      " + (baseRss / 1048576).toFixed(1) + " MiB");
console.log("缓存驻留内存:      " + (cacheRss / 1048576).toFixed(1) + " MiB");
console.log("内存比(缓存/基线): " + ratio.toFixed(2));

var fail = 0;
if (lat[Math.floor(SAMPLES * 0.99)] >= 3) { console.error("FAIL: get p99 越过 3ms"); fail = 1; }
if (lat[SAMPLES - 1] >= 3) { console.error("FAIL: get max 越过 3ms"); fail = 1; }
if (ratio > 1.3) { console.error("FAIL: 内存超过基线 1.3 倍"); fail = 1; }
if (!fail) console.log("全部达标 ✔");
process.exit(fail);
