using System;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// The inbound queue of the C# transports (Loopback, Editor), the same policy as the <c>.jslib</c>'s queue in JS
    ///. While hidden it keeps every reliable frame and every control message and, of the
    /// latest-wins frames, only the newest per channel (at the place of that newest one); its bytes never pass
    /// <see cref="MaxHiddenBytes"/>: a message that would pass it drops everything queued and marks one resync, which
    /// <see cref="Poll"/> hands out first. Each message also has a time it becomes due (Loopback's latency).
    /// <see cref="Poll"/> allocates nothing.
    /// </summary>
    sealed class NetInboundQueue
    {
        public const long MaxHiddenBytes = 2_000_000;

        struct Entry
        {
            public byte[] Data;      // null: dropped (replaced by a newer latest-wins frame)
            public NetInbound Kind;
            public double DueMs;
            public int LatestChannel; // the channel of a latest-wins frame, else −1
        }

        Entry[] ring = new Entry[64];
        int head, count;
        bool resync;

        public long QueuedBytes { get; private set; }
        public long PeakQueuedBytes { get; private set; }
        public int Overflows { get; private set; }
        public int Count => count;

        /// <summary>Queues <paramref name="data"/> (kept, not copied), due at <paramref name="dueMs"/>.</summary>
        public void Add(NetInbound kind, byte[] data, double dueMs, bool hidden)
        {
            int latest = kind == NetInbound.Frame && data.Length >= 4 && (data[1] & 2) != 0 ? data[2] | data[3] << 8 : -1;
            if (hidden)
            {
                if (latest >= 0)
                    for (int i = 0; i < count; i++)
                    {
                        ref var e = ref ring[(head + i) & (ring.Length - 1)];
                        if (e.Data != null && e.LatestChannel == latest)
                        {
                            QueuedBytes -= e.Data.Length;
                            e.Data = null;
                        }
                    }
                if (QueuedBytes + data.Length > MaxHiddenBytes)
                {
                    Clear();
                    resync = true;
                    Overflows++;
                }
            }
            Append(new Entry { Data = data, Kind = kind, DueMs = dueMs, LatestChannel = latest });
        }

        void Append(Entry entry)
        {
            if (count == ring.Length) Grow();
            ring[(head + count) & (ring.Length - 1)] = entry;
            count++;
            QueuedBytes += entry.Data.Length;
            if (QueuedBytes > PeakQueuedBytes) PeakQueuedBytes = QueuedBytes;
        }

        /// <summary>The due time of the newest message queued, or −∞ when empty (FIFO: nothing is due before it).</summary>
        public double LastDueMs => count == 0 ? double.NegativeInfinity : ring[(head + count - 1) & (ring.Length - 1)].DueMs;

        public int Poll(byte[] buffer, double nowMs, out NetInbound kind)
        {
            if (resync)
            {
                resync = false;
                kind = NetInbound.Resync;
                return 0;
            }
            while (count > 0)
            {
                ref var e = ref ring[head];
                if (e.Data == null)
                {
                    Pop();
                    continue;
                }
                if (e.DueMs > nowMs) break;
                int length = e.Data.Length;
                if (buffer == null || buffer.Length < length)
                {
                    kind = NetInbound.None;
                    return -length;
                }
                Buffer.BlockCopy(e.Data, 0, buffer, 0, length);
                kind = e.Kind;
                QueuedBytes -= length;
                Pop();
                return length;
            }
            kind = NetInbound.None;
            return 0;
        }

        public void Clear()
        {
            Array.Clear(ring, 0, ring.Length);
            head = count = 0;
            QueuedBytes = 0;
        }

        void Pop()
        {
            ring[head] = default;
            head = (head + 1) & (ring.Length - 1);
            count--;
        }

        void Grow()
        {
            var bigger = new Entry[ring.Length * 2];
            for (int i = 0; i < count; i++) bigger[i] = ring[(head + i) & (ring.Length - 1)];
            ring = bigger;
            head = 0;
        }
    }
}
