using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;

namespace NimbleFox.Multiplayer
{
    /// <summary>A kind 1 input: the input's <c>seq</c> (from 1), the estimated server tick and the input block.</summary>
    public sealed class NetInputPayload
    {
        public uint Seq { get; set; }
        public uint Tick { get; set; }
        public IDictionary<string, object> Input { get; set; }
    }

    /// <summary>A kind 2 event the room script sent (<c>room.send</c>).</summary>
    public sealed class NetEventPayload
    {
        public string Event { get; set; }
        public IDictionary<string, object> Data { get; set; }
    }

    /// <summary>
    /// A level-2 snapshot (kind 4 full, kind 3 delta): the player's view of <c>state</c> and its <c>private</c> block.
    /// Absent fields are missing keys. <see cref="Private"/> is null when there is none.
    /// </summary>
    public sealed class NetSnapshot
    {
        public uint Tick { get; set; }
        public uint BaseTick { get; set; }
        public uint AckSeq { get; set; }
        public double ServerTimeMs { get; set; }
        public IDictionary<string, object> State { get; set; }
        public IDictionary<string, object> Private { get; set; }
    }

    /// <summary>
    /// A kind 4 JSON snapshot: the full snapshot of a room without a schema. <see cref="State"/> and
    /// <see cref="Private"/> are <see cref="NetJson"/> values; <see cref="Private"/> is null when absent or JSON null,
    /// and <see cref="HasPrivate"/> says which. There are no JSON deltas, so <see cref="BaseTick"/> is always 0.
    /// </summary>
    public sealed class NetJsonSnapshot
    {
        public uint Tick { get; set; }
        public uint BaseTick { get; set; }
        public uint AckSeq { get; set; }
        public double ServerTimeMs { get; set; }
        public object State { get; set; }
        public object Private { get; set; }
        public bool HasPrivate { get; set; }
    }

    /// <summary>A kind 2 JSON event: one the room's schema doesn't declare, or any event of a room without one.</summary>
    public sealed class NetJsonEvent
    {
        public string Event { get; set; }
        public object Data { get; set; }
    }

    /// <summary>
    /// Level-2 payloads ("Level-2 payloads"), byte for byte as the TS protocol: inputs, events,
    /// full snapshots whose objects start with a presence bitmap, minimal deltas against a baseline, raw-DEFLATE
    /// compression and whole frames. Values are the tree of the SDK's: dictionaries for objects and
    /// maps, lists for arrays, and int, float, bool, string, byte[] and NetVec2/3/NetQuat leaves. Decoders never throw;
    /// encoders throw for anything a decoder would refuse. Decoded trees may share unchanged parts with their base.
    /// </summary>
    public static class NetPayload
    {
        const int HeaderBytes = 24;
        public const string MissingBaseline = "missing_baseline";

        /// <summary>A JSON payload fits an uncompressed frame: the 64 KiB cap less the 10-byte down header.</summary>
        public const int JsonPayloadMaxBytes = 65526;

        // ---- inputs and events --------------------------------------------------------------------------------------

        /// <summary>Kind 1: <c>[seq u32 ≥ 1][tick u32][inputs, every field]</c>.</summary>
        public static byte[] EncodeInput(NetPayloadSchema schema, uint seq, uint tick, IDictionary<string, object> input)
        {
            if (schema == null) throw new ArgumentNullException(nameof(schema));
            if (seq == 0) throw new ArgumentOutOfRangeException(nameof(seq), "input seq starts at 1");
            var w = new NetWriter();
            w.WriteU32(seq);
            w.WriteU32(tick);
            WriteWhole(schema.Inputs, input, w);
            return w.ToArray();
        }

        public static NetResult<NetInputPayload> DecodeInput(NetPayloadSchema schema, byte[] bytes)
        {
            try
            {
                var r = new NetReader(bytes);
                uint seq = U32(r), tick = U32(r);
                if (seq == 0) return NetResult<NetInputPayload>.Failure(NetErrors.BadRequest);
                var input = (IDictionary<string, object>)ReadWhole(schema.Inputs, r);
                if (!r.AtEnd) return NetResult<NetInputPayload>.Failure(NetErrors.BadRequest);
                return NetResult<NetInputPayload>.Success(new NetInputPayload { Seq = seq, Tick = tick, Input = input });
            }
            catch (Exception)
            {
                return NetResult<NetInputPayload>.Failure(NetErrors.BadRequest);
            }
        }

        /// <summary>Kind 2: <c>[event: u8 length + ASCII][the event's fields, every one]</c>.</summary>
        public static byte[] EncodeEvent(NetPayloadSchema schema, string eventName, IDictionary<string, object> data)
        {
            if (schema == null) throw new ArgumentNullException(nameof(schema));
            if (eventName == null || !schema.Events.TryGetValue(eventName, out var fields)) throw new ArgumentException("not a schema event: " + eventName, nameof(eventName));
            var w = new NetWriter();
            w.WriteId(eventName);
            WriteWhole(fields, data, w);
            return w.ToArray();
        }

        public static NetResult<NetEventPayload> DecodeEvent(NetPayloadSchema schema, byte[] bytes)
        {
            try
            {
                var r = new NetReader(bytes);
                string name = r.ReadId();
                if (!schema.Events.TryGetValue(name, out var fields)) return NetResult<NetEventPayload>.Failure(NetErrors.BadRequest);
                var data = (IDictionary<string, object>)ReadWhole(fields, r);
                if (!r.AtEnd) return NetResult<NetEventPayload>.Failure(NetErrors.BadRequest);
                return NetResult<NetEventPayload>.Success(new NetEventPayload { Event = name, Data = data });
            }
            catch (Exception)
            {
                return NetResult<NetEventPayload>.Failure(NetErrors.BadRequest);
            }
        }

        // ---- snapshots ----------------------------------------------------------------------------------------------

        /// <summary>
        /// The kind 4 payload, or with <paramref name="baseline"/> (only its Tick, State and Private are read) the
        /// minimal kind 3 delta against it: <c>[tick][baseTick][ackSeq][serverTimeMs f64][stateLen][state][private]</c>.
        /// </summary>
        public static byte[] EncodeSnapshot(NetPayloadSchema schema, NetSnapshot snapshot, NetSnapshot baseline = null)
        {
            if (schema == null) throw new ArgumentNullException(nameof(schema));
            if (snapshot == null) throw new ArgumentNullException(nameof(snapshot));
            double t = snapshot.ServerTimeMs;
            if (snapshot.Tick == 0 || double.IsNaN(t) || double.IsInfinity(t) || t < 0) throw new ArgumentException("snapshot header: tick ≥ 1, serverTimeMs finite and ≥ 0", nameof(snapshot));
            bool withPrivate = snapshot.Private != null;
            if (withPrivate && !schema.HasPrivateBlock) throw new ArgumentException("private without a private block", nameof(snapshot));

            var state = new NetWriter();
            var priv = new NetWriter();
            if (baseline == null)
            {
                WritePart(schema.State, snapshot.State, state);
                if (withPrivate) WritePart(schema.Private, snapshot.Private, priv);
            }
            else
            {
                if (baseline.Tick == 0 || baseline.Tick >= snapshot.Tick) throw new ArgumentException("the base's tick is before the snapshot's", nameof(baseline));
                WriteDiff(schema.State, baseline.State, snapshot.State, state);
                if (!withPrivate)
                {
                    if (baseline.Private != null) throw new ArgumentException("a delta can't remove private: send a full snapshot", nameof(snapshot));
                }
                else
                {
                    bool same = baseline.Private != null && Part(schema.Private, baseline.Private).SameBytes(Part(schema.Private, snapshot.Private));
                    // An empty private part means "as in the base".
                    if (!same) WriteDiff(schema.Private, baseline.Private ?? new Dictionary<string, object>(), snapshot.Private, priv);
                }
            }
            var w = new NetWriter();
            w.WriteU32(snapshot.Tick);
            w.WriteU32(baseline == null ? 0 : baseline.Tick);
            w.WriteU32(snapshot.AckSeq);
            w.WriteF64(t);
            w.WriteU32((uint)state.Length);
            w.Append(state);
            w.Append(priv);
            return w.ToArray();
        }

        /// <summary>
        /// Decodes a kind 4 or kind 3 payload, checked in order: the header and <c>stateLen</c> (BAD_REQUEST), then a
        /// delta's base (<c>missing_baseline</c> unless <paramref name="baseline"/> gives the snapshot of that tick), then
        /// the body (BAD_REQUEST). The base is never changed.
        /// </summary>
        public static NetResult<NetSnapshot> DecodeSnapshot(NetPayloadSchema schema, int kind, byte[] bytes, Func<uint, NetSnapshot> baseline = null)
        {
            var bad = NetResult<NetSnapshot>.Failure(NetErrors.BadRequest);
            if (schema == null || bytes == null || bytes.Length < HeaderBytes || (kind != 3 && kind != 4)) return bad;
            uint tick = LeU32(bytes, 0), baseTick = LeU32(bytes, 4), ackSeq = LeU32(bytes, 8), stateLength = LeU32(bytes, 20);
            double serverTimeMs = BitConverter.Int64BitsToDouble((long)((ulong)LeU32(bytes, 12) | (ulong)LeU32(bytes, 16) << 32));
            if (tick == 0 || double.IsNaN(serverTimeMs) || double.IsInfinity(serverTimeMs) || serverTimeMs < 0) return bad;
            if (kind == 4 ? baseTick != 0 : !(baseTick > 0 && baseTick < tick)) return bad;
            if (HeaderBytes + (long)stateLength > bytes.Length) return bad;
            int stateEnd = HeaderBytes + (int)stateLength;

            try
            {
                NetSnapshot base_ = null;
                if (kind == 3)
                {
                    base_ = baseline?.Invoke(baseTick); // a lookup that throws is BAD_REQUEST, as in TS
                    if (base_ == null || base_.Tick != baseTick) return NetResult<NetSnapshot>.Failure(MissingBaseline);
                }
                var snap = new NetSnapshot { Tick = tick, BaseTick = baseTick, AckSeq = ackSeq, ServerTimeMs = serverTimeMs };
                var r = new NetReader(bytes, HeaderBytes, stateEnd);
                snap.State = (IDictionary<string, object>)(kind == 4 ? ReadPart(schema.State, r) : ReadDiff(schema.State, base_.State, r));
                if (!r.AtEnd) return bad;
                if (stateEnd < bytes.Length)
                {
                    if (!schema.HasPrivateBlock) return bad;
                    var p = new NetReader(bytes, stateEnd, bytes.Length);
                    snap.Private = (IDictionary<string, object>)(kind == 4
                        ? ReadPart(schema.Private, p)
                        : ReadDiff(schema.Private, base_.Private ?? new Dictionary<string, object>(), p));
                    if (!p.AtEnd) return bad;
                }
                else if (kind == 3) snap.Private = base_.Private;
                return NetResult<NetSnapshot>.Success(snap);
            }
            catch (Exception)
            {
                return bad;
            }
        }

        // ---- compression and frames ---------------------------------------------------------------------------------

        /// <summary>Raw DEFLATE (RFC 1951); TOO_LARGE as soon as the output would pass <paramref name="maxBytes"/>.</summary>
        public static NetResult<byte[]> Inflate(byte[] bytes, int maxBytes = NetLimits.RoomFrameCapBytes) => Inflater.Run(bytes, maxBytes);

        /// <summary>
        /// A level-2 frame's payload, <paramref name="frame"/> as <see cref="NetProtocol.DecodeFrame"/> returns it: up
        /// kind 1 → <see cref="NetInputPayload"/>, up kind 5 → the acks, down kind 2 → <see cref="NetEventPayload"/>
        /// or <see cref="NetJsonEvent"/>, down kinds 3 and 4 → <see cref="NetSnapshot"/> or <see cref="NetJsonSnapshot"/>,
        /// inflating compressed down frames first. <paramref name="schema"/> is null for a room without a schema,
        /// whose snapshots and events are JSON. Checked in order, each refusal ending it: the kind and direction
        /// (and a compressed up frame); the JSON flag on anything but a down kind 2 or 4; the form against the schema;
        /// inflating; the payload. Anything else is BAD_REQUEST.
        /// </summary>
        public static NetResult<object> DecodeFramePayload(NetPayloadSchema schema, NetFrame frame, NetDirection direction, Func<uint, NetSnapshot> baseline = null)
        {
            var bad = NetResult<object>.Failure(NetErrors.BadRequest);
            if (frame == null || frame.Payload == null) return bad;
            bool up = direction == NetDirection.Up;
            int kind = frame.Kind;
            if (up ? kind != 1 && kind != 5 : kind < 2 || kind > 4) return bad;
            if (frame.Compressed && up) return bad;
            bool json = frame.Json;
            if (json && (up || (kind != 2 && kind != 4))) return bad;
            if (json && kind == 4 && schema != null) return bad; // a room with a schema gets binary snapshots
            if (!json && kind != 5 && schema == null) return bad; // without a schema only JSON payloads decode
            var payload = frame.Payload;
            if (frame.Compressed)
            {
                var inflated = Inflate(payload, json ? JsonPayloadMaxBytes : NetLimits.RoomFrameCapBytes);
                if (!inflated.Ok) return NetResult<object>.Failure(inflated.Code);
                payload = inflated.Value;
            }
            if (up) return kind == 1 ? Box(DecodeInput(schema, payload)) : Box(NetProtocol.DecodeAcks(payload));
            if (json) return kind == 2 ? DecodeJsonEvent(schema, payload) : DecodeJsonSnapshot(payload);
            if (kind == 2) return Box(DecodeEvent(schema, payload));
            return Box(DecodeSnapshot(schema, kind, payload, baseline));
        }

        // ---- JSON bodies ---------------------------------------------------------------------------------

        static NetResult<object> DecodeJsonSnapshot(byte[] bytes)
        {
            var bad = NetResult<object>.Failure(NetErrors.BadRequest);
            if (bytes.Length > JsonPayloadMaxBytes) return NetResult<object>.Failure(NetErrors.TooLarge);
            if (bytes.Length < HeaderBytes) return bad;
            uint tick = LeU32(bytes, 0), baseTick = LeU32(bytes, 4), ackSeq = LeU32(bytes, 8), stateLength = LeU32(bytes, 20);
            double serverTimeMs = BitConverter.Int64BitsToDouble((long)((ulong)LeU32(bytes, 12) | (ulong)LeU32(bytes, 16) << 32));
            if (tick == 0 || double.IsNaN(serverTimeMs) || double.IsInfinity(serverTimeMs) || serverTimeMs < 0) return bad;
            if (baseTick != 0) return bad; // JSON snapshots are full
            if (HeaderBytes + (long)stateLength > bytes.Length) return bad;
            int stateEnd = HeaderBytes + (int)stateLength;
            if (stateLength == 0 || !NetJson.TryParse(bytes, HeaderBytes, (int)stateLength, out var state)) return bad;
            var snap = new NetJsonSnapshot { Tick = tick, AckSeq = ackSeq, ServerTimeMs = serverTimeMs, State = state };
            if (stateEnd < bytes.Length)
            {
                if (!NetJson.TryParse(bytes, stateEnd, bytes.Length - stateEnd, out var priv)) return bad;
                snap.Private = priv;
                snap.HasPrivate = true;
            }
            return NetResult<object>.Success(snap);
        }

        static NetResult<object> DecodeJsonEvent(NetPayloadSchema schema, byte[] bytes)
        {
            var bad = NetResult<object>.Failure(NetErrors.BadRequest);
            if (bytes.Length > JsonPayloadMaxBytes) return NetResult<object>.Failure(NetErrors.TooLarge);
            if (bytes.Length == 0) return bad;
            int n = bytes[0];
            if (1 + n > bytes.Length || n == 0 || n > 64) return bad;
            var chars = new char[n];
            for (int i = 0; i < n; i++)
            {
                char c = (char)bytes[1 + i];
                bool id = c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == ':' || c == '-';
                if (!id) return bad;
                chars[i] = c;
            }
            string name = new string(chars);
            if (name == "__proto__" || name == "constructor" || name == "prototype") return bad;
            if (schema != null && schema.Events.ContainsKey(name)) return bad; // a declared event travels in its binary form
            if (1 + n == bytes.Length || !NetJson.TryParse(bytes, 1 + n, bytes.Length - 1 - n, out var data)) return bad;
            return NetResult<object>.Success(new NetJsonEvent { Event = name, Data = data });
        }

        static NetResult<object> Box<T>(NetResult<T> r) => r.Ok ? NetResult<object>.Success(r.Value) : NetResult<object>.Failure(r.Code);

        static uint U32(NetReader r) => r.ReadRawByte() | (uint)r.ReadRawByte() << 8 | (uint)r.ReadRawByte() << 16 | (uint)r.ReadRawByte() << 24;
        static uint LeU32(byte[] b, int at) => b[at] | (uint)b[at + 1] << 8 | (uint)b[at + 2] << 16 | (uint)b[at + 3] << 24;

        // ---- whole values (inputs, events: every object field present) ---------------------------------------------

        static void WriteWhole(PayloadType t, object v, NetWriter w)
        {
            if (!Valid(t, v)) throw new NetSchemaException("the value doesn't match the schema");
            Write(t, v, w);
        }

        /// <summary>Whether <paramref name="v"/> is a whole value of <paramref name="t"/>: every object field present.</summary>
        static bool Valid(PayloadType t, object v)
        {
            switch (t.Kind)
            {
                case PayloadKind.Array:
                    if (!(v is IList<object> items) || items.Count > t.Max) return false;
                    foreach (var x in items) if (!Valid(t.Item, x)) return false;
                    return true;
                case PayloadKind.Map:
                    if (!IsMap(t, v)) return false;
                    foreach (var kv in (IDictionary<string, object>)v) if (!Valid(t.Item, kv.Value)) return false;
                    return true;
                case PayloadKind.Object:
                    if (!(v is IDictionary<string, object> obj) || obj.Count != t.Names.Length) return false;
                    for (int i = 0; i < t.Names.Length; i++)
                        if (!obj.TryGetValue(t.Names[i], out var x) || !Valid(t.Fields[i], x)) return false;
                    return true;
                default:
                    return ValidLeaf(t, v);
            }
        }

        static bool IsMap(PayloadType t, object v)
        {
            if (!(v is IDictionary<string, object> map) || map.Count > t.Max) return false;
            foreach (var k in map.Keys) if (!NetCodec.IsId(k) || !NetCodec.IsMapKey(k)) return false;
            return true;
        }

        static bool Finite(float f) => !float.IsNaN(f) && !float.IsInfinity(f);

        static bool ValidLeaf(PayloadType t, object v)
        {
            switch (t.Kind)
            {
                case PayloadKind.Bool: return v is bool;
                case PayloadKind.Int: return v is int i && i >= t.Lo && i <= t.Hi;
                case PayloadKind.Float:
                    if (!(v is float f) || !Finite(f)) return false;
                    double q = Math.Floor(f / t.Precision + 0.5);
                    return q >= int.MinValue && q <= int.MaxValue;
                case PayloadKind.Vec2: return v is NetVec2 a && Finite(a.X) && Finite(a.Y);
                case PayloadKind.Vec3: return v is NetVec3 b && Finite(b.X) && Finite(b.Y) && Finite(b.Z);
                case PayloadKind.Quat: return v is NetQuat c && Finite(c.X) && Finite(c.Y) && Finite(c.Z) && Finite(c.W);
                case PayloadKind.Enum: return v is string e && Array.IndexOf(t.Members, e) >= 0;
                case PayloadKind.Id: return v is string id && NetCodec.IsId(id);
                case PayloadKind.Bytes: return v is byte[] bytes && bytes.Length <= t.Max;
                default: return false;
            }
        }

        /// <summary>Writes a valid whole value (encodeValue): fields in name order, map keys ascending.</summary>
        static void Write(PayloadType t, object v, NetWriter w)
        {
            switch (t.Kind)
            {
                case PayloadKind.Array:
                    var items = (IList<object>)v;
                    w.WriteCount(items.Count, t.Max);
                    foreach (var x in items) Write(t.Item, x, w);
                    return;
                case PayloadKind.Map:
                    var map = (IDictionary<string, object>)v;
                    w.WriteCount(map.Count, t.Max);
                    foreach (var k in SortedKeys(map)) { w.WriteId(k); Write(t.Item, map[k], w); }
                    return;
                case PayloadKind.Object:
                    var obj = (IDictionary<string, object>)v;
                    for (int i = 0; i < t.Names.Length; i++) Write(t.Fields[i], obj[t.Names[i]], w);
                    return;
                default:
                    WriteLeaf(t, v, w);
                    return;
            }
        }

        static void WriteLeaf(PayloadType t, object v, NetWriter w)
        {
            switch (t.Kind)
            {
                case PayloadKind.Bool: w.WriteBool((bool)v); return;
                case PayloadKind.Int: w.WriteInt((int)v, t.Lo, t.Hi); return;
                case PayloadKind.Float: w.WriteQuantized((float)v, t.Precision); return;
                case PayloadKind.Vec2: w.WriteVec2((NetVec2)v); return;
                case PayloadKind.Vec3: w.WriteVec3((NetVec3)v); return;
                case PayloadKind.Quat: w.WriteQuat((NetQuat)v); return;
                case PayloadKind.Enum: w.WriteEnum(Array.IndexOf(t.Members, (string)v), t.Members.Length); return;
                case PayloadKind.Id: w.WriteId((string)v); return;
                case PayloadKind.Bytes: w.WriteBytes((byte[])v, t.Max); return;
            }
        }

        static object ReadWhole(PayloadType t, NetReader r)
        {
            switch (t.Kind)
            {
                case PayloadKind.Array:
                    {
                        int n = r.ReadCount(t.Max);
                        var items = new List<object>(n);
                        for (int i = 0; i < n; i++) items.Add(ReadWhole(t.Item, r));
                        return new ReadOnlyCollection<object>(items);
                    }
                case PayloadKind.Map:
                    {
                        int n = r.ReadCount(t.Max);
                        var map = new Dictionary<string, object>(n, StringComparer.Ordinal);
                        string key = null;
                        for (int i = 0; i < n; i++) { key = r.ReadMapKey(key); map[key] = ReadWhole(t.Item, r); }
                        return ReadOnly(map);
                    }
                case PayloadKind.Object:
                    {
                        var values = new object[t.Names.Length];
                        for (int i = 0; i < values.Length; i++) values[i] = ReadWhole(t.Fields[i], r);
                        return new ObjectValue(t.Names, values);
                    }
                default:
                    return ReadLeaf(t, r);
            }
        }

        static object ReadLeaf(PayloadType t, NetReader r)
        {
            switch (t.Kind)
            {
                case PayloadKind.Bool: return r.ReadBool() ? True : False;
                case PayloadKind.Int: return Boxed(r.ReadInt(t.Lo, t.Hi));
                case PayloadKind.Float: return r.ReadQuantized(t.Precision);
                case PayloadKind.Vec2: return r.ReadVec2();
                case PayloadKind.Vec3: return r.ReadVec3();
                case PayloadKind.Quat: return r.ReadQuat();
                case PayloadKind.Enum: return t.Members[r.ReadEnum(t.Members.Length)];
                case PayloadKind.Id: return r.ReadId();
                case PayloadKind.Bytes: return r.ReadBytes(t.Max);
                default: throw new NetSchemaException("not a leaf");
            }
        }

        // ---- partial values (snapshots: every object starts with a presence bitmap) ---------------------------------

        static void WriteBitmap(NetWriter w, bool[] bits)
        {
            for (int i = 0; i < bits.Length; i += 8)
            {
                int b = 0;
                for (int j = 0; j < 8 && i + j < bits.Length; j++) if (bits[i + j]) b |= 1 << j;
                w.WriteRawByte((byte)b);
            }
        }

        /// <summary>A presence or changed bitmap, read in place (no allocation per object).</summary>
        readonly struct Bitmap
        {
            readonly byte[] bytes;
            readonly int at;

            public Bitmap(NetReader r, int n)
            {
                at = r.Take((n + 7) / 8, out bytes);
                if (n % 8 != 0 && bytes[at + n / 8] >> (n % 8) != 0) throw new NetSchemaException("bitmap bits past the last field");
            }

            public bool this[int i] => (bytes[at + (i >> 3)] >> (i & 7) & 1) == 1;
        }

        static IDictionary<string, object> CheckObject(PayloadType t, object v)
        {
            if (!(v is IDictionary<string, object> obj)) throw new NetSchemaException("an object value is a dictionary");
            foreach (var k in obj.Keys) if (t.IndexOf(k) < 0) throw new NetSchemaException("undeclared field " + k);
            return obj;
        }

        static NetWriter Part(PayloadType t, object v)
        {
            var w = new NetWriter();
            WritePart(t, v, w);
            return w;
        }

        static void WritePart(PayloadType t, object v, NetWriter w)
        {
            switch (t.Kind)
            {
                case PayloadKind.Array:
                    if (!(v is IList<object> items) || items.Count > t.Max) throw new NetSchemaException("an array value of at most " + t.Max);
                    w.WriteVarUInt((uint)items.Count);
                    foreach (var x in items) WritePart(t.Item, x, w);
                    return;
                case PayloadKind.Map:
                    if (!IsMap(t, v)) throw new NetSchemaException("a map value of at most " + t.Max + " id keys");
                    var map = (IDictionary<string, object>)v;
                    w.WriteVarUInt((uint)map.Count);
                    foreach (var k in SortedKeys(map)) { w.WriteId(k); WritePart(t.Item, map[k], w); }
                    return;
                case PayloadKind.Object:
                    var obj = CheckObject(t, v);
                    var present = new bool[t.Names.Length];
                    for (int i = 0; i < present.Length; i++) present[i] = obj.ContainsKey(t.Names[i]);
                    WriteBitmap(w, present);
                    for (int i = 0; i < present.Length; i++) if (present[i]) WritePart(t.Fields[i], obj[t.Names[i]], w);
                    return;
                default:
                    WriteWhole(t, v, w);
                    return;
            }
        }

        static object ReadPart(PayloadType t, NetReader r)
        {
            switch (t.Kind)
            {
                case PayloadKind.Array:
                    {
                        int n = r.ReadCount(t.Max);
                        var items = new List<object>(n);
                        for (int i = 0; i < n; i++) items.Add(ReadPart(t.Item, r));
                        return new ReadOnlyCollection<object>(items);
                    }
                case PayloadKind.Map:
                    {
                        int n = r.ReadCount(t.Max);
                        var map = new Dictionary<string, object>(n, StringComparer.Ordinal);
                        string key = null;
                        for (int i = 0; i < n; i++) { key = r.ReadMapKey(key); map[key] = ReadPart(t.Item, r); }
                        return ReadOnly(map);
                    }
                case PayloadKind.Object:
                    {
                        var bits = new Bitmap(r, t.Names.Length);
                        var values = new object[t.Names.Length];
                        for (int i = 0; i < values.Length; i++) if (bits[i]) values[i] = ReadPart(t.Fields[i], r);
                        return new ObjectValue(t.Names, values);
                    }
                default:
                    return ReadLeaf(t, r);
            }
        }

        // ---- diffs (kind 3): minimal, and checked against the bytes left -------------------------------------------

        static void WriteDiff(PayloadType t, object baseValue, object next, NetWriter w)
        {
            switch (t.Kind)
            {
                case PayloadKind.Object:
                    {
                        var b = baseValue as IDictionary<string, object> ?? throw new ArgumentException("the base isn't an object here");
                        var n = CheckObject(t, next);
                        int count = t.Names.Length;
                        var changed = new bool[count];
                        var present = new bool[count];
                        var body = new NetWriter();
                        for (int i = 0; i < count; i++)
                        {
                            string k = t.Names[i];
                            var f = t.Fields[i];
                            bool inNext = n.TryGetValue(k, out var nv), inBase = b.TryGetValue(k, out var bv);
                            present[i] = inNext;
                            changed[i] = inBase != inNext || (inNext && !Part(f, bv).SameBytes(Part(f, nv)));
                            if (!changed[i] || !inNext) continue;
                            if (inBase && f.IsContainer) WriteDiff(f, bv, nv, body);
                            else WritePart(f, nv, body);
                        }
                        WriteBitmap(w, changed);
                        WriteBitmap(w, present);
                        w.Append(body);
                        return;
                    }
                case PayloadKind.Array:
                    {
                        var b = baseValue as IList<object> ?? throw new ArgumentException("the base isn't an array here");
                        if (!(next is IList<object> n) || n.Count > t.Max) throw new NetSchemaException("an array value of at most " + t.Max);
                        var body = new NetWriter();
                        int entries = 0, previous = -1;
                        for (int j = 0; j < n.Count; j++)
                        {
                            NetWriter item;
                            if (j < b.Count)
                            {
                                if (Part(t.Item, b[j]).SameBytes(Part(t.Item, n[j]))) continue;
                                if (t.Item.IsContainer)
                                {
                                    item = new NetWriter();
                                    WriteDiff(t.Item, b[j], n[j], item);
                                }
                                else item = Part(t.Item, n[j]);
                            }
                            else item = Part(t.Item, n[j]);
                            body.WriteVarUInt((uint)(j - previous - 1));
                            body.Append(item);
                            previous = j;
                            entries++;
                        }
                        w.WriteVarUInt((uint)n.Count);
                        w.WriteVarUInt((uint)entries);
                        w.Append(body);
                        return;
                    }
                case PayloadKind.Map:
                    {
                        var b = baseValue as IDictionary<string, object> ?? throw new ArgumentException("the base isn't a map here");
                        if (!IsMap(t, next)) throw new NetSchemaException("a map value of at most " + t.Max + " id keys");
                        var n = (IDictionary<string, object>)next;
                        var removed = new List<string>();
                        foreach (var k in b.Keys) if (!n.ContainsKey(k)) removed.Add(k);
                        removed.Sort(StringComparer.Ordinal);
                        var body = new NetWriter();
                        int count = 0;
                        foreach (var k in SortedKeys(n))
                        {
                            bool inBase = b.TryGetValue(k, out var bv);
                            if (inBase && Part(t.Item, bv).SameBytes(Part(t.Item, n[k]))) continue;
                            body.WriteId(k);
                            if (inBase && t.Item.IsContainer) WriteDiff(t.Item, bv, n[k], body);
                            else WritePart(t.Item, n[k], body);
                            count++;
                        }
                        w.WriteVarUInt((uint)removed.Count);
                        foreach (var k in removed) w.WriteId(k);
                        w.WriteVarUInt((uint)count);
                        w.Append(body);
                        return;
                    }
                default:
                    throw new ArgumentException("leaves are never diffed");
            }
        }

        /// <summary>Applies a diff to the base, which is never changed; unchanged parts are shared with it.</summary>
        static object ReadDiff(PayloadType t, object baseValue, NetReader r)
        {
            switch (t.Kind)
            {
                case PayloadKind.Object:
                    {
                        var b = baseValue as IDictionary<string, object> ?? throw new NetSchemaException("the base isn't an object here");
                        int count = t.Names.Length;
                        var changed = new Bitmap(r, count);
                        var present = new Bitmap(r, count);
                        var values = new object[count];
                        for (int i = 0; i < count; i++)
                        {
                            bool inBase = b.TryGetValue(t.Names[i], out var bv);
                            if (!changed[i])
                            {
                                if (present[i] != inBase) throw new NetSchemaException("an unchanged field's presence differs from the base");
                                if (present[i]) values[i] = bv;
                            }
                            else if (present[i]) values[i] = inBase && t.Fields[i].IsContainer ? ReadDiff(t.Fields[i], bv, r) : ReadPart(t.Fields[i], r);
                        }
                        return new ObjectValue(t.Names, values);
                    }
                case PayloadKind.Array:
                    {
                        var b = baseValue as IList<object> ?? throw new NetSchemaException("the base isn't an array here");
                        uint n = r.ReadVarUInt();
                        if (n > t.Max) throw new NetSchemaException("count over max");
                        // Every index past the base needs an entry of at least one byte.
                        if (n > (long)b.Count + r.Remaining) throw new NetSchemaException("count over the bytes left");
                        int k = r.ReadCount((int)n);
                        var items = new List<object>((int)n);
                        for (int j = 0; j < n; j++) items.Add(j < b.Count ? b[j] : null);
                        long previous = -1;
                        int appended = 0;
                        for (int e = 0; e < k; e++)
                        {
                            long j = previous + 1 + r.ReadVarUInt();
                            if (j >= n) throw new NetSchemaException("index past the new count");
                            int at = (int)j;
                            items[at] = at < b.Count && t.Item.IsContainer ? ReadDiff(t.Item, b[at], r) : ReadPart(t.Item, r);
                            if (at >= b.Count) appended++;
                            previous = j;
                        }
                        if (n > b.Count && appended != n - b.Count) throw new NetSchemaException("an appended index is missing");
                        return new ReadOnlyCollection<object>(items);
                    }
                case PayloadKind.Map:
                    {
                        var b = baseValue as IDictionary<string, object> ?? throw new NetSchemaException("the base isn't a map here");
                        int removedCount = r.ReadCount((int)Math.Min(int.MaxValue, (long)t.Max + b.Count));
                        var removed = new HashSet<string>(StringComparer.Ordinal);
                        string key = null;
                        for (int i = 0; i < removedCount; i++)
                        {
                            key = r.ReadMapKey(key);
                            if (!b.ContainsKey(key)) throw new NetSchemaException("removed key not in the base");
                            removed.Add(key);
                        }
                        var map = new Dictionary<string, object>(b.Count, StringComparer.Ordinal);
                        foreach (var kv in b) if (!removed.Contains(kv.Key)) map[kv.Key] = kv.Value;
                        int changedCount = r.ReadCount(int.MaxValue);
                        key = null;
                        for (int i = 0; i < changedCount; i++)
                        {
                            key = r.ReadMapKey(key);
                            if (removed.Contains(key)) throw new NetSchemaException("a key both removed and changed");
                            map[key] = b.TryGetValue(key, out var bv) && t.Item.IsContainer ? ReadDiff(t.Item, bv, r) : ReadPart(t.Item, r);
                        }
                        if (map.Count > t.Max) throw new NetSchemaException("count over max");
                        return ReadOnly(map);
                    }
                default:
                    throw new NetSchemaException("leaves are never diffed");
            }
        }

        // Boxed leaves are immutable, so small ints and the two bools are boxed once and shared.
        static readonly object True = true, False = false;
        static readonly object[] smallInts = BoxSmallInts();
        const int SmallIntMin = -128, SmallIntMax = 1023;

        static object[] BoxSmallInts()
        {
            var boxes = new object[SmallIntMax - SmallIntMin + 1];
            for (int i = 0; i < boxes.Length; i++) boxes[i] = SmallIntMin + i;
            return boxes;
        }

        static object Boxed(int v) => v >= SmallIntMin && v <= SmallIntMax ? smallInts[v - SmallIntMin] : v;


        // Decoded containers are read-only from the start, so later snapshots can share unchanged subtrees safely.
        static IDictionary<string, object> ReadOnly(Dictionary<string, object> map) => new ReadOnlyDictionary<string, object>(map);

        static List<string> SortedKeys(IDictionary<string, object> map)
        {
            var keys = new List<string>(map.Keys);
            keys.Sort(StringComparer.Ordinal);
            return keys;
        }
    }
}
