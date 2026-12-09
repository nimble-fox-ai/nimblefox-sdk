// Tests: json forms.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class JsonFormsTests
    {
        const string Vectors = "payload.jsonl";

        public static IEnumerable<object[]> FrameIds => Oracles.Ids(Vectors, "jsonFrame");

        public static IEnumerable<object[]> EncodedSnapshotIds => Oracles.Ops(Vectors, "encodeJsonSnapshot")
            .Where(v => v.GetProperty("expect").Has("hex")).Select(v => new object[] { v.GetProperty("id").GetString() });

        public static IEnumerable<object[]> EncodedEventIds => Oracles.Ops(Vectors, "encodeJsonEvent")
            .Where(v => v.GetProperty("expect").Has("hex")).Select(v => new object[] { v.GetProperty("id").GetString() });

        [Fact(DisplayName = "payload.jsonl has JSON lines (the oracle this file runs)")]
        public void VectorsArePresent()
        {
            Assert.True(FrameIds.Count() >= 80, "jsonFrame lines: " + FrameIds.Count());
            Assert.True(EncodedSnapshotIds.Count() >= 7, "encodeJsonSnapshot lines with bytes: " + EncodedSnapshotIds.Count());
            Assert.True(EncodedEventIds.Count() >= 6, "encodeJsonEvent lines with bytes: " + EncodedEventIds.Count());
        }

        // ---- the vectors ------------------------------------------------------------------------------------------

        [Theory(DisplayName =", (C#): a jsonFrame vector: DecodeFrame's header (the json flag), then DecodeFramePayload")]
        [MemberData(nameof(FrameIds))]
        public void JsonFrame(string id)
        {
            var v = Oracles.ById(Vectors, id);
            var direction = v.GetProperty("direction").GetString() == "up" ? NetDirection.Up : NetDirection.Down;
            var expect = v.GetProperty("expect");
            var f = NetProtocol.DecodeFrame(Oracles.FromHex(v.GetProperty("hex").GetString()), direction);
            if (expect.Has("frame"))
            {
                Assert.False(f.Ok, id + ": the header is refused");
                Assert.Equal(expect.GetProperty("frame").GetProperty("code").GetString(), f.Code);
                return;
            }
            Assert.True(f.Ok, id + ": the header decodes (" + f.Code + ")");
            AssertHeader(expect.GetProperty("header"), f.Value, direction, id);
            var r = NetPayload.DecodeFramePayload(SchemaOf(v), f.Value, direction);
            AssertPayload(expect.GetProperty("payload"), r, id);
        }

        [Theory(DisplayName = "an encodeJsonSnapshot vector's bytes, in a kind 4 json frame, decode to the snapshot it encoded")]
        [MemberData(nameof(EncodedSnapshotIds))]
        public void EncodedSnapshotDecodes(string id)
        {
            var v = Oracles.ById(Vectors, id);
            var payload = Oracles.FromHex(v.GetProperty("expect").GetProperty("hex").GetString());
            var r = NetPayload.DecodeFramePayload(null, JsonSnapshotFrame(payload), NetDirection.Down);
            Assert.True(r.Ok, id + ": " + r.Code);
            var snap = Assert.IsType<NetJsonSnapshot>(r.Value);
            var want = v.GetProperty("snapshot");
            Assert.Equal(want.GetProperty("tick").GetUInt32(), snap.Tick);
            Assert.Equal(0u, snap.BaseTick);
            Assert.Equal(want.GetProperty("ackSeq").GetUInt32(), snap.AckSeq);
            Assert.Equal(want.GetProperty("serverTimeMs").GetDouble(), snap.ServerTimeMs);
            AssertJson(want.GetProperty("state"), snap.State, id + " state");
            Assert.True(want.Has("private") == snap.HasPrivate, id + ": private present");
            if (want.Has("private")) AssertJson(want.GetProperty("private"), snap.Private, id + " private");
            else Assert.Null(snap.Private);
        }

        [Theory(DisplayName = "an encodeJsonEvent vector's bytes, in a kind 2 json frame, decode to the event it encoded")]
        [MemberData(nameof(EncodedEventIds))]
        public void EncodedEventDecodes(string id)
        {
            var v = Oracles.ById(Vectors, id);
            var payload = Oracles.FromHex(v.GetProperty("expect").GetProperty("hex").GetString());
            var r = NetPayload.DecodeFramePayload(null, JsonEventFrame(payload, 1), NetDirection.Down);
            Assert.True(r.Ok, id + ": " + r.Code);
            var ev = Assert.IsType<NetJsonEvent>(r.Value);
            Assert.Equal(v.GetProperty("event").GetString(), ev.Event);
            AssertJson(v.GetProperty("data"), ev.Data, id + " data");
        }

        [Fact(DisplayName = "EncodeFrame writes the json flag (0x08) on down kinds 2 and 4 and throws for it going up or on down kinds 1, 3 and 5")]
        public void EncodeFrameJsonFlag()
        {
            var snapshot = new NetFrame { Kind = 4, LatestWins = true, Json = true, Channel = 1, Seq = 0, From = 0xFFFF, Payload = new byte[] { 1 } };
            Assert.Equal(0x0a, NetProtocol.EncodeFrame(snapshot, NetDirection.Down)[1]);
            var ev = new NetFrame { Kind = 2, Reliable = true, Json = true, Channel = 2, Seq = 1, From = 0xFFFF, Payload = new byte[] { 1 } };
            Assert.Equal(0x09, NetProtocol.EncodeFrame(ev, NetDirection.Down)[1]);
            var plain = new NetFrame { Kind = 2, Reliable = true, Channel = 2, Seq = 1, From = 0xFFFF, Payload = new byte[] { 1 } };
            Assert.Equal(0x01, NetProtocol.EncodeFrame(plain, NetDirection.Down)[1]);
            Assert.False(NetProtocol.DecodeFrame(NetProtocol.EncodeFrame(plain, NetDirection.Down), NetDirection.Down).Value.Json);
            foreach (var kind in new[] { 1, 3, 5 })
            {
                var f = new NetFrame { Kind = kind, Json = true, LatestWins = kind == 3, Channel = 1, Seq = 0, From = 0xFFFF, Payload = new byte[] { 1 } };
                Assert.ThrowsAny<ArgumentException>(() => NetProtocol.EncodeFrame(f, NetDirection.Down));
            }
            var up = new NetFrame { Kind = 1, Json = true, Reliable = true, Channel = 0, Seq = 1, Payload = new byte[] { 1 } };
            Assert.ThrowsAny<ArgumentException>(() => NetProtocol.EncodeFrame(up, NetDirection.Up));
        }

        // ---- depth bombs (: "A depth bomb (64 KiB of `[`) is refused fast and never overflows a stack") ---------

        /// <summary>Runs <paramref name="decode"/> on a thread with a 256 KiB stack (WebGL's is small), warm then timed.</summary>
        static (NetResult<object> result, long ms) OnSmallStack(Func<NetResult<object>> decode)
        {
            NetResult<object> result = default;
            long ms = -1;
            Exception error = null;
            var thread = new Thread(() =>
            {
                try
                {
                    decode();
                    var watch = Stopwatch.StartNew();
                    result = decode();
                    ms = watch.ElapsedMilliseconds;
                }
                catch (Exception e) { error = e; }
            }, 256 * 1024);
            thread.Start();
            Assert.True(thread.Join(TimeSpan.FromSeconds(30)), "the decode finished");
            Assert.Null(error);
            return (result, ms);
        }

        static byte[] Repeat(string s, int times) => Encoding.ASCII.GetBytes(string.Concat(Enumerable.Repeat(s, times)));

        /// <summary>The control for every bomb: the same frame shape with a shallow body decodes, so a refusal is the depth's.</summary>
        static void ShallowDecodes(bool compressed = false)
        {
            var snapshot = JsonSnapshotPayload(Encoding.ASCII.GetBytes("[[1],{\"a\":[2]}]"), Encoding.ASCII.GetBytes("[]"));
            var frame = JsonSnapshotFrame(compressed ? Deflate(snapshot) : snapshot);
            frame.Compressed = compressed;
            Assert.True(NetPayload.DecodeFramePayload(null, frame, NetDirection.Down).Ok, "control: a shallow JSON snapshot decodes");
            var ev = Concat(new byte[] { 4 }, Encoding.ASCII.GetBytes("boom"), Encoding.ASCII.GetBytes("[[1]]"));
            Assert.True(NetPayload.DecodeFramePayload(null, JsonEventFrame(ev, 1), NetDirection.Down).Ok, "control: a shallow JSON event decodes");
        }

        public static IEnumerable<object[]> Bombs => new[]
        {
            new object[] { "65,000 × [ as the state", JsonSnapshotPayload(Repeat("[", 65000), null) },
            new object[] { "13,000 × {\"a\": as the state", JsonSnapshotPayload(Repeat("{\"a\":", 13000), null) },
            new object[] { "a balanced depth 30,000 state", JsonSnapshotPayload(Concat(Repeat("[", 30000), Repeat("]", 30000)), null) },
            new object[] { "a valid state, 65,000 × [ as private", JsonSnapshotPayload(Repeat("1", 1), Repeat("[", 65000)) },
        };

        [Theory(DisplayName = "(depth bomb): a JSON snapshot bomb is BAD_REQUEST in < 500 ms on a 256 KiB stack")]
        [MemberData(nameof(Bombs))]
        public void SnapshotDepthBomb(string what, byte[] payload)
        {
            Assert.True(payload.Length <= 65526, what + " fits the JSON cap");
            ShallowDecodes();
            var (r, ms) = OnSmallStack(() => NetPayload.DecodeFramePayload(null, JsonSnapshotFrame(payload), NetDirection.Down));
            Assert.False(r.Ok, what);
            Assert.Equal("BAD_REQUEST", r.Code);
            Assert.True(ms < 500, what + ": " + ms + " ms");
        }

        [Fact(DisplayName = "(depth bomb): a JSON event bomb is BAD_REQUEST in < 500 ms on a 256 KiB stack, also through the receiver")]
        public void EventDepthBomb()
        {
            ShallowDecodes();
            var payload = Concat(new byte[] { 4 }, Encoding.ASCII.GetBytes("boom"), Repeat("[", 65000));
            var (r, ms) = OnSmallStack(() => NetPayload.DecodeFramePayload(null, JsonEventFrame(payload, 1), NetDirection.Down));
            Assert.False(r.Ok);
            Assert.Equal("BAD_REQUEST", r.Code);
            Assert.True(ms < 500, ms + " ms");
            var rx = new NetPayloadReceiver(null);
            var (viaReceiver, _) = OnSmallStack(() => rx.Receive(JsonEventFrame(payload, 1)));
            Assert.Equal("BAD_REQUEST", viaReceiver.Code);
            Assert.Empty(rx.Acks);
        }

        [Fact(DisplayName = "(depth bomb): a compressed bomb that inflates to exactly 65,526 bytes of [ is BAD_REQUEST (depth), not TOO_LARGE, on a 256 KiB stack")]
        public void CompressedDepthBomb()
        {
            ShallowDecodes(compressed: true);
            var payload = JsonSnapshotPayload(Repeat("[", 65526 - 24), null);
            Assert.Equal(65526, payload.Length);
            var frame = JsonSnapshotFrame(Deflate(payload));
            frame.Compressed = true;
            var (r, ms) = OnSmallStack(() => NetPayload.DecodeFramePayload(null, frame, NetDirection.Down));
            Assert.Equal("BAD_REQUEST", r.Code);
            Assert.True(ms < 500, ms + " ms");
            var over = JsonSnapshotFrame(Deflate(JsonSnapshotPayload(Repeat("[", 65527 - 24), null)));
            over.Compressed = true;
            Assert.Equal("TOO_LARGE", NetPayload.DecodeFramePayload(null, over, NetDirection.Down).Code);
        }

        [Fact(DisplayName = "depth 64 decodes and depth 65 is refused, on a 256 KiB stack, in state, private and event data")]
        public void DepthLimit()
        {
            var at64 = Concat(Repeat("[", 64), Repeat("]", 64));
            var at65 = Concat(Repeat("[", 65), Repeat("]", 65));
            Assert.True(OnSmallStack(() => NetPayload.DecodeFramePayload(null, JsonSnapshotFrame(JsonSnapshotPayload(at64, at64)), NetDirection.Down)).result.Ok);
            Assert.Equal("BAD_REQUEST", OnSmallStack(() => NetPayload.DecodeFramePayload(null, JsonSnapshotFrame(JsonSnapshotPayload(at65, null)), NetDirection.Down)).result.Code);
            Assert.Equal("BAD_REQUEST", OnSmallStack(() => NetPayload.DecodeFramePayload(null, JsonSnapshotFrame(JsonSnapshotPayload(at64, at65)), NetDirection.Down)).result.Code);
            var ev = Concat(new byte[] { 1 }, Encoding.ASCII.GetBytes("e"));
            Assert.True(OnSmallStack(() => NetPayload.DecodeFramePayload(null, JsonEventFrame(Concat(ev, at64), 1), NetDirection.Down)).result.Ok);
            Assert.Equal("BAD_REQUEST", OnSmallStack(() => NetPayload.DecodeFramePayload(null, JsonEventFrame(Concat(ev, at65), 1), NetDirection.Down)).result.Code);
        }

        // ---- the receiver -----------------------------------------------------------------------------------------

        static NetFrame VectorFrame(string id) =>
            NetProtocol.DecodeFrame(Oracles.FromHex(Oracles.ById(Vectors, id).GetProperty("hex").GetString()), NetDirection.Down).Value;

        [Fact(DisplayName = "NetPayloadReceiver(null) (a room without a schema) delivers JSON snapshots and events and acks them on channels 1 and 2")]
        public void ReceiverWithoutSchema()
        {
            var rx = new NetPayloadReceiver(null);
            var snap = Assert.IsType<NetJsonSnapshot>(Ok(rx.Receive(VectorFrame("PAY-0184"))));
            Assert.Equal(12u, snap.Tick);
            Assert.Equal(new[] { (1, 12u) }, rx.Acks.Select(a => (a.Channel, a.UpToSeq)));
            Assert.IsType<NetJsonSnapshot>(Ok(rx.Receive(VectorFrame("PAY-0185"))));
            Assert.Equal(new[] { (1, 12u) }, rx.Acks.Select(a => (a.Channel, a.UpToSeq))); // tick 1 arrived later: no step back
            var ev = Assert.IsType<NetJsonEvent>(Ok(rx.Receive(VectorFrame("PAY-0193"))));
            Assert.Equal("chat", ev.Event);
            Assert.Equal(new[] { (1, 12u), (2, 1u) }, rx.Acks.Select(a => (a.Channel, a.UpToSeq)));
            Assert.IsType<NetJsonEvent>(Ok(rx.Receive(VectorFrame("PAY-0194")))); // compressed, seq 2
            Assert.Equal(new[] { (1, 12u), (2, 2u) }, rx.Acks.Select(a => (a.Channel, a.UpToSeq)));
            Assert.Equal("BAD_REQUEST", rx.Receive(VectorFrame("PAY-0209")).Code); // a binary snapshot needs a schema
            Assert.Equal("BAD_REQUEST", rx.Receive(VectorFrame("PAY-0210")).Code);
            Assert.Equal(new[] { (1, 12u), (2, 2u) }, rx.Acks.Select(a => (a.Channel, a.UpToSeq)));
            rx.Reset();
            Assert.Empty(rx.Acks);
        }

        [Fact(DisplayName = "a receiver with a schema delivers a JSON event the schema doesn't declare and refuses a JSON snapshot")]
        public void ReceiverWithSchema()
        {
            var rx = new NetPayloadReceiver(SchemaByName("snap"));
            var ev = Assert.IsType<NetJsonEvent>(Ok(rx.Receive(VectorFrame("PAY-0195"))));
            Assert.Equal("chat", ev.Event);
            Assert.Equal("BAD_REQUEST", rx.Receive(VectorFrame("PAY-0205")).Code);
            Assert.Equal("BAD_REQUEST", rx.Receive(VectorFrame("PAY-0207")).Code); // a declared event in JSON
            Assert.Equal(new[] { (2, 3u) }, rx.Acks.Select(a => (a.Channel, a.UpToSeq))); // PAY-0195 is seq 3
        }

        [Fact(DisplayName =", rule: JSON values Receive returns are read-only at every depth (state, private, event data)")]
        public void ReceivedJsonIsReadOnly()
        {
            var rx = new NetPayloadReceiver(null);
            var snap = Assert.IsType<NetJsonSnapshot>(Ok(rx.Receive(VectorFrame("PAY-0184")))); // {"round":2,"board":[[0,1],[1,0]]} + {"hand":[…]}
            int containers = ReadOnlyCheck.AssertDeep(snap.State, "state") + ReadOnlyCheck.AssertDeep(snap.Private, "private");
            Assert.True(containers >= 6, "walked " + containers + " containers");
            var ev = Assert.IsType<NetJsonEvent>(Ok(rx.Receive(VectorFrame("PAY-0193"))));
            Assert.True(ReadOnlyCheck.AssertDeep(ev.Data, "data") >= 1);
            var top = Assert.IsAssignableFrom<IDictionary<string, object>>(snap.State);
            Assert.Throws<NotSupportedException>(() => top["round"] = 3.0);
            Assert.Equal(2.0, top["round"]);
        }

        // ---- helpers ----------------------------------------------------------------------------------------------

        static object Ok(NetResult<object> r)
        {
            Assert.True(r.Ok, "decoded: " + r.Code);
            return r.Value;
        }

        static byte[] Concat(params byte[][] parts) => parts.SelectMany(p => p).ToArray();

        static byte[] Deflate(byte[] data)
        {
            using (var ms = new MemoryStream())
            {
                using (var z = new DeflateStream(ms, CompressionLevel.Optimal, leaveOpen: true)) z.Write(data, 0, data.Length);
                return ms.ToArray();
            }
        }

        /// <summary> 24-byte header (tick 1, baseTick 0, ackSeq 0, serverTimeMs 0, stateLen), state, then private.</summary>
        static byte[] JsonSnapshotPayload(byte[] state, byte[] privateJson)
        {
            var header = new byte[24];
            header[0] = 1;
            BitConverter.GetBytes((uint)state.Length).CopyTo(header, 20);
            return Concat(header, state, privateJson ?? Array.Empty<byte>());
        }

        static NetFrame JsonSnapshotFrame(byte[] payload) =>
            new NetFrame { Kind = 4, LatestWins = true, Json = true, Channel = 1, Seq = 0, From = 0xFFFF, Payload = payload };

        static NetFrame JsonEventFrame(byte[] payload, uint seq) =>
            new NetFrame { Kind = 2, Reliable = true, Json = true, Channel = 2, Seq = seq, From = 0xFFFF, Payload = payload };

        static readonly Dictionary<string, NetPayloadSchema> schemas = new Dictionary<string, NetPayloadSchema>();

        internal static NetPayloadSchema SchemaByName(string name)
        {
            lock (schemas)
            {
                if (schemas.TryGetValue(name, out var s)) return s;
                var line = Oracles.Ops(Vectors, "schema").FirstOrDefault(v => v.GetProperty("name").GetString() == name);
                var text = line.ValueKind == JsonValueKind.Object
                    ? line.GetProperty("schema").GetRawText()
                    : File.ReadAllText(Path.Combine(Oracles.GoldenDir, "codegen", name, "schema.json"));
                return schemas[name] = NetPayloadSchema.Parse(text);
            }
        }

        static NetPayloadSchema SchemaOf(JsonElement v)
        {
            var r = v.GetProperty("schemaRef");
            return r.ValueKind == JsonValueKind.Null ? null : SchemaByName(r.GetString());
        }

        static void AssertHeader(JsonElement h, NetFrame f, NetDirection direction, string id)
        {
            Assert.Equal(h.GetProperty("kind").GetInt32(), f.Kind);
            Assert.Equal(h.GetProperty("reliable").GetBoolean(), f.Reliable);
            Assert.Equal(h.GetProperty("latestWins").GetBoolean(), f.LatestWins);
            Assert.Equal(h.GetProperty("compressed").GetBoolean(), f.Compressed);
            Assert.True(h.GetProperty("json").GetBoolean() == f.Json, id + ": json flag");
            Assert.Equal(h.GetProperty("channel").GetInt32(), f.Channel);
            Assert.Equal(h.GetProperty("seq").GetUInt32(), f.Seq);
            if (direction == NetDirection.Down) Assert.Equal(h.GetProperty("from").GetInt32(), f.From);
            else Assert.Null(f.From);
        }

        static void AssertPayload(JsonElement e, NetResult<object> r, string id)
        {
            if (!e.GetProperty("ok").GetBoolean())
            {
                Assert.False(r.Ok, id + ": refused");
                Assert.Equal(e.GetProperty("code").GetString(), r.Code);
                return;
            }
            Assert.True(r.Ok, id + ": decodes (" + r.Code + ")");
            if (e.Has("acks"))
            {
                var acks = Assert.IsAssignableFrom<IReadOnlyList<NetAck>>(r.Value);
                Assert.Equal(e.GetProperty("acks").EnumerateArray().Select(a => (a.GetProperty("channel").GetInt32(), a.GetProperty("upToSeq").GetUInt32())),
                    acks.Select(a => (a.Channel, a.UpToSeq)));
            }
            else if (e.Has("event"))
            {
                var ev = Assert.IsType<NetJsonEvent>(r.Value);
                Assert.Equal(e.GetProperty("event").GetString(), ev.Event);
                AssertJson(e.GetProperty("data"), ev.Data, id + " data");
            }
            else
            {
                var snap = Assert.IsType<NetJsonSnapshot>(r.Value);
                Assert.Equal(e.GetProperty("tick").GetUInt32(), snap.Tick);
                Assert.Equal(e.GetProperty("baseTick").GetUInt32(), snap.BaseTick);
                Assert.Equal(e.GetProperty("ackSeq").GetUInt32(), snap.AckSeq);
                Assert.Equal(e.GetProperty("serverTimeMs").GetDouble(), snap.ServerTimeMs);
                AssertJson(e.GetProperty("state"), snap.State, id + " state");
                Assert.True(e.Has("private") == snap.HasPrivate, id + ": private present");
                if (e.Has("private")) AssertJson(e.GetProperty("private"), snap.Private, id + " private");
                else Assert.Null(snap.Private);
            }
        }

        /// <summary>
        /// The JSON value model of ../: object → IDictionary&lt;string, object&gt;, array → IList&lt;object&gt;,
        /// string → string, number → double, true/false → bool, null → null. {"$json": text} is the vectors' macro for
        /// a value deeper than 16.
        /// </summary>
        internal static void AssertJson(JsonElement want, object got, string where)
        {
            if (want.ValueKind == JsonValueKind.Object && want.EnumerateObject().Count() == 1 && want.TryGetProperty("$json", out var text))
            {
                using var doc = JsonDocument.Parse(text.GetString(), new JsonDocumentOptions { MaxDepth = 256 });
                AssertJson(doc.RootElement.Clone(), got, where);
                return;
            }
            switch (want.ValueKind)
            {
                case JsonValueKind.Null: Assert.Null(got); break;
                case JsonValueKind.True: Assert.True(Assert.IsType<bool>(got), where); break;
                case JsonValueKind.False: Assert.False(Assert.IsType<bool>(got), where); break;
                case JsonValueKind.String: Assert.Equal(want.GetString(), Assert.IsType<string>(got)); break;
                case JsonValueKind.Number: Assert.True(want.GetDouble() == Assert.IsType<double>(got), where + ": " + want.GetRawText() + " vs " + got); break;
                case JsonValueKind.Array:
                    var list = Assert.IsAssignableFrom<IList<object>>(got);
                    Assert.True(want.GetArrayLength() == list.Count, where + ": length");
                    int i = 0;
                    foreach (var item in want.EnumerateArray()) { AssertJson(item, list[i], where + "[" + i + "]"); i++; }
                    break;
                default:
                    var map = Assert.IsAssignableFrom<IDictionary<string, object>>(got);
                    var members = new Dictionary<string, JsonElement>();
                    foreach (var p in want.EnumerateObject()) members[p.Name] = p.Value; // the last one wins, as JSON.parse
                    Assert.Equal(members.Keys.OrderBy(k => k, StringComparer.Ordinal), map.Keys.OrderBy(k => k, StringComparer.Ordinal));
                    foreach (var kv in members) AssertJson(kv.Value, map[kv.Key], where + "." + kv.Key);
                    break;
            }
        }
    }
}
