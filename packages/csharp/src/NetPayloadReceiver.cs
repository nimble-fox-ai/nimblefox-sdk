using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// A client's level-2 state for one connection: it decodes down frames against the snapshots it decoded
    /// before, keeps the newest of them as baselines and says what to ack. The Unity pump feeds it and decides
    /// when to send <see cref="Acks"/> (at most 10 times a second, within 100 ms of a delivery).
    /// What it returns can't corrupt a later delta: decoded dictionaries and lists are read-only at every depth
    /// (and shared between snapshots where unchanged, so a tick allocates only what changed), every delivery gets
    /// fresh <c>byte[]</c>s, and the <see cref="NetSnapshot"/> object itself is the caller's, not the baseline.
    /// </summary>
    public sealed class NetPayloadReceiver
    {
        /// <summary>How many of the newest decoded snapshots are kept as baselines; the host deltas against ≤ 64.</summary>
        public const int Baselines = 64;

        const int SnapshotChannel = 1, EventChannel = 2;

        readonly NetPayloadSchema schema;
        readonly Dictionary<uint, NetSnapshot> baselines = new Dictionary<uint, NetSnapshot>();
        readonly Func<uint, NetSnapshot> lookup;
        bool haveSnapshot, haveEvent;
        uint newestTick, newestEventSeq;

        public NetPayloadReceiver(NetPayloadSchema schema)
        {
            this.schema = schema; // null: a room without a schema, whose snapshots and events are JSON
            lookup = tick => baselines.TryGetValue(tick, out var s) ? s : null;
        }

        /// <summary>
        /// Decodes a down frame (as <see cref="NetProtocol.DecodeFrame"/> returns it). A decoded snapshot becomes a
        /// baseline; a delta whose base isn't held is <c>missing_baseline</c> (the host sends a full snapshot). A
        /// refused frame changes nothing. A snapshot or event comes back as a read-only copy.
        /// </summary>
        public NetResult<object> Receive(NetFrame frame)
        {
            var r = NetPayload.DecodeFramePayload(schema, frame, NetDirection.Down, lookup);
            if (!r.Ok) return r;
            if (r.Value is NetSnapshot snap)
            {
                // The baseline is the decoded snapshot; the caller gets its own NetSnapshot over the same read-only trees.
                Keep(snap);
                if (!haveSnapshot || snap.Tick > newestTick) newestTick = snap.Tick;
                haveSnapshot = true;
                return NetResult<object>.Success(new NetSnapshot
                {
                    Tick = snap.Tick,
                    BaseTick = snap.BaseTick,
                    AckSeq = snap.AckSeq,
                    ServerTimeMs = snap.ServerTimeMs,
                    State = (IDictionary<string, object>)CopyBytes(schema.State, snap.State),
                    Private = (IDictionary<string, object>)CopyBytes(schema.Private, snap.Private),
                });
            }
            if (r.Value is NetJsonSnapshot json)
            {
                // Moves the channel-1 ack like a binary snapshot, but is never a baseline: there are no JSON deltas.
                if (!haveSnapshot || json.Tick > newestTick) newestTick = json.Tick;
                haveSnapshot = true;
                return r; // parsed fresh for this delivery and read-only
            }
            if (r.Value is NetEventPayload || r.Value is NetJsonEvent)
            {
                if (frame.Seq > 0)
                {
                    if (!haveEvent || frame.Seq > newestEventSeq) newestEventSeq = frame.Seq;
                    haveEvent = true;
                }
                return r; // decoded fresh for this delivery and read-only: nothing else holds it
            }
            return r;
        }

        /// <summary>
        /// The value with fresh copies of its <c>byte[]</c> leaves, rebuilding (read-only) only the containers on the
        /// way to one; a type without <c>bytes</c> is returned as it is.
        /// </summary>
        static object CopyBytes(PayloadType t, object value)
        {
            if (value == null || !t.HasBytes) return value;
            switch (t.Kind)
            {
                case PayloadKind.Bytes:
                    return ((byte[])value).Clone();
                case PayloadKind.Array:
                    var list = (IList<object>)value;
                    var items = new object[list.Count];
                    for (int i = 0; i < items.Length; i++) items[i] = CopyBytes(t.Item, list[i]);
                    return new ReadOnlyCollection<object>(items);
                case PayloadKind.Map:
                    var map = (IDictionary<string, object>)value;
                    var copy = new Dictionary<string, object>(map.Count, StringComparer.Ordinal);
                    foreach (var kv in map) copy[kv.Key] = CopyBytes(t.Item, kv.Value);
                    return new ReadOnlyDictionary<string, object>(copy);
                default: // an object
                    var obj = (IDictionary<string, object>)value;
                    var values = new object[t.Names.Length];
                    for (int i = 0; i < values.Length; i++)
                        if (obj.TryGetValue(t.Names[i], out var v)) values[i] = CopyBytes(t.Fields[i], v);
                    return new ObjectValue(t.Names, values);
            }
        }

        void Keep(NetSnapshot snap)
        {
            baselines[snap.Tick] = snap;
            if (baselines.Count <= Baselines) return;
            uint oldest = uint.MaxValue;
            foreach (var tick in baselines.Keys) if (tick < oldest) oldest = tick;
            baselines.Remove(oldest);
        }

        /// <summary>What to ack now, in channel order: the newest snapshot tick on 1, the newest event seq on 2.</summary>
        public IReadOnlyList<NetAck> Acks
        {
            get
            {
                var acks = new List<NetAck>(2);
                if (haveSnapshot) acks.Add(new NetAck(SnapshotChannel, newestTick));
                if (haveEvent) acks.Add(new NetAck(EventChannel, newestEventSeq));
                return acks;
            }
        }

        /// <summary>A new connection: the host restarts event seq at 1 and sends a full snapshot first.</summary>
        public void Reset()
        {
            baselines.Clear();
            haveSnapshot = haveEvent = false;
            newestTick = newestEventSeq = 0;
        }
    }
}
