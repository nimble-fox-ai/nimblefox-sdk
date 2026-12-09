// Tests: payload.

using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public partial class PayloadTests
    {
        const string Vectors = "payload.jsonl";

        public static IEnumerable<object[]> InputEncodes => Oracles.Ids(Vectors, "encodeInput");
        public static IEnumerable<object[]> InputDecodes => Oracles.Ids(Vectors, "decodeInput");
        public static IEnumerable<object[]> EventEncodes => Oracles.Ids(Vectors, "encodeEvent");
        public static IEnumerable<object[]> EventDecodes => Oracles.Ids(Vectors, "decodeEvent");
        public static IEnumerable<object[]> SnapshotEncodes => Oracles.Ids(Vectors, "encodeSnapshot");
        public static IEnumerable<object[]> SnapshotDecodes => Oracles.Ids(Vectors, "decodeSnapshot");
        public static IEnumerable<object[]> Inflates => Oracles.Ids(Vectors, "inflate");
        public static IEnumerable<object[]> Frames => Oracles.Ids(Vectors, "frame");

        // ---- the library and the schema ---------------------------------------------------------------------------

        [Fact(DisplayName = "every payload.jsonl op is one this file runs")]
        public void EveryOpIsCovered()
        {
            var known = new[] { "schema", "encodeInput", "decodeInput", "encodeEvent", "decodeEvent", "encodeSnapshot", "decodeSnapshot", "inflate", "frame" };
            // JSON bodies and the encoder-speed case. The C# core decodes the JSON forms, which runs
            // these ops; until then they are known and skipped here.
            var laterSlices = new[] { "encodeJsonSnapshot", "encodeJsonEvent", "jsonFrame", "largeSnapshot" };
            var ops = Oracles.Jsonl(Vectors).Select(v => v.GetProperty("op").GetString()).Distinct().ToList();
            Assert.Empty(ops.Except(known).Except(laterSlices));
            Assert.True(Oracles.Jsonl(Vectors).Count >= 150, "payload.jsonl has only " + Oracles.Jsonl(Vectors).Count + " vectors");
        }

        [Fact(DisplayName = "the payload API lives in the plain netstandard2.1 core, which references nothing but netstandard")]
        public void PayloadCodecIsInTheCore()
        {
            var asm = typeof(NetPayload).Assembly;
            Assert.Same(typeof(NetWriter).Assembly, asm);
            foreach (var t in new[] { typeof(NetPayload), typeof(NetPayloadSchema), typeof(NetSnapshot), typeof(NetInputPayload), typeof(NetEventPayload), typeof(NetPayloadReceiver) })
                Assert.Equal("NimbleFox.Multiplayer", t.Namespace);
            // No NuGet dependency and no UnityEngine: System.IO.Compression and the rest come from netstandard itself.
            Assert.All(asm.GetReferencedAssemblies(), r => Assert.Equal("netstandard", r.Name));
        }

        [Fact(DisplayName = "NetPayloadSchema.Parse reads every payload and golden schema, and refuses what isn't one")]
        public void ParsesTheSchemas()
        {
            foreach (var line in Oracles.Ops(Vectors, "schema"))
                Assert.NotNull(NetPayloadSchema.Parse(line.GetProperty("schema").GetRawText()));
            foreach (var name in new[] { "minimal", "arena", "party" })
                Assert.NotNull(NetPayloadSchema.Parse(File.ReadAllText(Path.Combine(Oracles.GoldenDir, "codegen", name, "schema.json"))));
            Assert.Throws<NetSchemaException>(() => NetPayloadSchema.Parse("{\"format\": 1, \"state\": "));
            Assert.Throws<NetSchemaException>(() => NetPayloadSchema.Parse("[1, 2]"));
            Assert.Throws<NetSchemaException>(() => NetPayloadSchema.Parse("{\"format\": 1, \"state\": {\"name\": \"string\"}}"));
            Assert.Throws<NetSchemaException>(() => NetPayloadSchema.Parse("{\"format\": 1, \"state\": {\"hp\": \"int(5, 1)\"}}"));
        }

        // ---- inputs (kind 1, up) ------------------------------------------------------------------------------------

        [Theory(DisplayName = "EncodeInput agrees byte for byte with every encodeInput vector")]
        [MemberData(nameof(InputEncodes))]
        public void EncodesInputs(string id)
        {
            var v = Oracles.ById(Vectors, id);
            var json = SchemaJson(v);
            var schema = Schema(v);
            bool throws = v.GetProperty("expect").Has("throws");
            if (!v.GetProperty("seq").TryGetUInt32(out var seq) || !v.GetProperty("tick").TryGetUInt32(out var tick))
            {
                // seq and tick are uint in C#: a value outside u32 can't be passed, so the type system refuses it.
                Assert.True(throws, id + ": an unrepresentable header must be a refusal vector");
                return;
            }
            var input = (IDictionary<string, object>)ToObject(json, Block(json, "inputs"), v.GetProperty("input"));
            string before = Dump(input);
            if (throws) Refuses(() => NetPayload.EncodeInput(schema, seq, tick, input), id);
            else Assert.Equal(v.GetProperty("expect").GetProperty("hex").GetString(), Oracles.Hex(NetPayload.EncodeInput(schema, seq, tick, input)));
            Assert.Equal(before, Dump(input));
        }

        [Theory(DisplayName = "DecodeInput decodes every decodeInput vector and refuses the bad ones")]
        [MemberData(nameof(InputDecodes))]
        public void DecodesInputs(string id)
        {
            var v = Oracles.ById(Vectors, id);
            var r = NetPayload.DecodeInput(Schema(v), Oracles.FromHex(v.GetProperty("hex").GetString()));
            var expect = v.GetProperty("expect");
            if (!ExpectOk(expect, r.Ok, r.Code, id)) return;
            AssertInput(SchemaJson(v), expect, r.Value, id);
        }

        // ---- events (kind 2, down, channel 2) -----------------------------------------------------------------------

        [Theory(DisplayName = "EncodeEvent agrees byte for byte with every encodeEvent vector")]
        [MemberData(nameof(EventEncodes))]
        public void EncodesEvents(string id)
        {
            var v = Oracles.ById(Vectors, id);
            var json = SchemaJson(v);
            string ev = v.GetProperty("event").GetString();
            var data = (IDictionary<string, object>)ToObject(json, EventFields(json, ev), v.GetProperty("data"));
            string before = Dump(data);
            if (v.GetProperty("expect").Has("throws")) Refuses(() => NetPayload.EncodeEvent(Schema(v), ev, data), id);
            else Assert.Equal(v.GetProperty("expect").GetProperty("hex").GetString(), Oracles.Hex(NetPayload.EncodeEvent(Schema(v), ev, data)));
            Assert.Equal(before, Dump(data));
        }

        [Theory(DisplayName = "DecodeEvent decodes every decodeEvent vector and refuses the bad ones")]
        [MemberData(nameof(EventDecodes))]
        public void DecodesEvents(string id)
        {
            var v = Oracles.ById(Vectors, id);
            var r = NetPayload.DecodeEvent(Schema(v), Oracles.FromHex(v.GetProperty("hex").GetString()));
            var expect = v.GetProperty("expect");
            if (!ExpectOk(expect, r.Ok, r.Code, id)) return;
            AssertEvent(SchemaJson(v), expect, r.Value, id);
        }

        // ---- snapshots (kind 4 full, kind 3 delta; down, channel 1) -------------------------------------------------

        [Theory(DisplayName = "EncodeSnapshot agrees byte for byte with every full and delta encodeSnapshot vector")]
        [MemberData(nameof(SnapshotEncodes))]
        public void EncodesSnapshots(string id)
        {
            var v = Oracles.ById(Vectors, id);
            var json = SchemaJson(v);
            bool throws = v.GetProperty("expect").Has("throws");
            if (!TrySnapshot(json, v.GetProperty("snapshot"), out var snap))
            {
                Assert.True(throws, id + ": an unrepresentable header must be a refusal vector");
                return;
            }
            NetSnapshot baseline = null;
            if (v.Has("base")) Assert.True(TrySnapshot(json, v.GetProperty("base"), out baseline), id + ": base");
            string before = Dump(snap) + "|" + Dump(baseline);
            if (throws) Refuses(() => NetPayload.EncodeSnapshot(Schema(v), snap, baseline), id);
            else Assert.Equal(v.GetProperty("expect").GetProperty("hex").GetString(), Oracles.Hex(NetPayload.EncodeSnapshot(Schema(v), snap, baseline)));
            Assert.True(before == Dump(snap) + "|" + Dump(baseline), id + ": EncodeSnapshot changed its inputs");
        }

        [Theory(DisplayName = "DecodeSnapshot decodes every full and delta vector (presence bitmaps, diffs, missing_baseline) and never changes the base")]
        [MemberData(nameof(SnapshotDecodes))]
        public void DecodesSnapshots(string id)
        {
            var v = Oracles.ById(Vectors, id);
            var json = SchemaJson(v);
            int kind = v.GetProperty("kind").GetInt32();
            NetSnapshot baseline = null;
            if (v.Has("base")) Assert.True(TrySnapshot(json, v.GetProperty("base"), out baseline), id + ": base");
            string before = Dump(baseline);
            var asked = new List<uint>();
            // The lookup hands over whatever the vector holds; the core itself refuses a base of another tick (PAY-0114).
            var r = NetPayload.DecodeSnapshot(Schema(v), kind, Oracles.FromHex(v.GetProperty("hex").GetString()), t => { asked.Add(t); return baseline; });
            Assert.True(before == Dump(baseline), id + ": DecodeSnapshot changed the base");
            if (kind == 4) Assert.Empty(asked);
            var expect = v.GetProperty("expect");
            if (!ExpectOk(expect, r.Ok, r.Code, id)) return;
            AssertSnapshot(json, expect, r.Value, id);
            if (kind == 3)
            {
                Assert.NotEmpty(asked);
                Assert.All(asked, t => Assert.Equal(expect.GetProperty("baseTick").GetUInt32(), t));
            }
        }

        [Fact(DisplayName = "a delta without a baseline lookup is missing_baseline; a full snapshot needs none")]
        public void DeltaWithoutLookupIsMissingBaseline()
        {
            var delta = Oracles.ById(Vectors, "PAY-0085");
            var r = NetPayload.DecodeSnapshot(Schema(delta), 3, Oracles.FromHex(delta.GetProperty("hex").GetString()));
            Assert.False(r.Ok);
            Assert.Equal("missing_baseline", r.Code);
            var full = Oracles.ById(Vectors, "PAY-0051");
            var f = NetPayload.DecodeSnapshot(Schema(full), 4, Oracles.FromHex(full.GetProperty("hex").GetString()));
            Assert.True(f.Ok, f.Code);
            AssertSnapshot(SchemaJson(full), full.GetProperty("expect"), f.Value, "PAY-0051");
        }

        [Fact(DisplayName = "a decoded delta is itself a baseline for the next one (chained deltas)")]
        public void DeltasChain()
        {
            // 'net' schema; hand-built: full tick 1 with round 7, then two unchanged deltas, each against the last.
            var schema = SchemaByName("net");
            var full = NetPayload.DecodeSnapshot(schema, 4, NetStateSnapshot(1, 0, Round(7)));
            Assert.True(full.Ok, full.Code);
            var d2 = NetPayload.DecodeSnapshot(schema, 3, NetStateSnapshot(2, 1, Unchanged), t => t == 1 ? full.Value : null);
            Assert.True(d2.Ok, d2.Code);
            var d3 = NetPayload.DecodeSnapshot(schema, 3, NetStateSnapshot(3, 2, Unchanged), t => t == 2 ? d2.Value : null);
            Assert.True(d3.Ok, d3.Code);
            Assert.Equal(3u, d3.Value.Tick);
            Assert.Equal(2u, d3.Value.BaseTick);
            Assert.Equal(7, Assert.IsType<int>(d3.Value.State["round"]));
            Assert.False(d3.Value.State.ContainsKey("players"));
            Assert.Null(d3.Value.Private);
        }

        // ---- compression (flag bit 2, raw DEFLATE, down kinds 2-4, 64 KiB cap) --------------------------------------

        [Theory(DisplayName = "Inflate reads raw DEFLATE (stored, fixed, dynamic) up to the cap and refuses every bad stream")]
        [MemberData(nameof(Inflates))]
        public void InflatesVectors(string id)
        {
            var v = Oracles.ById(Vectors, id);
            byte[] input = v.Has("hex") ? Oracles.FromHex(v.GetProperty("hex").GetString()) : Oracles.Bytes(v.GetProperty("bytes"));
            var r = v.Has("maxBytes") ? NetPayload.Inflate(input, v.GetProperty("maxBytes").GetInt32()) : NetPayload.Inflate(input);
            var expect = v.GetProperty("expect");
            if (!ExpectOk(expect, r.Ok, r.Code, id)) return;
            Assert.NotNull(r.Value);
            if (expect.Has("hex")) Assert.Equal(expect.GetProperty("hex").GetString(), Oracles.Hex(r.Value));
            else
            {
                Assert.Equal(expect.GetProperty("length").GetInt32(), r.Value.Length);
                Assert.Equal(expect.GetProperty("sha256").GetString(), Oracles.Hex(SHA256.HashData(r.Value)));
            }
        }

        [Fact(DisplayName = "a 64 MiB DEFLATE bomb is TOO_LARGE at the 64 KiB cap, fast and without allocating its output")]
        public void BombStopsAtTheCap()
        {
            byte[] bomb;
            using (var ms = new MemoryStream())
            {
                using (var z = new DeflateStream(ms, CompressionLevel.Optimal, leaveOpen: true))
                {
                    var zeros = new byte[1 << 20];
                    for (int i = 0; i < 64; i++) z.Write(zeros, 0, zeros.Length);
                }
                bomb = ms.ToArray();
            }
            Assert.True(bomb.Length < 128 * 1024, "the test's bomb is " + bomb.Length + " bytes");
            NetPayload.Inflate(Oracles.FromHex("0300")); // warm-up (JIT, static init)
            long before = GC.GetAllocatedBytesForCurrentThread();
            var sw = Stopwatch.StartNew();
            var r = NetPayload.Inflate(bomb);
            sw.Stop();
            long allocated = GC.GetAllocatedBytesForCurrentThread() - before;
            Assert.False(r.Ok);
            Assert.Equal("TOO_LARGE", r.Code);
            Assert.True(allocated < 1 << 20, "Inflate allocated " + allocated + " bytes for a bomb capped at 64 KiB");
            Assert.True(sw.ElapsedMilliseconds < 1000, "Inflate took " + sw.ElapsedMilliseconds + " ms to refuse the bomb (well under 200 ms)");
        }

        // ---- whole frames ------------------------------------------------------------------------------------------

        [Theory(DisplayName = "DecodeFramePayload routes every frame vector by kind and direction, inflating compressed down frames")]
        [MemberData(nameof(Frames))]
        public void DecodesFrames(string id)
        {
            var v = Oracles.ById(Vectors, id);
            var json = SchemaJson(v);
            var direction = v.GetProperty("direction").GetString() == "up" ? NetDirection.Up : NetDirection.Down;
            var f = NetProtocol.DecodeFrame(Oracles.FromHex(v.GetProperty("hex").GetString()), direction);
            Assert.True(f.Ok, id + ": DecodeFrame " + f.Code);
            var header = v.GetProperty("expect").GetProperty("header");
            Assert.Equal(header.GetProperty("kind").GetInt32(), f.Value.Kind);
            Assert.Equal(header.GetProperty("reliable").GetBoolean(), f.Value.Reliable);
            Assert.Equal(header.GetProperty("latestWins").GetBoolean(), f.Value.LatestWins);
            Assert.Equal(header.GetProperty("compressed").GetBoolean(), f.Value.Compressed);
            Assert.Equal(header.Has("from") ? header.GetProperty("from").GetInt32() : (int?)null, f.Value.From);
            Assert.Equal(header.GetProperty("channel").GetInt32(), f.Value.Channel);
            Assert.Equal(header.GetProperty("seq").GetUInt32(), f.Value.Seq);
            NetSnapshot baseline = null;
            if (v.Has("base")) Assert.True(TrySnapshot(json, v.GetProperty("base"), out baseline), id + ": base");
            var r = NetPayload.DecodeFramePayload(Schema(v), f.Value, direction, t => baseline);
            var expect = v.GetProperty("expect").GetProperty("payload");
            if (!ExpectOk(expect, r.Ok, r.Code, id)) return;
            switch (f.Value.Kind)
            {
                case 1: AssertInput(json, expect, Assert.IsType<NetInputPayload>(r.Value), id); break;
                case 2: AssertEvent(json, expect, Assert.IsType<NetEventPayload>(r.Value), id); break;
                case 3:
                case 4: AssertSnapshot(json, expect, Assert.IsType<NetSnapshot>(r.Value), id); break;
                case 5:
                    var acks = Assert.IsAssignableFrom<IReadOnlyList<NetAck>>(r.Value);
                    var want = expect.GetProperty("acks").EnumerateArray().ToList();
                    Assert.Equal(want.Count, acks.Count);
                    for (int i = 0; i < want.Count; i++)
                    {
                        Assert.Equal(want[i].GetProperty("channel").GetInt32(), acks[i].Channel);
                        Assert.Equal(want[i].GetProperty("upToSeq").GetUInt32(), acks[i].UpToSeq);
                    }
                    break;
                default: throw new InvalidOperationException(id);
            }
        }

        [Fact(DisplayName = "DecodeFramePayload refuses kinds and directions that carry no level-2 payload")]
        public void FramePayloadRefusesOtherRoutes()
        {
            var schema = SchemaByName("net");
            var snapshot = Oracles.FromHex(Oracles.ById(Vectors, "PAY-0055").GetProperty("hex").GetString());
            var cases = new (NetFrame Frame, NetDirection Direction)[]
            {
                (new NetFrame { Kind = 4, LatestWins = true, Channel = 1, Payload = snapshot }, NetDirection.Up),            // snapshots only go down
                (new NetFrame { Kind = 1, Channel = 1, From = 0xFFFF, Payload = Oracles.FromHex("07000000d2040000010000803f000000bf") }, NetDirection.Down), // inputs only go up
                (new NetFrame { Kind = 2, Reliable = true, Seq = 1, Channel = 2, Payload = Oracles.FromHex("0470696e670700") }, NetDirection.Up),            // events only go down
                (new NetFrame { Kind = 5, Channel = 0, From = 0xFFFF, Payload = Oracles.FromHex("01005a000000") }, NetDirection.Down), // acks only go up
            };
            foreach (var (frame, direction) in cases)
            {
                var r = NetPayload.DecodeFramePayload(schema, frame, direction);
                Assert.False(r.Ok, "kind " + frame.Kind + " " + direction + " was decoded");
                Assert.Equal("BAD_REQUEST", r.Code);
            }
        }

        // ---- decoders never throw and stay within bounds --------------------------------------------------------------

        [Fact(DisplayName = "every decoder returns a result (never throws) on every truncation and byte flip of every vector, within bounded allocation")]
        public void DecodersNeverThrow()
        {
            int calls = 0;
            foreach (var v in Oracles.Ops(Vectors, "decodeInput", "decodeEvent", "decodeSnapshot", "inflate", "frame"))
            {
                string id = v.GetProperty("id").GetString(), op = v.GetProperty("op").GetString();
                byte[] original = v.Has("hex") ? Oracles.FromHex(v.GetProperty("hex").GetString()) : Oracles.Bytes(v.GetProperty("bytes"));
                NetPayloadSchema schema = v.Has("schemaRef") ? Schema(v) : null;
                NetSnapshot baseline = null;
                if (v.Has("base")) TrySnapshot(SchemaJson(v), v.GetProperty("base"), out baseline);
                int kind = v.Has("kind") ? v.GetProperty("kind").GetInt32() : 0;
                var direction = v.Has("direction") && v.GetProperty("direction").GetString() == "up" ? NetDirection.Up : NetDirection.Down;

                // Returns the allocation bound for this input, or -1 when only "never throws" is checked.
                long Run(byte[] bytes)
                {
                    switch (op)
                    {
                        case "decodeInput": NetPayload.DecodeInput(schema, bytes); return Bound(bytes.Length);
                        case "decodeEvent": NetPayload.DecodeEvent(schema, bytes); return Bound(bytes.Length);
                        case "decodeSnapshot": NetPayload.DecodeSnapshot(schema, kind, bytes, t => baseline); return Bound(bytes.Length);
                        case "inflate":
                            var r = NetPayload.Inflate(bytes);
                            if (r.Ok) Assert.True(r.Value.Length <= 65536, id + ": inflated past the cap");
                            return 1 << 20;
                        default:
                            var f = NetProtocol.DecodeFrame(bytes, direction);
                            if (f.Ok) NetPayload.DecodeFramePayload(schema, f.Value, direction, t => baseline);
                            return -1; // a compressed frame may legitimately inflate to 64 KiB of payload
                    }
                }

                Run(original); // warm-up
                var inputs = new List<byte[]>();
                foreach (int n in Positions(original.Length)) inputs.Add(original.Take(n).ToArray());
                foreach (int i in Positions(original.Length))
                    foreach (byte b in new byte[] { 0x00, 0xFF, (byte)(original[i] ^ 0x01), (byte)(original[i] ^ 0x80) })
                    {
                        if (b == original[i]) continue;
                        var m = (byte[])original.Clone();
                        m[i] = b;
                        inputs.Add(m);
                    }
                inputs.Add(original.Concat(new byte[] { 0 }).ToArray());
                foreach (var bytes in inputs)
                {
                    long before = GC.GetAllocatedBytesForCurrentThread();
                    long bound;
                    try { bound = Run(bytes); }
                    catch (Exception e) { throw new Xunit.Sdk.XunitException(id + " (" + op + ") threw " + e.GetType().Name + " on " + Oracles.Hex(bytes) + ": " + e.Message); }
                    long allocated = GC.GetAllocatedBytesForCurrentThread() - before;
                    if (bound >= 0) Assert.True(allocated <= bound, id + " (" + op + ") allocated " + allocated + " bytes for " + bytes.Length + " input bytes");
                    calls++;
                }
            }
            Assert.True(calls > 10000, "only " + calls + " mutated inputs");
        }

        /// <summary>Every position of a short input; about 600 spread over a long one (the 64 KiB stored-block vectors).</summary>
        static IEnumerable<int> Positions(int length)
        {
            if (length <= 600) return Enumerable.Range(0, length);
            int step = length / 500;
            return Enumerable.Range(0, 50).Concat(Enumerable.Range(0, 500).Select(k => k * step)).Concat(Enumerable.Range(length - 50, 50)).Distinct();
        }

        /// <summary>What a decoder may allocate for an n-byte input: a constant plus 1 KiB per input byte (counts are
        /// checked against the bytes left before anything is allocated).</summary>
        static long Bound(int n) => (1 << 20) + 1024L * n;

        [Fact(DisplayName = "counts far beyond the bytes left are refused before allocating")]
        public void HugeCountsAreRefusedCheaply()
        {
            var schema = SchemaByName("snap");
            var json = SchemaJson("snap");
            var v = Oracles.ById(Vectors, "PAY-0085");
            TrySnapshot(json, v.GetProperty("base"), out var baseline);
            // snap's state fields in name order: big, impostor, players, tick, units. A full snapshot whose state holds
            // only `big` with the count 4096 (its max) and no items; a delta (base: PAY-0085's, every field present) whose
            // `big` grows to 4096 with k = 4096 entries and none follow; and a count of 2^32 - 1.
            var cases = new[]
            {
                (4, NetStateSnapshot(3, 0, Oracles.FromHex("01" + "8020"))),
                (3, NetStateSnapshot(3, 2, Oracles.FromHex("01" + "1f" + "8020" + "8020"))),
                (4, NetStateSnapshot(3, 0, Oracles.FromHex("01" + "ffffffff0f"))),
            };
            NetPayload.DecodeSnapshot(schema, 4, cases[0].Item2); // warm-up
            foreach (var (kind, bytes) in cases)
            {
                long before = GC.GetAllocatedBytesForCurrentThread();
                var r = NetPayload.DecodeSnapshot(schema, kind, bytes, t => baseline);
                long allocated = GC.GetAllocatedBytesForCurrentThread() - before;
                Assert.False(r.Ok, Oracles.Hex(bytes) + " was decoded");
                Assert.Equal("BAD_REQUEST", r.Code);
                Assert.True(allocated < 64 * 1024, "refusing " + Oracles.Hex(bytes) + " allocated " + allocated + " bytes");
            }
        }

        // ---- the client's baselines and acks --------------------------------------------------------------------

        [Fact(DisplayName = "the receiver keeps at least the 64 newest decoded snapshots as baselines and acks the newest tick on channel 1")]
        public void ReceiverKeeps64Baselines()
        {
            var rx = new NetPayloadReceiver(SchemaByName("net"));
            Assert.Empty(rx.Acks);
            for (uint t = 1; t <= 200; t++)
            {
                var r = rx.Receive(SnapshotFrame(NetStateSnapshot(t, 0, Round((int)t)), delta: false));
                Assert.True(r.Ok, "full " + t + ": " + r.Code);
                Assert.Equal(t, Assert.IsType<NetSnapshot>(r.Value).Tick);
            }
            AssertAcks(rx, (1, 200));
            // Ticks 137..200 are the 64 newest: a delta against the oldest of them decodes, from that baseline.
            var d = rx.Receive(SnapshotFrame(NetStateSnapshot(201, 137, Unchanged), delta: true));
            Assert.True(d.Ok, "delta against 137: " + d.Code);
            var snap = Assert.IsType<NetSnapshot>(d.Value);
            Assert.Equal(137u, snap.BaseTick);
            Assert.Equal(137, Assert.IsType<int>(snap.State["round"]));
            AssertAcks(rx, (1, 201));
            // The decoded delta is a baseline too.
            var d2 = rx.Receive(SnapshotFrame(NetStateSnapshot(202, 201, Unchanged), delta: true));
            Assert.True(d2.Ok, "delta against 201: " + d2.Code);
            Assert.Equal(137, Assert.IsType<int>(Assert.IsType<NetSnapshot>(d2.Value).State["round"]));
            AssertAcks(rx, (1, 202));
        }

        [Fact(DisplayName = "a delta without its baseline is dropped (missing_baseline) and changes nothing; the next full snapshot recovers")]
        public void ReceiverDropsDeltaWithoutBaseline()
        {
            var rx = new NetPayloadReceiver(SchemaByName("net"));
            Assert.True(rx.Receive(SnapshotFrame(NetStateSnapshot(5, 0, Round(5)), delta: false)).Ok);
            var miss = rx.Receive(SnapshotFrame(NetStateSnapshot(7, 6, Unchanged), delta: true));
            Assert.False(miss.Ok);
            Assert.Equal("missing_baseline", miss.Code);
            AssertAcks(rx, (1, 5));
            // Nothing of the dropped delta was kept: a delta against tick 7 has no baseline either.
            var miss2 = rx.Receive(SnapshotFrame(NetStateSnapshot(8, 7, Unchanged), delta: true));
            Assert.Equal("missing_baseline", miss2.Code);
            AssertAcks(rx, (1, 5));
            var ok = rx.Receive(SnapshotFrame(NetStateSnapshot(9, 5, Unchanged), delta: true));
            Assert.True(ok.Ok, ok.Code);
            Assert.Equal(5, Assert.IsType<int>(Assert.IsType<NetSnapshot>(ok.Value).State["round"]));
            AssertAcks(rx, (1, 9));
            // A snapshot older than the newest (reordered) doesn't move the ack back.
            Assert.True(rx.Receive(SnapshotFrame(NetStateSnapshot(6, 0, Round(6)), delta: false)).Ok);
            AssertAcks(rx, (1, 9));
            // A frame that doesn't decode is refused, not thrown, and changes nothing.
            var bad = rx.Receive(SnapshotFrame(Oracles.FromHex("010203"), delta: false));
            Assert.False(bad.Ok);
            Assert.Equal("BAD_REQUEST", bad.Code);
            AssertAcks(rx, (1, 9));
        }

        [Fact(DisplayName = "events are delivered from channel 2 (plain and compressed) and acked {channel 2, upToSeq}; acks come in channel order")]
        public void ReceiverAcksEvents()
        {
            var rx = new NetPayloadReceiver(SchemaByName("snap"));
            var e1 = rx.Receive(DownFrame("PAY-0156"));
            Assert.True(e1.Ok, e1.Code);
            Assert.Equal("note", Assert.IsType<NetEventPayload>(e1.Value).Event);
            AssertAcks(rx, (2, 1));
            var e2 = rx.Receive(DownFrame("PAY-0157"));
            Assert.True(e2.Ok, e2.Code);
            var ping = Assert.IsType<NetEventPayload>(e2.Value);
            Assert.Equal("ping", ping.Event);
            Assert.Equal(7, Assert.IsType<int>(ping.Data["n"]));
            AssertAcks(rx, (2, 2));
            var s = rx.Receive(DownFrame("PAY-0153"));
            Assert.True(s.Ok, s.Code);
            AssertAcks(rx, (1, 12), (2, 2));
            // What the receiver acks is a valid ack payload as it stands.
            Assert.Equal("01000c000000" + "020002000000", Oracles.Hex(NetProtocol.EncodeAcks(rx.Acks)));
            // The same, compressed (PAY-0154), is the same snapshot; its tick doesn't move the ack.
            var c = rx.Receive(DownFrame("PAY-0154"));
            Assert.True(c.Ok, c.Code);
            Assert.Equal(12u, Assert.IsType<NetSnapshot>(c.Value).Tick);
            AssertAcks(rx, (1, 12), (2, 2));
        }

        [Fact(DisplayName = "Reset (a new connection) forgets the baselines and the event and snapshot acks; event seq restarts at 1")]
        public void ReceiverResetForgetsTheConnection()
        {
            var net = new NetPayloadReceiver(SchemaByName("net"));
            for (uint t = 1; t <= 3; t++) Assert.True(net.Receive(SnapshotFrame(NetStateSnapshot(t, 0, Round(1)), delta: false)).Ok);
            net.Reset();
            Assert.Empty(net.Acks);
            var miss = net.Receive(SnapshotFrame(NetStateSnapshot(4, 3, Unchanged), delta: true));
            Assert.Equal("missing_baseline", miss.Code);
            Assert.Empty(net.Acks);

            var snap = new NetPayloadReceiver(SchemaByName("snap"));
            Assert.True(snap.Receive(DownFrame("PAY-0156")).Ok);
            Assert.True(snap.Receive(DownFrame("PAY-0157")).Ok);
            AssertAcks(snap, (2, 2));
            snap.Reset();
            Assert.Empty(snap.Acks);
            Assert.True(snap.Receive(DownFrame("PAY-0156")).Ok);
            AssertAcks(snap, (2, 1));
        }

        static void AssertAcks(NetPayloadReceiver rx, params (int Channel, uint UpToSeq)[] want)
        {
            var got = rx.Acks.Select(a => (a.Channel, a.UpToSeq)).ToList();
            Assert.Equal(want.ToList(), got);
        }

        static NetFrame DownFrame(string id)
        {
            var f = NetProtocol.DecodeFrame(Oracles.FromHex(Oracles.ById(Vectors, id).GetProperty("hex").GetString()), NetDirection.Down);
            Assert.True(f.Ok, id + ": " + f.Code);
            return f.Value;
        }

        static NetFrame SnapshotFrame(byte[] payload, bool delta) =>
            new NetFrame { Kind = delta ? 3 : 4, Reliable = false, LatestWins = true, Compressed = false, Channel = 1, Seq = 0, From = 0xFFFF, Payload = payload };

        /// <summary>A kind 3/4 payload by hand: tick, baseTick, ackSeq 0,
        /// serverTimeMs 0, stateLen, state; no private part.</summary>
        static byte[] NetStateSnapshot(uint tick, uint baseTick, byte[] state)
        {
            var b = new byte[24 + state.Length];
            BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(0), tick);
            BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(4), baseTick);
            BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(20), (uint)state.Length);
            state.CopyTo(b, 24);
            return b;
        }

        /// <summary>'net' state {players, round}: only `round` present (bit 1), as int(0,1000) in 2 bytes.</summary>
        static byte[] Round(int round) => new byte[] { 0x02, (byte)round, (byte)(round >> 8) };

        /// <summary>'net' state diff: nothing changed, `round` present (as in the bases above).</summary>
        static readonly byte[] Unchanged = { 0x00, 0x02 };

        // ---- schemas -----------------------------------------------------------------------------------------------

        static readonly Dictionary<string, NetPayloadSchema> parsed = new Dictionary<string, NetPayloadSchema>();
        static readonly JsonElement NoFields = JsonDocument.Parse("{}").RootElement.Clone();

        static JsonElement SchemaJson(JsonElement v) => SchemaJson(v.GetProperty("schemaRef").GetString());

        static JsonElement SchemaJson(string name)
        {
            foreach (var line in Oracles.Ops(Vectors, "schema"))
                if (line.GetProperty("name").GetString() == name) return line.GetProperty("schema");
            return Oracles.Json("golden/codegen/" + name + "/schema.json");
        }

        static NetPayloadSchema Schema(JsonElement v) => SchemaByName(v.GetProperty("schemaRef").GetString());

        static NetPayloadSchema SchemaByName(string name)
        {
            lock (parsed)
            {
                if (!parsed.TryGetValue(name, out var s)) parsed[name] = s = NetPayloadSchema.Parse(SchemaJson(name).GetRawText());
                return s;
            }
        }

        static JsonElement Block(JsonElement schema, string name) => schema.TryGetProperty(name, out var f) ? f : NoFields;

        static JsonElement EventFields(JsonElement schema, string ev) =>
            schema.TryGetProperty("events", out var events) && events.TryGetProperty(ev, out var f) ? f : NoFields;

        static string Kind(string type)
        {
            var t = new string(type.Where(c => !char.IsWhiteSpace(c)).ToArray());
            if (t.StartsWith("int(", StringComparison.Ordinal) || t.StartsWith("preset(", StringComparison.Ordinal)) return "int";
            if (t.StartsWith("float(", StringComparison.Ordinal)) return "float";
            if (t.StartsWith("bytes(", StringComparison.Ordinal)) return "bytes";
            if (t.StartsWith("enum[", StringComparison.Ordinal)) return "enum";
            return t;
        }

        // ---- vector JSON → the value model (values) -------------------------------------------------

        static bool TrySnapshot(JsonElement schema, JsonElement s, out NetSnapshot snap)
        {
            snap = null;
            uint ackSeq = 0;
            if (!s.GetProperty("tick").TryGetUInt32(out var tick)) return false;
            if (s.Has("ackSeq") && !s.GetProperty("ackSeq").TryGetUInt32(out ackSeq)) return false;
            snap = new NetSnapshot
            {
                Tick = tick,
                AckSeq = ackSeq,
                ServerTimeMs = s.Has("serverTimeMs") ? s.GetProperty("serverTimeMs").GetDouble() : 0,
                State = (IDictionary<string, object>)ToObject(schema, Block(schema, "state"), s.GetProperty("state")),
                Private = s.Has("private") ? (IDictionary<string, object>)ToObject(schema, Block(schema, "private"), s.GetProperty("private")) : null,
            };
            return true;
        }

        static object ToObject(JsonElement schema, JsonElement fields, JsonElement value)
        {
            if (value.ValueKind != JsonValueKind.Object) return Generic(value);
            var d = new Dictionary<string, object>(StringComparer.Ordinal);
            foreach (var p in value.EnumerateObject())
                d[p.Name] = fields.TryGetProperty(p.Name, out var t) ? ToValue(schema, t, p.Value) : Generic(p.Value);
            return d;
        }

        /// <summary>A vector value as the C# core takes it; a value the type can't hold (a refusal vector's) stays generic.</summary>
        static object ToValue(JsonElement schema, JsonElement type, JsonElement v)
        {
            if (type.ValueKind == JsonValueKind.Object)
            {
                if (type.TryGetProperty("object", out var fields)) return ToObject(schema, fields, v);
                if (type.TryGetProperty("array", out var item) && v.ValueKind == JsonValueKind.Array)
                    return v.EnumerateArray().Select(x => ToValue(schema, item, x)).ToList();
                if (type.TryGetProperty("map", out var val) && v.ValueKind == JsonValueKind.Object)
                {
                    var m = new Dictionary<string, object>(StringComparer.Ordinal);
                    foreach (var p in v.EnumerateObject()) m[p.Name] = ToValue(schema, val, p.Value);
                    return m;
                }
                return Generic(v);
            }
            switch (Kind(type.GetString()))
            {
                case "bool": if (v.ValueKind == JsonValueKind.True || v.ValueKind == JsonValueKind.False) return v.GetBoolean(); break;
                case "int": if (v.TryGetInt32(out var i)) return i; break;
                case "float": if (v.ValueKind == JsonValueKind.Number) return (float)v.GetDouble(); break;
                case "vec2": if (v.Has("x")) return new NetVec2(F(v, "x"), F(v, "y")); break;
                case "vec3": if (v.Has("x")) return new NetVec3(F(v, "x"), F(v, "y"), F(v, "z")); break;
                case "quat": if (v.Has("x")) return new NetQuat(F(v, "x"), F(v, "y"), F(v, "z"), F(v, "w")); break;
                case "enum":
                case "id": if (v.ValueKind == JsonValueKind.String) return v.GetString(); break;
                case "bytes": if (v.Has("$bytes")) return Oracles.FromHex(v.GetProperty("$bytes").GetString()); break;
            }
            return Generic(v);
        }

        static float F(JsonElement v, string name) => (float)v.GetProperty(name).GetDouble();

        static object Generic(JsonElement v)
        {
            switch (v.ValueKind)
            {
                case JsonValueKind.Object:
                    var d = new Dictionary<string, object>(StringComparer.Ordinal);
                    foreach (var p in v.EnumerateObject()) d[p.Name] = Generic(p.Value);
                    return d;
                case JsonValueKind.Array: return v.EnumerateArray().Select(Generic).ToList();
                case JsonValueKind.String: return v.GetString();
                case JsonValueKind.Number: return v.TryGetInt32(out var i) ? (object)i : v.GetDouble();
                case JsonValueKind.True: return true;
                case JsonValueKind.False: return false;
                default: return null;
            }
        }

        /// <summary>A stable text form of a value tree, to see that nobody changed it.</summary>
        static string Dump(object value)
        {
            var sb = new StringBuilder();
            void Walk(object o)
            {
                switch (o)
                {
                    case null: sb.Append("null"); break;
                    case NetSnapshot s:
                        sb.Append("snap(").Append(s.Tick).Append(',').Append(s.BaseTick).Append(',').Append(s.AckSeq).Append(',')
                          .Append(s.ServerTimeMs.ToString("R", CultureInfo.InvariantCulture)).Append(',');
                        Walk(s.State); sb.Append(','); Walk(s.Private); sb.Append(')');
                        break;
                    case IDictionary<string, object> d:
                        sb.Append('{');
                        foreach (var k in d.Keys.OrderBy(k => k, StringComparer.Ordinal)) { sb.Append(k).Append(':'); Walk(d[k]); sb.Append(','); }
                        sb.Append('}');
                        break;
                    case byte[] b: sb.Append("0x").Append(Oracles.Hex(b)); break;
                    case IList<object> l: sb.Append('['); foreach (var x in l) { Walk(x); sb.Append(','); } sb.Append(']'); break;
                    case float f: sb.Append(f.ToString("R", CultureInfo.InvariantCulture)).Append('f'); break;
                    case double f: sb.Append(f.ToString("R", CultureInfo.InvariantCulture)); break;
                    case NetVec2 p: sb.Append("v2(").Append(p.X.ToString("R", CultureInfo.InvariantCulture)).Append(',').Append(p.Y.ToString("R", CultureInfo.InvariantCulture)).Append(')'); break;
                    case NetVec3 p: sb.Append("v3(").Append(p.X.ToString("R", CultureInfo.InvariantCulture)).Append(',').Append(p.Y.ToString("R", CultureInfo.InvariantCulture)).Append(',').Append(p.Z.ToString("R", CultureInfo.InvariantCulture)).Append(')'); break;
                    case NetQuat p: sb.Append("q(").Append(p.X.ToString("R", CultureInfo.InvariantCulture)).Append(',').Append(p.Y.ToString("R", CultureInfo.InvariantCulture)).Append(',').Append(p.Z.ToString("R", CultureInfo.InvariantCulture)).Append(',').Append(p.W.ToString("R", CultureInfo.InvariantCulture)).Append(')'); break;
                    default: sb.Append(o.GetType().Name).Append(':').Append(Convert.ToString(o, CultureInfo.InvariantCulture)); break;
                }
            }
            Walk(value);
            return sb.ToString();
        }

        // ---- comparing results with the vectors ----------------------------------------------------------------------

        /// <summary>For a refusal vector, checks the code and returns false; for an ok one, checks Ok and returns true.</summary>
        static bool ExpectOk(JsonElement expect, bool ok, string code, string id)
        {
            if (expect.GetProperty("ok").GetBoolean())
            {
                Assert.True(ok, id + " was refused: " + code);
                return true;
            }
            Assert.False(ok, id + " was accepted, want " + expect.GetProperty("code").GetString());
            Assert.Equal(expect.GetProperty("code").GetString(), code);
            return false;
        }

        static void Refuses(Action encode, string id)
        {
            try { encode(); }
            catch (Exception e)
            {
                Assert.True(e is ArgumentException || e is NetSchemaException, id + ": threw " + e.GetType().Name + " (want ArgumentException or NetSchemaException): " + e.Message);
                return;
            }
            Assert.Fail(id + " was encoded, want a refusal");
        }

        static void AssertInput(JsonElement schema, JsonElement want, NetInputPayload got, string id)
        {
            Assert.NotNull(got);
            Assert.Equal(want.GetProperty("seq").GetUInt32(), got.Seq);
            Assert.Equal(want.GetProperty("tick").GetUInt32(), got.Tick);
            AssertObject(schema, Block(schema, "inputs"), want.GetProperty("input"), got.Input, id + " input");
        }

        static void AssertEvent(JsonElement schema, JsonElement want, NetEventPayload got, string id)
        {
            Assert.NotNull(got);
            string ev = want.GetProperty("event").GetString();
            Assert.Equal(ev, got.Event);
            AssertObject(schema, EventFields(schema, ev), want.GetProperty("data"), got.Data, id + " data");
        }

        static void AssertSnapshot(JsonElement schema, JsonElement want, NetSnapshot got, string id)
        {
            Assert.NotNull(got);
            Assert.Equal(want.GetProperty("tick").GetUInt32(), got.Tick);
            Assert.Equal(want.GetProperty("baseTick").GetUInt32(), got.BaseTick);
            Assert.Equal(want.GetProperty("ackSeq").GetUInt32(), got.AckSeq);
            Assert.Equal(want.GetProperty("serverTimeMs").GetDouble(), got.ServerTimeMs);
            AssertObject(schema, Block(schema, "state"), want.GetProperty("state"), got.State, id + " state");
            if (want.Has("private")) AssertObject(schema, Block(schema, "private"), want.GetProperty("private"), got.Private, id + " private");
            else Assert.True(got.Private == null, id + ": private should be absent (null)");
        }

        static void AssertObject(JsonElement schema, JsonElement fields, JsonElement want, object got, string where)
        {
            Assert.True(got is IDictionary<string, object>, where + ": want IDictionary<string, object>, got " + got?.GetType().Name);
            var d = (IDictionary<string, object>)got;
            var wantKeys = want.EnumerateObject().Select(p => p.Name).OrderBy(k => k, StringComparer.Ordinal).ToList();
            var gotKeys = d.Keys.OrderBy(k => k, StringComparer.Ordinal).ToList();
            Assert.True(wantKeys.SequenceEqual(gotKeys), where + ": fields [" + string.Join(",", gotKeys) + "], want [" + string.Join(",", wantKeys) + "]");
            foreach (var p in want.EnumerateObject()) AssertValue(schema, fields.GetProperty(p.Name), p.Value, d[p.Name], where + "." + p.Name);
        }

        static void AssertValue(JsonElement schema, JsonElement type, JsonElement want, object got, string where)
        {
            if (type.ValueKind == JsonValueKind.Object)
            {
                if (type.TryGetProperty("object", out var fields)) { AssertObject(schema, fields, want, got, where); return; }
                if (type.TryGetProperty("array", out var item))
                {
                    Assert.True(got is IList<object>, where + ": want IList<object>, got " + got?.GetType().Name);
                    var list = (IList<object>)got;
                    Assert.True(want.GetArrayLength() == list.Count, where + ": " + list.Count + " items, want " + want.GetArrayLength());
                    for (int i = 0; i < list.Count; i++) AssertValue(schema, item, want[i], list[i], where + "[" + i + "]");
                    return;
                }
                var mapType = type.GetProperty("map");
                Assert.True(got is IDictionary<string, object>, where + ": want IDictionary<string, object>, got " + got?.GetType().Name);
                var map = (IDictionary<string, object>)got;
                var wantKeys = want.EnumerateObject().Select(p => p.Name).OrderBy(k => k, StringComparer.Ordinal).ToList();
                Assert.True(wantKeys.SequenceEqual(map.Keys.OrderBy(k => k, StringComparer.Ordinal)), where + ": keys [" + string.Join(",", map.Keys) + "], want [" + string.Join(",", wantKeys) + "]");
                foreach (var p in want.EnumerateObject()) AssertValue(schema, mapType, p.Value, map[p.Name], where + "." + p.Name);
                return;
            }
            string kind = Kind(type.GetString());
            string Msg(string clr) => where + ": want " + clr + ", got " + (got == null ? "null" : got.GetType().Name + " " + got);
            switch (kind)
            {
                case "bool": Assert.True(got is bool b && b == want.GetBoolean(), Msg("bool " + want)); return;
                case "int": Assert.True(got is int i && i == want.GetInt32(), Msg("int " + want)); return;
                case "float":
                    Assert.True(got is float f && Math.Abs(f - want.GetDouble()) <= 1e-6 * Math.Max(1, Math.Abs(want.GetDouble())), Msg("float " + want));
                    return;
                case "vec2": Assert.True(got is NetVec2 p2 && p2.X == F(want, "x") && p2.Y == F(want, "y"), Msg("NetVec2 " + want)); return;
                case "vec3": Assert.True(got is NetVec3 p3 && p3.X == F(want, "x") && p3.Y == F(want, "y") && p3.Z == F(want, "z"), Msg("NetVec3 " + want)); return;
                case "quat": Assert.True(got is NetQuat q && q.X == F(want, "x") && q.Y == F(want, "y") && q.Z == F(want, "z") && q.W == F(want, "w"), Msg("NetQuat " + want)); return;
                case "enum":
                case "id": Assert.True(got is string s && s == want.GetString(), Msg("string " + want)); return;
                case "bytes": Assert.True(got is byte[] bytes && Oracles.Hex(bytes) == want.GetProperty("$bytes").GetString(), Msg("byte[] " + want)); return;
            }
            throw new InvalidOperationException(where + ": type " + type);
        }
    }
}
