// Tests: vectors.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class VectorsTests
    {
        // Ops the C# core runs. Every other op belongs to another side.
        static readonly string[] BridgeOps = { "frame.decode", "frame.encode", "error", "social.chunk" };
        static readonly string[] WireOps = { "batch.encode", "batch.decode", "text.decode", "ack.encode", "ack.decode", "close", "limit" };
        static readonly string[] OtherSides =
        {
            "hello", "control", "scenario", // parent bridge and room hosts (validateControl, acceptHello, state-dependent codes)
            "upgrade", // the room host's subprotocol choice (parseUpgrade); the SDK only offers nf-mp-v<N>
        };

        public static IEnumerable<object[]> FrameDecode => Oracles.Ids("bridge.jsonl", "frame.decode");
        public static IEnumerable<object[]> FrameEncode => Oracles.Ids("bridge.jsonl", "frame.encode");
        public static IEnumerable<object[]> Errors => Oracles.Ids("bridge.jsonl", "error");
        public static IEnumerable<object[]> SocialChunks => Oracles.Ids("bridge.jsonl", "social.chunk");
        public static IEnumerable<object[]> BatchEncode => Oracles.Ids("wire.jsonl", "batch.encode");
        public static IEnumerable<object[]> BatchDecode => Oracles.Ids("wire.jsonl", "batch.decode");
        public static IEnumerable<object[]> TextDecode => Oracles.Ids("wire.jsonl", "text.decode");
        public static IEnumerable<object[]> AckDecode => Oracles.Ids("wire.jsonl", "ack.decode");
        public static IEnumerable<object[]> AckEncode => Oracles.Ids("wire.jsonl", "ack.encode");
        public static IEnumerable<object[]> Closes => Oracles.Ids("wire.jsonl", "close");
        public static IEnumerable<object[]> Limits => Oracles.Ids("wire.jsonl", "limit");

        static NetDirection Dir(JsonElement v) => v.GetProperty("dir").GetString() == "up" ? NetDirection.Up : NetDirection.Down;

        static void AssertFailure<T>(NetResult<T> r, JsonElement expect, string id)
        {
            Assert.False(r.Ok, id + ": expected a refusal");
            Assert.Equal(expect.GetProperty("code").GetString(), r.Code);
        }

        [Fact(DisplayName = "every op in bridge.jsonl and wire.jsonl is classified as the C# core's or another side's")]
        public void EveryOpIsClassified()
        {
            var known = new HashSet<string>(BridgeOps.Concat(WireOps).Concat(OtherSides));
            var ops = Oracles.Jsonl("bridge.jsonl").Concat(Oracles.Jsonl("wire.jsonl"))
                .Select(v => v.GetProperty("op").GetString()).Distinct().ToList();
            Assert.DoesNotContain(ops, op => !known.Contains(op));
            foreach (var op in BridgeOps) Assert.Contains(op, ops);
            foreach (var op in WireOps) Assert.Contains(op, ops);
        }

        [Theory(DisplayName = "data frame decode")]
        [MemberData(nameof(FrameDecode))]
        public void DecodesDataFrames(string id)
        {
            var v = Oracles.ById("bridge.jsonl", id);
            var expect = v.GetProperty("expect");
            var bytes = Oracles.Bytes(v.GetProperty("bytes"));
            var r = v.Has("maxMessageBytes")
                ? NetProtocol.DecodeFrame(bytes, Dir(v), v.GetProperty("maxMessageBytes").GetInt32())
                : NetProtocol.DecodeFrame(bytes, Dir(v));
            if (!expect.GetProperty("ok").GetBoolean()) { AssertFailure(r, expect, id); return; }
            Assert.True(r.Ok, id + ": " + r.Code);
            var want = expect.GetProperty("frame");
            NetFrame f = r.Value;
            Assert.Equal(want.GetProperty("kind").GetInt32(), f.Kind);
            Assert.Equal(want.GetProperty("reliable").GetBoolean(), f.Reliable);
            Assert.Equal(want.GetProperty("latestWins").GetBoolean(), f.LatestWins);
            Assert.Equal(want.GetProperty("compressed").GetBoolean(), f.Compressed);
            Assert.Equal(want.GetProperty("channel").GetInt32(), f.Channel);
            Assert.Equal(want.GetProperty("seq").GetUInt32(), f.Seq);
            if (want.Has("from")) Assert.Equal(want.GetProperty("from").GetInt32(), f.From);
            else Assert.Null(f.From);
            if (want.Has("payload")) Assert.Equal(want.GetProperty("payload").GetString(), Oracles.Hex(f.Payload));
            else Assert.Equal(want.GetProperty("payloadLength").GetInt32(), f.Payload.Length);
        }

        [Theory(DisplayName = "data frame encode (little-endian)")]
        [MemberData(nameof(FrameEncode))]
        public void EncodesDataFrames(string id)
        {
            var v = Oracles.ById("bridge.jsonl", id);
            var fr = v.GetProperty("frame");
            var frame = new NetFrame
            {
                Kind = fr.GetProperty("kind").GetInt32(),
                Reliable = fr.GetProperty("reliable").GetBoolean(),
                LatestWins = fr.GetProperty("latestWins").GetBoolean(),
                Compressed = fr.GetProperty("compressed").GetBoolean(),
                Channel = fr.GetProperty("channel").GetInt32(),
                Seq = fr.GetProperty("seq").GetUInt32(),
                From = fr.Has("from") ? fr.GetProperty("from").GetInt32() : (int?)null,
                Payload = Oracles.FromHex(fr.GetProperty("payload").GetString()),
            };
            Assert.Equal(v.GetProperty("expect").GetProperty("hex").GetString(), Oracles.Hex(NetProtocol.EncodeFrame(frame, Dir(v))));
        }

        [Fact(DisplayName = "encoding a frame the decoder would refuse throws ArgumentException (snapshot going up, channel 0, seq rules)")]
        public void EncodeRefusesInvalidFrames()
        {
            NetFrame Frame(int kind, bool reliable, int channel, uint seq) =>
                new NetFrame { Kind = kind, Reliable = reliable, Channel = channel, Seq = seq, Payload = new byte[] { 1 } };
            Assert.ThrowsAny<ArgumentException>(() => NetProtocol.EncodeFrame(Frame(4, false, 1, 0), NetDirection.Up));
            Assert.ThrowsAny<ArgumentException>(() => NetProtocol.EncodeFrame(Frame(1, false, 0, 0), NetDirection.Up));
            Assert.ThrowsAny<ArgumentException>(() => NetProtocol.EncodeFrame(Frame(2, true, 1, 0), NetDirection.Up));
            Assert.ThrowsAny<ArgumentException>(() => NetProtocol.EncodeFrame(Frame(1, false, 1, 7), NetDirection.Up));
            Assert.ThrowsAny<ArgumentException>(() => NetProtocol.EncodeFrame(
                new NetFrame { Kind = 2, Reliable = true, Channel = 1, Seq = 1, Payload = new byte[NetLimits.MaxMessageBytes + 1] }, NetDirection.Up));
        }

        [Fact(DisplayName = "encode then decode round-trips every valid frame vector")]
        public void FramesRoundTrip()
        {
            foreach (var v in Oracles.Ops("bridge.jsonl", "frame.decode"))
            {
                if (!v.GetProperty("expect").GetProperty("ok").GetBoolean()) continue;
                var bytes = Oracles.Bytes(v.GetProperty("bytes"));
                var r = NetProtocol.DecodeFrame(bytes, Dir(v), v.Has("maxMessageBytes") ? v.GetProperty("maxMessageBytes").GetInt32() : NetLimits.MaxMessageBytes);
                Assert.True(r.Ok, v.GetProperty("id").GetString());
                if (r.Value.Payload.Length > NetLimits.MaxMessageBytes && Dir(v) == NetDirection.Up) continue; // raised-limit vector
                Assert.Equal(Oracles.Hex(bytes), Oracles.Hex(NetProtocol.EncodeFrame(r.Value, Dir(v))));
            }
        }

        [Theory(DisplayName = "room-socket batches, encode (records of [u32 length][frame], 64 KiB cap)")]
        [MemberData(nameof(BatchEncode))]
        public void EncodesBatches(string id)
        {
            var v = Oracles.ById("wire.jsonl", id);
            var frames = v.GetProperty("frames").EnumerateArray().Select(Oracles.Bytes).ToList();
            var r = v.Has("cap") ? NetProtocol.EncodeBatch(frames, v.GetProperty("cap").GetInt32()) : NetProtocol.EncodeBatch(frames);
            var expect = v.GetProperty("expect");
            if (!expect.GetProperty("ok").GetBoolean()) { AssertFailure(r, expect, id); return; }
            Assert.True(r.Ok, id + ": " + r.Code);
            if (expect.Has("messages"))
                Assert.Equal(expect.GetProperty("messages").EnumerateArray().Select(m => m.GetString()), r.Value.Select(Oracles.Hex));
            else
                Assert.Equal(expect.GetProperty("messageLengths").EnumerateArray().Select(m => m.GetInt32()), r.Value.Select(m => m.Length));
        }

        [Theory(DisplayName = "room-socket batches, decode")]
        [MemberData(nameof(BatchDecode))]
        public void DecodesBatches(string id)
        {
            var v = Oracles.ById("wire.jsonl", id);
            var bytes = Oracles.Bytes(v.GetProperty("bytes"));
            var r = v.Has("cap") ? NetProtocol.DecodeBatch(bytes, v.GetProperty("cap").GetInt32()) : NetProtocol.DecodeBatch(bytes);
            var expect = v.GetProperty("expect");
            if (!expect.GetProperty("ok").GetBoolean()) { AssertFailure(r, expect, id); return; }
            Assert.True(r.Ok, id + ": " + r.Code);
            if (expect.Has("frames"))
                Assert.Equal(expect.GetProperty("frames").EnumerateArray().Select(m => m.GetString()), r.Value.Select(Oracles.Hex));
            else
                Assert.Equal(expect.GetProperty("frameLengths").EnumerateArray().Select(m => m.GetInt32()), r.Value.Select(m => m.Length));
        }

        [Theory(DisplayName = "text control messages, 64 KiB of UTF-8, JSON objects only")]
        [MemberData(nameof(TextDecode))]
        public void DecodesText(string id)
        {
            var v = Oracles.ById("wire.jsonl", id);
            var text = Oracles.Text(v.GetProperty("text"));
            var r = v.Has("cap") ? NetProtocol.DecodeText(text, v.GetProperty("cap").GetInt32()) : NetProtocol.DecodeText(text);
            var expect = v.GetProperty("expect");
            if (!expect.GetProperty("ok").GetBoolean()) { AssertFailure(r, expect, id); return; }
            Assert.True(r.Ok, id + ": " + r.Code);
            Assert.Equal(expect.GetProperty("type").GetString(), r.Value);
        }

        [Theory(DisplayName = "ack payloads, decode")]
        [MemberData(nameof(AckDecode))]
        public void DecodesAcks(string id)
        {
            var v = Oracles.ById("wire.jsonl", id);
            var r = NetProtocol.DecodeAcks(Oracles.FromHex(v.GetProperty("hex").GetString()));
            var expect = v.GetProperty("expect");
            if (!expect.GetProperty("ok").GetBoolean()) { AssertFailure(r, expect, id); return; }
            Assert.True(r.Ok, id + ": " + r.Code);
            Assert.Equal(
                expect.GetProperty("acks").EnumerateArray().Select(a => (a.GetProperty("channel").GetInt32(), a.GetProperty("upToSeq").GetUInt32())),
                r.Value.Select(a => (a.Channel, a.UpToSeq)));
        }

        [Theory(DisplayName = "ack payloads, encode")]
        [MemberData(nameof(AckEncode))]
        public void EncodesAcks(string id)
        {
            var v = Oracles.ById("wire.jsonl", id);
            var acks = v.GetProperty("acks").EnumerateArray()
                .Select(a => new NetAck(a.GetProperty("channel").GetInt32(), a.GetProperty("upToSeq").GetUInt32())).ToList();
            Assert.Equal(v.GetProperty("expect").GetProperty("hex").GetString(), Oracles.Hex(NetProtocol.EncodeAcks(acks)));
        }

        [Theory(DisplayName = "close codes and whether to reconnect (1012 and 4009 included)")]
        [MemberData(nameof(Closes))]
        public void ExplainsCloseCodes(string id)
        {
            var v = Oracles.ById("wire.jsonl", id);
            var info = NetProtocol.CloseReason(v.GetProperty("code").GetInt32());
            Assert.Equal(v.GetProperty("expect").GetProperty("reason").GetString(), info.Reason);
            Assert.Equal(v.GetProperty("expect").GetProperty("reconnect").GetBoolean(), info.Reconnect);
        }

        [Theory(DisplayName = "protocol limits")]
        [MemberData(nameof(Limits))]
        public void ExposesLimits(string id)
        {
            var v = Oracles.ById("wire.jsonl", id);
            var name = v.GetProperty("name").GetString();
            var pascal = char.ToUpperInvariant(name[0]) + name.Substring(1);
            var field = typeof(NetLimits).GetField(pascal, System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static);
            Assert.True(field != null, "NetLimits." + pascal + " is missing");
            Assert.Equal(v.GetProperty("value").GetInt64(), Convert.ToInt64(field.GetValue(null)));
        }

        [Theory(DisplayName = "the error table: which codes are retryable")]
        [MemberData(nameof(Errors))]
        public void KnowsErrorCodes(string id)
        {
            var v = Oracles.ById("bridge.jsonl", id);
            var code = v.GetProperty("code").GetString();
            Assert.Contains(code, NetErrors.Codes);
            Assert.Equal(v.GetProperty("retryable").GetBoolean(), NetErrors.IsRetryable(code));
        }

        // SDK 2.0's table is mp.jsonl's: bridge.jsonl's 22, ACCOUNT_EGRESS and the five of the request channel.
        [Fact(DisplayName = "the error table has exactly the vectors' codes")]
        public void ErrorTableIsExact()
        {
            var codes = Oracles.Ops("mp.jsonl", "mp.codes").Single().GetProperty("codes").EnumerateObject().Select(p => p.Name).OrderBy(c => c, StringComparer.Ordinal);
            Assert.Equal(codes, NetErrors.Codes.OrderBy(c => c, StringComparer.Ordinal));
        }

        [Theory(DisplayName = "social payloads are chunked in order, 16 KiB each, capped per kind")]
        [MemberData(nameof(SocialChunks))]
        public void ChunksSocialPayloads(string id)
        {
            var v = Oracles.ById("bridge.jsonl", id);
            int size = v.GetProperty("size").GetInt32();
            var payload = new byte[size];
            for (int i = 0; i < size; i++) payload[i] = (byte)(i * 7 + (i >> 8));
            var r = NetProtocol.ChunkSocialPayload(v.GetProperty("kind").GetString(), payload);
            var expect = v.GetProperty("expect");
            if (!expect.GetProperty("ok").GetBoolean()) { AssertFailure(r, expect, id); return; }
            Assert.True(r.Ok, id + ": " + r.Code);
            Assert.Equal(expect.GetProperty("chunks").EnumerateArray().Select(c => c.GetInt32()), r.Value.Select(c => c.Length));
            Assert.Equal(payload, r.Value.SelectMany(c => c).ToArray());
        }
    }
}
