"use strict";

/**
 * 单据缓存：键是单据号，值是 protobuf 编码的二进制。
 *
 * 设计约束（对应清分对账踩过的坑）：
 *  - 塞什么捞什么：金额一律 sint64，负角不会变正角；
 *    写入前校验安全整数，存不下的数当场报错，不悄悄变形。
 *  - 空栏留名：get 一律走 fromWire 手工组装，八个栏名永远在，
 *    下游拿「栏在不在」当判据不会误判。
 *  - 稀疏列表：掏空的格不落库（只写有值的 Cell），原长单独存，
 *    捞回来洞还是洞、长度还对齐。
 *  - 日夜一致：64 位整数统一 toNumber() 成 JS number，
 *    不随运行环境装没装 long 库而变；同一单据编码字节确定。
 *  - 不许串门：入库缓冲是独立精确尺寸的拷贝（allocUnsafeSlow，不进
 *    Buffer 池）；出库的 attachment 是拷贝，不是缓存源缓冲的视图，
 *    调用方怎么改都碰不到缓存里的字节。
 */

var path = require("path");
var protobuf = require("..");

var DocType = protobuf
    .loadSync(path.join(__dirname, "schema.proto"))
    .lookupType("doccache.Doc");

var FIELD_NAMES = [ "id", "paid", "fee", "memo", "tags", "cells", "attachment" ];

function toInt64Number(value) {
    // Long / LongBits / number 统一归一成 number，日夜两拨人拿到的一样
    if (typeof value === "number")
        return value;
    return value.toNumber();
}

function checkAmount(name, value) {
    if (!Number.isSafeInteger(value))
        throw new TypeError(name + " 必须是安全整数（|值| <= 2^53-1），收到: " + value);
}

function toWire(doc) {
    if (!doc || typeof doc !== "object")
        throw new TypeError("单据必须是对象");
    if (typeof doc.id !== "string" || doc.id.length === 0)
        throw new TypeError("单据号 id 必须是非空字符串");

    var paid = doc.paid === undefined || doc.paid === null ? 0 : doc.paid;
    var fee  = doc.fee  === undefined || doc.fee  === null ? 0 : doc.fee;
    checkAmount("paid", paid);
    checkAmount("fee", fee);

    var cells = [];
    var cellsLen = 0;
    if (doc.cells !== undefined && doc.cells !== null) {
        if (!Array.isArray(doc.cells))
            throw new TypeError("cells 必须是数组");
        cellsLen = doc.cells.length;
        for (var i = 0; i < doc.cells.length; ++i) {
            if (!(i in doc.cells))
                continue; // 掏空的格：不落库，而不是写个空值
            var v = doc.cells[i];
            checkAmount("cells[" + i + "]", v);
            cells.push({ index: i, value: v });
        }
    }

    var tags = doc.tags === undefined || doc.tags === null ? [] : doc.tags;
    if (!Array.isArray(tags))
        throw new TypeError("tags 必须是数组");

    return {
        id: doc.id,
        paid: paid,
        fee: fee,
        memo: doc.memo === undefined || doc.memo === null ? "" : String(doc.memo),
        tags: tags.map(String),
        cells: cells,
        cellsLen: cellsLen,
        attachment: doc.attachment === undefined || doc.attachment === null
            ? null
            : doc.attachment
    };
}

function fromWire(msg) {
    // 稀疏列表：按原长开数组，只填有值的格，洞还是洞
    var cells = new Array(msg.cellsLen);
    for (var i = 0; i < msg.cells.length; ++i)
        cells[msg.cells[i].index] = toInt64Number(msg.cells[i].value);

    return {
        id: msg.id,
        paid: toInt64Number(msg.paid),
        fee: toInt64Number(msg.fee),
        memo: msg.memo,
        tags: msg.tags.slice(),
        cells: cells,
        // BufferReader 解出来的 bytes 是缓存源缓冲的视图，必须拷贝，
        // 否则调用方改一个字节就把缓存里的账改了
        attachment: msg.attachment && msg.attachment.length
            ? Buffer.from(msg.attachment)
            : Buffer.alloc(0)
    };
}

function DocCache() {
    this._map = new Map();
    this._bytes = 0;
}

Object.defineProperty(DocCache.prototype, "size", {
    get: function () { return this._map.size; }
});

Object.defineProperty(DocCache.prototype, "bytes", {
    get: function () { return this._bytes; }
});

/**
 * 压一笔单子进缓存。同单据号覆盖。
 * @param {object} doc 单据（id 必填）
 * @returns {number} 入库字节数
 */
DocCache.prototype.put = function put(doc) {
    var wire = toWire(doc);
    var encoded = DocType.encode(wire).finish();
    // 拷一份独立、精确尺寸、不进 Buffer 池的缓冲：
    // finish() 在 Node 下返回的是池化分配的小块切片，直接存会把整块
    // 池内存钉住，也让「这段字节归谁」变得说不清
    var stored = Buffer.allocUnsafeSlow(encoded.length);
    stored.set(encoded);
    var old = this._map.get(wire.id);
    if (old)
        this._bytes -= old.length;
    this._map.set(wire.id, stored);
    this._bytes += stored.length;
    return stored.length;
};

/**
 * 按单据号捞一笔。每次调用都重新解码、返回全新对象，
 * 改返回值不影响缓存，也不影响下一次 get。
 * @param {string} id 单据号
 * @returns {object|undefined} 单据，或 undefined（不存在）
 */
DocCache.prototype.get = function get(id) {
    var stored = this._map.get(id);
    if (!stored)
        return undefined;
    return fromWire(DocType.decode(stored));
};

DocCache.prototype.has = function has(id) {
    return this._map.has(id);
};

DocCache.prototype.delete = function del(id) {
    var old = this._map.get(id);
    if (!old)
        return false;
    this._bytes -= old.length;
    return this._map.delete(id);
};

DocCache.prototype.clear = function clear() {
    this._map.clear();
    this._bytes = 0;
};

/** 栏名清单：get 返回的对象永远带齐这些栏。 */
DocCache.FIELD_NAMES = FIELD_NAMES;

module.exports = DocCache;
