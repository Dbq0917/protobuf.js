/* eslint-disable no-sparse-arrays -- 稀疏数组是本测试的主角，洞必须是真的洞 */
"use strict";

var test = require("tape");
var assert = require("assert");
var path = require("path");
var { execFileSync } = require("child_process");
var DocCache = require("./index");

// ---------- 塞什么捞什么 ----------

test("负角不许变正角", function (t) {
    var c = new DocCache();
    var cases = [ -1, -35, -700, -Number.MAX_SAFE_INTEGER, 0, 1, Number.MAX_SAFE_INTEGER ];
    cases.forEach(function (v, i) {
        c.put({ id: "NEG-" + i, paid: v, fee: -v });
    });
    cases.forEach(function (v, i) {
        var got = c.get("NEG-" + i);
        t.strictEqual(got.paid, v, "paid=" + v);
        t.ok(Object.is(got.fee, -v) || got.fee === -v, "fee=" + -v);
    });
    t.end();
});

test("非安全整数当场报错，不许悄悄变形", function (t) {
    var c = new DocCache();
    t.throws(function () { c.put({ id: "X", paid: 1.5 }); }, /安全整数/);
    t.throws(function () { c.put({ id: "X", paid: Number.MAX_SAFE_INTEGER + 1 }); }, /安全整数/);
    t.throws(function () { c.put({ id: "X", paid: NaN }); }, /安全整数/);
    t.end();
});

test("空着的栏不许连名都没了", function (t) {
    var c = new DocCache();
    c.put({ id: "EMPTY" }); // 只填单据号
    var got = c.get("EMPTY");
    DocCache.FIELD_NAMES.forEach(function (name) {
        t.ok(name in got, "栏 " + name + " 必须在");
    });
    t.strictEqual(got.paid, 0);
    t.strictEqual(got.memo, "");
    t.deepEqual(got.tags, []);
    t.deepEqual(got.cells, []);
    t.equal(got.attachment.length, 0);
    t.end();
});

test("掏空的格不许化成空值，长度必须对齐", function (t) {
    var c = new DocCache();
    var sparse = [ 7, , -3, , , 42 ]; // 三个洞
    c.put({ id: "SPARSE", cells: sparse });
    var got = c.get("SPARSE");
    t.equal(got.cells.length, 6, "长度对齐");
    t.strictEqual(got.cells[0], 7);
    t.strictEqual(got.cells[2], -3);
    t.strictEqual(got.cells[5], 42);
    t.notOk(1 in got.cells, "第 1 格还是洞");
    t.notOk(3 in got.cells, "第 3 格还是洞");
    t.notOk(4 in got.cells, "第 4 格还是洞");
    assert.deepStrictEqual(got.cells, sparse); // 严格到「洞 vs undefined」
    // 尾部带洞的长度也要保住
    var trailing = [ 1, , ];
    c.put({ id: "TRAIL", cells: trailing });
    t.equal(c.get("TRAIL").cells.length, 2, "尾部洞也算长度");
    t.end();
});

// ---------- 日夜一致 ----------

test("同一笔单子，编码字节确定，捞两次一模一样", function (t) {
    var doc = { id: "DET", paid: -35, fee: 12, memo: "夜", tags: [ "a", "b" ], cells: [ 1, , 2 ] };
    var a = new DocCache();
    var b = new DocCache();
    a.put(doc);
    b.put(doc);
    t.ok(a._map.get("DET").equals(b._map.get("DET")), "两个缓存编码出的字节完全相同");
    assert.deepStrictEqual(a.get("DET"), b.get("DET"));
    assert.deepStrictEqual(a.get("DET"), a.get("DET"), "重复 get 结果一致");
    t.end();
});

test("夜班（另一个进程）解同一批字节，结果必须撞上白班", function (t) {
    var c = new DocCache();
    var docs = [
        { id: "X1", paid: -35, fee: 7, memo: "白班", tags: [ "清分" ], cells: [ 3, , -9 ], attachment: Buffer.from([ 1, 2, 250 ]) },
        { id: "X2", paid: 0, cells: [] },
        { id: "X3", paid: -Number.MAX_SAFE_INTEGER, cells: [ , , 5 ] }
    ];
    docs.forEach(function (d) { c.put(d); });

    // 把缓存里的原始字节交给一个全新 node 进程（模拟夜班批量重来），
    // 它解出来的单据必须和白班 get 到的逐字段相等
    var payload = docs.map(function (d) {
        return { id: d.id, hex: c._map.get(d.id).toString("hex") };
    });
    var child = execFileSync(process.execPath, [ "-e", `
        const DocCache = require(${JSON.stringify(path.join(__dirname, "index.js"))});
        const protobuf = require(${JSON.stringify(path.join(__dirname, "..", "index.js"))});
        const payload = JSON.parse(require("fs").readFileSync(0, "utf8"));
        const DocType = protobuf.loadSync(${JSON.stringify(path.join(__dirname, "schema.proto"))}).lookupType("doccache.Doc");
        const c = new DocCache();
        for (const { id, hex } of payload) c._map.set(id, Buffer.from(hex, "hex"));
        const out = payload.map(({ id }) => c.get(id));
        process.stdout.write(JSON.stringify(out, (k, v) =>
            v && v.type === "Buffer" ? { __buf: v.data } : v));
    ` ], { input: JSON.stringify(payload), encoding: "utf8", maxBuffer: 1 << 28 });
    var nightSide = JSON.parse(child, function (k, v) {
        return v && v.__buf ? Buffer.from(v.__buf) : v;
    });
    // JSON 会把稀疏数组的洞变成 null，比的时候按栏逐个撞
    docs.forEach(function (d, i) {
        var day = c.get(d.id);
        var night = nightSide[i];
        t.strictEqual(night.paid, day.paid, d.id + " paid 日夜一致");
        t.strictEqual(night.fee, day.fee, d.id + " fee 日夜一致");
        t.strictEqual(night.memo, day.memo, d.id + " memo 日夜一致");
        t.deepEqual(night.tags, day.tags, d.id + " tags 日夜一致");
        t.equal(night.cells.length, day.cells.length, d.id + " cells 长度日夜一致");
        for (var j = 0; j < day.cells.length; ++j)
            if (j in day.cells)
                t.strictEqual(night.cells[j], day.cells[j], d.id + " cells[" + j + "] 日夜一致");
            else
                t.ok(night.cells[j] === null || night.cells[j] === undefined, d.id + " cells[" + j + "] 夜里也是空的");
        t.ok(Buffer.compare(night.attachment, day.attachment) === 0, d.id + " attachment 日夜一致");
    });
    t.end();
});

// ---------- 不许串门 ----------

test("改 get 的返回值，碰不到缓存里的账", function (t) {
    var c = new DocCache();
    c.put({ id: "VICTIM", paid: -35, tags: [ "a" ], cells: [ 1, , 2 ], attachment: Buffer.from([ 9, 9, 9 ]) });
    var got = c.get("VICTIM");
    got.paid = 999999;
    got.memo = "篡改";
    got.tags.push("x");
    got.cells[0] = 0;
    got.attachment[0] = 0; // 关键：attachment 若是视图，这一下就把缓存改了
    var again = c.get("VICTIM");
    t.strictEqual(again.paid, -35);
    t.strictEqual(again.memo, "");
    t.deepEqual(again.tags, [ "a" ]);
    t.strictEqual(again.cells[0], 1);
    t.deepEqual(Array.from(again.attachment), [ 9, 9, 9 ], "缓存里的字节没被动");
    t.end();
});

test("put 之后调用方改自己的缓冲，碰不到缓存", function (t) {
    var c = new DocCache();
    var att = Buffer.from([ 1, 2, 3 ]);
    c.put({ id: "EXT", attachment: att });
    att[0] = 77;
    t.deepEqual(Array.from(c.get("EXT").attachment), [ 1, 2, 3 ]);
    t.end();
});

test("一笔单子读不到别人的账", function (t) {
    var c = new DocCache();
    var before = [];
    for (var i = 0; i < 200; ++i) {
        c.put({ id: "ISO-" + i, paid: -(i + 1), memo: "memo-" + i, cells: [ i, , -i ] });
        before.push(c._map.get("ISO-" + i).toString("hex"));
    }
    // 再压一批（触发新的编码/内存分配），老单据的字节一个比特都不许动
    for (var j = 0; j < 200; ++j)
        c.put({ id: "NEW-" + j, paid: j, memo: "other-" + j });
    for (var k = 0; k < 200; ++k) {
        t.equal(c._map.get("ISO-" + k).toString("hex"), before[k], k === 0 ? "老单据字节未变" : undefined);
        var got = c.get("ISO-" + k);
        t.strictEqual(got.paid, -(k + 1), k === 0 ? "老单据数值未变" : undefined);
        t.strictEqual(got.memo, "memo-" + k, k === 0 ? "老单据备注未变" : undefined);
    }
    t.end();
});

test("覆盖同一单据号，旧账彻底换掉", function (t) {
    var c = new DocCache();
    c.put({ id: "OVR", paid: -10, memo: "旧" });
    c.put({ id: "OVR", paid: 20, memo: "新" });
    var got = c.get("OVR");
    t.strictEqual(got.paid, 20);
    t.strictEqual(got.memo, "新");
    t.equal(c.size, 1);
    t.end();
});

test("get 不存在的单据号返回 undefined", function (t) {
    var c = new DocCache();
    t.strictEqual(c.get("NOPE"), undefined);
    t.end();
});
