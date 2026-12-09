var tape = require("tape");

var protobuf = require("..");

var proto = "syntax = \"proto3\";\
message Contact {\
    oneof channel {\
        string phone = 1;\
        string email = 2;\
    }\
}\
message Inner {\
    oneof channel {\
        string phone = 1;\
        string email = 2;\
    }\
}\
message Outer {\
    Inner inner = 1;\
}\
message WithOptional {\
    optional string note = 1;\
    oneof channel {\
        string phone = 10;\
        string email = 11;\
    }\
}";

tape.test("strict oneof enforcement", function(test) {
    var root = protobuf.parse(proto).root;
    var Contact = root.lookup("Contact");
    var Inner = root.lookup("Inner");
    var Outer = root.lookup("Outer");
    var WithOptional = root.lookup("WithOptional");

    var Reader = protobuf.Reader,
        Writer = protobuf.Writer,
        util = protobuf.util;

    // A record carrying both members, built while the library is permissive.
    var legacyWriter = Writer.create();
    legacyWriter.enforceOneof = false;
    var legacy = Contact.encode({ phone: "138", email: "a@b.com" }, legacyWriter).finish();

    test.test("permissive by default", function(st) {
        st.doesNotThrow(function() {
            st.same(Contact.decode(legacy), { email: "a@b.com" }, "decode keeps the last value");
        }, "legacy records stay readable");
        st.same(Contact.fromObject({ phone: "138", email: "a@b.com" }),
            { phone: "138", email: "a@b.com" }, "fromObject keeps both members");
        st.equal(Contact.verify({ phone: "138", email: "a@b.com" }),
            "channel: multiple values", "verify still reports the conflict");
        st.end();
    });

    test.test("strict mode rejects conflicts on every path", function(st) {
        Reader.enforceOneof = true;
        Writer.enforceOneof = true;
        util.enforceOneof = true;

        st.throws(function() { Contact.decode(legacy); },
            /channel: multiple values/, "decode identifies the offending oneof");
        st.throws(function() { Contact.fromObject({ phone: "138", email: "a@b.com" }); },
            /channel: multiple values/, "fromObject identifies the offending oneof");
        st.throws(function() { Contact.encode({ phone: "138", email: "a@b.com" }); },
            /channel: multiple values/, "encode refuses to serialize both members");

        // Nested conflicts surface through the outer decode as well.
        var innerConflict = Inner.encode({ phone: "138", email: "a@b.com" },
            (function() { var w = Writer.create(); w.enforceOneof = false; return w; }())).finish();
        var outerWriter = Writer.create();
        outerWriter.uint32((1 << 3 | 2) >>> 0).fork().raw(innerConflict).ldelim();
        st.throws(function() { Outer.decode(outerWriter.finish()); },
            /channel: multiple values/, "nested conflicts are rejected");

        st.end();
    });

    test.test("strict mode never rejects a single member", function(st) {
        st.doesNotThrow(function() {
            st.same(Contact.fromObject({ email: "a@b.com" }), { email: "a@b.com" }, "email only");
            st.same(Contact.fromObject({ phone: "138" }), { phone: "138" }, "phone only");
            var single = Contact.encode({ email: "a@b.com" }).finish();
            st.same(Contact.decode(single), { email: "a@b.com" }, "single-member wire decodes");
        }, "valid records pass untouched");

        // Re-reading the same oneof field is legal; the last value wins.
        var duplicate = Writer.create()
            .uint32((1 << 3 | 2) >>> 0).string("first")
            .uint32((1 << 3 | 2) >>> 0).string("second")
            .finish();
        st.doesNotThrow(function() {
            st.same(Contact.decode(duplicate), { phone: "second" }, "same field repeated is allowed");
        });

        st.doesNotThrow(function() {
            st.same(WithOptional.fromObject({ note: "hi", phone: "138" }),
                { note: "hi", phone: "138" }, "proto3 optional coexists with a oneof member");
        }, "synthetic optional oneofs are not treated as conflicts");

        st.end();
    });

    test.test("per-instance switches override the global default", function(st) {
        var permissiveReader = Reader.create(legacy);
        permissiveReader.enforceOneof = false;
        st.doesNotThrow(function() {
            st.same(Contact.decode(permissiveReader), { email: "a@b.com" },
                "opt out per reader for legacy data");
        });
        st.end();
    });

    test.test("cleanup", function(st) {
        Reader.enforceOneof = false;
        Writer.enforceOneof = false;
        util.enforceOneof = false;
        st.end();
    });

    test.end();
});
