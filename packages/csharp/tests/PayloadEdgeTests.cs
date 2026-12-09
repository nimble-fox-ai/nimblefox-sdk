// Tests: payload edge.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public partial class PayloadTests
    {
        // ---- the cap itself -----------------------------------------------------------------------------------

        static byte[] Deflate(byte[] data)
        {
            using (var ms = new MemoryStream())
            {
                using (var z = new DeflateStream(ms, CompressionLevel.Optimal, leaveOpen: true)) z.Write(data, 0, data.Length);
                return ms.ToArray();
            }
        }

        static readonly Lazy<byte[]> Bomb = new Lazy<byte[]>(() =>
        {
            using (var ms = new MemoryStream())
            {
                using (var z = new DeflateStream(ms, CompressionLevel.Optimal, leaveOpen: true))
                {
                    var zeros = new byte[1 << 20];
                    for (int i = 0; i < 64; i++) z.Write(zeros, 0, zeros.Length);
                }
                return ms.ToArray();
            }
        });

        static readonly byte[] Small = Deflate(Encoding.ASCII.GetBytes("hello, room"));

        [Fact(DisplayName = "Inflate refuses every maxBytes that isn't a positive integer with BAD_REQUEST, at once, never uncapped, never throwing")]
        public void InflateRefusesCapsThatArentPositive()
        {
            NetPayload.Inflate(Small, 11); // warm-up (JIT, static init)
            var inputs = new (string Name, byte[] Bytes)[] { ("small", Small), ("bomb", Bomb.Value), ("empty", new byte[0]), ("stored(100,100)", StoredBlock(100, 100)), ("null", null) };
            foreach (int cap in new[] { 0, -1, -65536, int.MinValue })
                foreach (var (name, bytes) in inputs)
                {
                    var sw = Stopwatch.StartNew();
                    NetResult<byte[]> r = default;
                    var thrown = Record.Exception(() => r = NetPayload.Inflate(bytes, cap));
                    sw.Stop();
                    string what = name + " at maxBytes " + cap;
                    Assert.True(thrown == null, what + " threw " + thrown?.GetType().Name);
                    Assert.False(r.Ok, what + " was inflated");
                    Assert.True(r.Code == "BAD_REQUEST", what + ": " + r.Code + ", want BAD_REQUEST");
                    Assert.True(sw.ElapsedMilliseconds < 50, what + " took " + sw.ElapsedMilliseconds + " ms to refuse");
                }
        }

        [Fact(DisplayName = "a valid maxBytes caps the output (the default is 64 KiB) and a raised cap still stops a bomb")]
        public void InflateValidCapsStillCap()
        {
            var ok = NetPayload.Inflate(Small, 11);
            Assert.True(ok.Ok, ok.Code);
            Assert.Equal("hello, room", Encoding.ASCII.GetString(ok.Value));
            Assert.Equal("TOO_LARGE", NetPayload.Inflate(Small, 10).Code);
            Assert.Equal("TOO_LARGE", NetPayload.Inflate(Small, 1).Code);
            Assert.True(NetPayload.Inflate(Deflate(new byte[65536])).Ok);
            Assert.Equal("TOO_LARGE", NetPayload.Inflate(Deflate(new byte[65537])).Code);
            var bomb = Bomb.Value;
            var sw = Stopwatch.StartNew();
            var r = NetPayload.Inflate(bomb, 1 << 20);
            sw.Stop();
            Assert.False(r.Ok);
            Assert.Equal("TOO_LARGE", r.Code);
            Assert.True(sw.ElapsedMilliseconds < 500, "a bomb at a 1 MiB cap took " + sw.ElapsedMilliseconds + " ms");
            // The largest cap sizes its buffer by the input, not the cap.
            long before = GC.GetAllocatedBytesForCurrentThread();
            var big = NetPayload.Inflate(Small, int.MaxValue);
            long allocated = GC.GetAllocatedBytesForCurrentThread() - before;
            Assert.True(big.Ok, big.Code);
            Assert.Equal("hello, room", Encoding.ASCII.GetString(big.Value));
            Assert.True(allocated < 1 << 20, "Inflate allocated " + allocated + " bytes for 11 bytes of output at maxBytes int.MaxValue");
        }

        // ---- truncated stored blocks on both sides of the cap ---------------------------------

        /// <summary>One stored block declaring <paramref name="len"/> bytes of which <paramref name="present"/> follow
        /// (bytes 0, 1, 2, …), as payload-limits.test.ts's <c>storedBlock</c>.</summary>
        static byte[] StoredBlock(int len, int present, bool final = true)
        {
            var o = new byte[5 + present];
            o[0] = (byte)(final ? 0x01 : 0x00); // BFINAL, BTYPE 00
            o[1] = (byte)len;
            o[2] = (byte)(len >> 8);
            o[3] = (byte)~len;
            o[4] = (byte)(~len >> 8);
            for (int i = 0; i < present; i++) o[5 + i] = (byte)i;
            return o;
        }

        [Fact(DisplayName = "a truncated stored block is TOO_LARGE once its present bytes pass the cap, else BAD_REQUEST (exactly at the cap too), as fixed TS")]
        public void TruncatedStoredBlockCodesMatchTs()
        {
            // (stream, maxBytes or null for the default, want) — each checked against nf859/mp's inflatePayload.
            var cases = new (string Name, byte[] Bytes, int? Cap, string Want)[]
            {
                ("storedBlock(100, 100)", StoredBlock(100, 100), null, "ok"),
                ("storedBlock(100, 60)", StoredBlock(100, 60), null, "BAD_REQUEST"),
                ("storedBlock(100, 60) at 50", StoredBlock(100, 60), 50, "TOO_LARGE"),
                ("storedBlock(100, 60) at 59", StoredBlock(100, 60), 59, "TOO_LARGE"),
                ("storedBlock(100, 60) at 60 (exactly the cap, then truncated)", StoredBlock(100, 60), 60, "BAD_REQUEST"),
                ("storedBlock(100, 60) at 61", StoredBlock(100, 60), 61, "BAD_REQUEST"),
                ("storedBlock(100, 100) at 50", StoredBlock(100, 100), 50, "TOO_LARGE"),
                ("storedBlock(100, 51) at 50", StoredBlock(100, 51), 50, "TOO_LARGE"),
                ("storedBlock(100, 0) at 50", StoredBlock(100, 0), 50, "BAD_REQUEST"),
                ("a stored header cut in LEN, at 1", new byte[] { 0x01, 100, 0 }, 1, "BAD_REQUEST"),
            };
            foreach (var (name, bytes, cap, want) in cases)
            {
                var r = cap.HasValue ? NetPayload.Inflate(bytes, cap.Value) : NetPayload.Inflate(bytes);
                if (want == "ok")
                {
                    Assert.True(r.Ok, name + ": " + r.Code);
                    Assert.Equal(Enumerable.Range(0, 100).Select(i => (byte)i).ToArray(), r.Value);
                }
                else Assert.True(!r.Ok && r.Code == want, name + ": " + (r.Ok ? "ok" : r.Code) + ", want " + want);
            }
        }

        [Fact(DisplayName = "at the default 64 KiB cap, a truncated stored block after 65,500 bytes is TOO_LARGE past the cap (Inflate, DecodeFramePayload, Receive)")]
        public void TruncatedStoredBlockNearTheDefaultCap()
        {
            var prefix = StoredBlock(65500, 65500, final: false);
            byte[] Stream(int present) => prefix.Concat(StoredBlock(100, present)).ToArray();
            var full = NetPayload.Inflate(prefix.Concat(StoredBlock(36, 36)).ToArray());
            Assert.True(full.Ok, full.Code);
            Assert.Equal(65536, full.Value.Length);
            // present bytes → output 65,500 + present against the cap of 65,536.
            foreach (var (present, want) in new[] { (60, "TOO_LARGE"), (37, "TOO_LARGE"), (36, "BAD_REQUEST"), (30, "BAD_REQUEST") })
            {
                var stream = Stream(present);
                var r = NetPayload.Inflate(stream);
                Assert.True(!r.Ok && r.Code == want, "Inflate, " + present + " of 100 present: " + (r.Ok ? "ok" : r.Code) + ", want " + want);
                var frame = new NetFrame { Kind = 4, Reliable = false, LatestWins = true, Compressed = true, Channel = 1, Seq = 0, From = 0xFFFF, Payload = stream };
                var f = NetPayload.DecodeFramePayload(SchemaByName("snap"), frame, NetDirection.Down);
                Assert.True(!f.Ok && f.Code == want, "DecodeFramePayload, " + present + " of 100 present: " + (f.Ok ? "ok" : f.Code) + ", want " + want);
                var rx = new NetPayloadReceiver(SchemaByName("snap"));
                var g = rx.Receive(frame);
                Assert.True(!g.Ok && g.Code == want, "Receive, " + present + " of 100 present: " + (g.Ok ? "ok" : g.Code) + ", want " + want);
                Assert.Empty(rx.Acks);
            }
        }

        // ---- read-only results, separate baselines -------------------------------------------------------------

        /// <summary>Runs a caller's mutation; a read-only collection refusing it is fine, anything else must not throw.</summary>
        static void Try(Action mutate)
        {
            try { mutate(); }
            catch (NotSupportedException) { }
        }

        /// <summary>Every dictionary and list in the tree is read-only and refuses each kind of change.</summary>
        static void AssertReadOnlyTree(object node, string where)
        {
            switch (node)
            {
                case IDictionary<string, object> d:
                    Assert.True(d.IsReadOnly, where + ": " + d.GetType().Name + " is writable");
                    foreach (var k in d.Keys.ToList()) AssertReadOnlyTree(d[k], where + "." + k);
                    string key = d.Keys.FirstOrDefault() ?? "probe";
                    Assert.ThrowsAny<NotSupportedException>(() => d.Remove(key));
                    Assert.ThrowsAny<NotSupportedException>(() => d[key] = 1);
                    Assert.ThrowsAny<NotSupportedException>(() => d.Add("zz_added", 1));
                    Assert.ThrowsAny<NotSupportedException>(() => d.Clear());
                    break;
                case IList<object> l:
                    Assert.True(l.IsReadOnly, where + ": " + l.GetType().Name + " is writable");
                    for (int i = 0; i < l.Count; i++) AssertReadOnlyTree(l[i], where + "[" + i + "]");
                    Assert.ThrowsAny<NotSupportedException>(() => l.Add(1));
                    Assert.ThrowsAny<NotSupportedException>(() => l.Insert(0, 1));
                    Assert.ThrowsAny<NotSupportedException>(() => l.Clear());
                    if (l.Count > 0)
                    {
                        Assert.ThrowsAny<NotSupportedException>(() => l[0] = 1);
                        Assert.ThrowsAny<NotSupportedException>(() => l.RemoveAt(0));
                    }
                    break;
            }
        }

        /// <summary>The snap vectors' base (tick 2) as a full snapshot frame, and PAY-0085/PAY-0087's deltas against it.</summary>
        static NetFrame SnapBaseFrame()
        {
            var v = Oracles.ById(Vectors, "PAY-0085");
            Assert.True(TrySnapshot(SchemaJson(v), v.GetProperty("base"), out var baseline));
            return SnapshotFrame(NetPayload.EncodeSnapshot(Schema(v), baseline), delta: false);
        }

        static NetFrame VectorDelta(string id) => SnapshotFrame(Oracles.FromHex(Oracles.ById(Vectors, id).GetProperty("hex").GetString()), delta: true);

        static void AssertVectorResult(string id, NetResult<object> r)
        {
            var v = Oracles.ById(Vectors, id);
            Assert.True(r.Ok, id + " after the caller's changes: " + r.Code);
            AssertSnapshot(SchemaJson(v), v.GetProperty("expect"), Assert.IsType<NetSnapshot>(r.Value), id);
        }

        [Fact(DisplayName = "snapshots Receive returns hold read-only dictionaries and lists at every level (state and private, full and delta)")]
        public void ReceivedSnapshotsAreReadOnly()
        {
            var rx = new NetPayloadReceiver(SchemaByName("snap"));
            foreach (var (name, frame) in new[] { ("full tick 2", SnapBaseFrame()), ("PAY-0085", VectorDelta("PAY-0085")) })
            {
                var r = rx.Receive(frame);
                Assert.True(r.Ok, name + ": " + r.Code);
                var snap = Assert.IsType<NetSnapshot>(r.Value);
                string before = Dump(snap);
                AssertReadOnlyTree(snap.State, name + " state");
                Assert.NotNull(snap.Private);
                AssertReadOnlyTree(snap.Private, name + " private");
                Assert.Equal(before, Dump(snap));
            }
            AssertVectorResult("PAY-0087", rx.Receive(VectorDelta("PAY-0087")));
        }

        [Fact(DisplayName = "whatever a caller does to a received snapshot (remove a key, change a value, its setters), the next delta decodes to the server's value")]
        public void CallerChangesDontReachTheBaseline()
        {
            var rx = new NetPayloadReceiver(SchemaByName("snap"));
            var first = rx.Receive(SnapBaseFrame());
            Assert.True(first.Ok, first.Code);
            var s = (NetSnapshot)first.Value;
            // The reviewer's probes: remove a key, change values in place (top level and nested).
            Try(() => s.State.Remove("impostor"));
            Try(() => s.State["tick"] = 999);
            Try(() => ((IDictionary<string, object>)((IDictionary<string, object>)s.State["players"])["p1"])["hp"] = 1);
            Try(() => ((IDictionary<string, object>)s.State["players"]).Remove("p4"));
            Try(() => ((IList<object>)s.State["units"]).RemoveAt(0));
            Try(() => s.Private.Remove("role"));
            AssertVectorResult("PAY-0085", rx.Receive(VectorDelta("PAY-0085")));
            // The pinned NetSnapshot has public setters: they change the caller's object, never the receiver's baseline.
            var stripped = s.State.Where(kv => kv.Key != "impostor").ToDictionary(kv => kv.Key, kv => kv.Value, StringComparer.Ordinal);
            s.State = stripped;
            s.Private = null;
            s.Tick = 99;
            s.AckSeq = 0;
            AssertVectorResult("PAY-0087", rx.Receive(VectorDelta("PAY-0087")));
        }

        [Fact(DisplayName = "a delta the caller changed is still the right baseline for the next delta (chained, 'net' schema)")]
        public void ChangedDeltaResultsStayGoodBaselines()
        {
            var rx = new NetPayloadReceiver(SchemaByName("net"));
            var r = rx.Receive(SnapshotFrame(NetStateSnapshot(1, 0, Round(7)), delta: false));
            Assert.True(r.Ok, r.Code);
            for (uint t = 2; t <= 4; t++)
            {
                var prev = (NetSnapshot)r.Value;
                Try(() => prev.State["round"] = 3);
                Try(() => prev.State.Remove("round"));
                Try(() => prev.State["players"] = new Dictionary<string, object>());
                prev.Tick = 50 + t;
                prev.State = new Dictionary<string, object> { ["round"] = 1 };
                r = rx.Receive(SnapshotFrame(NetStateSnapshot(t, t - 1, Unchanged), delta: true));
                Assert.True(r.Ok, "delta " + t + " against " + (t - 1) + ": " + r.Code);
                var got = (NetSnapshot)r.Value;
                Assert.Equal(t, got.Tick);
                Assert.Equal(t - 1, got.BaseTick);
                Assert.Equal(new[] { "round" }, got.State.Keys.ToArray());
                Assert.Equal(7, Assert.IsType<int>(got.State["round"]));
            }
            AssertAcks(rx, (1, 4u));
        }

        [Fact(DisplayName = "writing into a received byte[] (top level, in a map, in an array, in private) can't change the baseline")]
        public void ByteFieldsCantAlterTheBaseline()
        {
            var schema = NetPayloadSchema.Parse(
                "{\"format\": 1, \"state\": {\"n\": \"int(0, 100)\", \"badge\": \"bytes(8)\", \"tags\": {\"map\": \"bytes(4)\", \"max\": 4}, " +
                "\"list\": {\"array\": \"bytes(4)\", \"max\": 4}}, \"private\": {\"key\": \"bytes(4)\"}}");
            // The server side, built with the encoder that PayloadTests checks byte for byte against the vectors.
            NetSnapshot Server(uint tick, int n) => new NetSnapshot
            {
                Tick = tick,
                ServerTimeMs = tick * 50,
                State = new Dictionary<string, object>(StringComparer.Ordinal)
                {
                    ["n"] = n,
                    ["badge"] = new byte[] { 1, 2, 3, 4, 5, 6, 7, 8 },
                    ["tags"] = new Dictionary<string, object>(StringComparer.Ordinal) { ["a"] = new byte[] { 0x11, 0x12, 0x13, 0x14 } },
                    ["list"] = new List<object> { new byte[] { 0x21, 0x22, 0x23, 0x24 } },
                },
                Private = new Dictionary<string, object>(StringComparer.Ordinal) { ["key"] = new byte[] { 0x31, 0x32, 0x33, 0x34 } },
            };
            void Scribble(object node)
            {
                switch (node)
                {
                    case byte[] b: for (int i = 0; i < b.Length; i++) b[i] = 0xEE; break;
                    case IDictionary<string, object> d: foreach (var v in d.Values) Scribble(v); break;
                    case IList<object> l: foreach (var v in l) Scribble(v); break;
                }
            }
            var rx = new NetPayloadReceiver(schema);
            var r = rx.Receive(SnapshotFrame(NetPayload.EncodeSnapshot(schema, Server(1, 1)), delta: false));
            Assert.True(r.Ok, r.Code);
            for (uint t = 2; t <= 3; t++)
            {
                var prev = (NetSnapshot)r.Value;
                Scribble(prev.State);
                Scribble(prev.Private);
                var want = Server(t, (int)t);
                r = rx.Receive(SnapshotFrame(NetPayload.EncodeSnapshot(schema, want, Server(t - 1, (int)t - 1)), delta: true));
                Assert.True(r.Ok, "delta " + t + ": " + r.Code);
                var got = (NetSnapshot)r.Value;
                Assert.Equal(Dump(want.State), Dump(got.State));
                Assert.Equal(Dump(want.Private), Dump(got.Private));
            }
        }

        // ---- a throwing baseline lookup ------------------------------------------------------------------------

        [Fact(DisplayName = "a baseline lookup that throws makes DecodeSnapshot and DecodeFramePayload refuse with BAD_REQUEST (as TS), never throw")]
        public void ThrowingBaselineLookupIsRefused()
        {
            var v = Oracles.ById(Vectors, "PAY-0085");
            var schema = Schema(v);
            var bytes = Oracles.FromHex(v.GetProperty("hex").GetString());
            foreach (Func<uint, NetSnapshot> lookup in new Func<uint, NetSnapshot>[]
            {
                _ => throw new InvalidOperationException("the game's lookup failed"),
                _ => throw new KeyNotFoundException(),
                t => throw new NullReferenceException(),
            })
            {
                NetResult<NetSnapshot> r = default;
                var thrown = Record.Exception(() => r = NetPayload.DecodeSnapshot(schema, 3, bytes, lookup));
                Assert.True(thrown == null, "DecodeSnapshot threw " + thrown?.GetType().Name);
                Assert.False(r.Ok);
                Assert.Equal("BAD_REQUEST", r.Code);

                NetResult<object> f = default;
                thrown = Record.Exception(() => f = NetPayload.DecodeFramePayload(schema, SnapshotFrame(bytes, delta: true), NetDirection.Down, lookup));
                Assert.True(thrown == null, "DecodeFramePayload threw " + thrown?.GetType().Name);
                Assert.False(f.Ok);
                Assert.Equal("BAD_REQUEST", f.Code);

                // A full snapshot never asks the lookup, so it still decodes.
                var full = Oracles.ById(Vectors, "PAY-0051");
                Assert.True(NetPayload.DecodeSnapshot(Schema(full), 4, Oracles.FromHex(full.GetProperty("hex").GetString()), lookup).Ok);
            }
            // A lookup that gives nothing is still missing_baseline.
            Assert.Equal("missing_baseline", NetPayload.DecodeSnapshot(schema, 3, bytes, _ => null).Code);
        }

        // ---- JSON numbers past double's range ------------------------------------------------------------------

        [Fact(DisplayName = "NetPayloadSchema.Parse refuses JSON numbers that overflow double (1e400, -1e400) with NetSchemaException, wherever they are")]
        public void OverflowingJsonNumbersAreRefused()
        {
            // nf859/mp's parseSchema refuses every one of these (bad_constant, bad_format, bad_type, bad_list, bad_movement).
            const string n = "\"state\": {\"n\": \"int(0, 10)\"}";
            foreach (var json in new[]
            {
                "{\"format\": 1, \"constants\": {\"BIG\": 1e400}, " + n + "}",
                "{\"format\": 1, \"constants\": {\"BIG\": -1e400}, " + n + "}",
                "{\"format\": 1, \"constants\": {\"BIG\": 1E+400}, " + n + "}",
                "{\"format\": 1, \"constants\": {\"BIG\": 123456789e999}, " + n + "}",
                "{\"format\": 1e400, " + n + "}",
                "{\"format\": 1, \"lists\": {\"l\": [1e400]}, " + n + "}",
                "{\"format\": 1, \"movement\": {\"model\": \"TopDown2D\", \"params\": {\"maxSpeed\": 1e400, \"accel\": 40, \"decel\": 30}}, " + n + "}",
                "{\"format\": 1, \"state\": {\"xs\": {\"array\": \"bool\", \"max\": 1e400}}}",
                "{\"format\": 1, \"state\": {\"xs\": {\"array\": \"bool\", \"max\": -1e400}}}",
            })
            {
                var thrown = Record.Exception(() => NetPayloadSchema.Parse(json));
                Assert.True(thrown is NetSchemaException, json + ": " + (thrown == null ? "accepted" : "threw " + thrown.GetType().Name) + ", want NetSchemaException");
            }
            // Finite extremes and an underflow to 0 still parse (parseSchema accepts them too).
            Assert.NotNull(NetPayloadSchema.Parse("{\"format\": 1, \"constants\": {\"BIG\": 1e308, \"TINY\": 1e-400, \"NEG\": -1e308}, " + n + "}"));
        }
    }
}
