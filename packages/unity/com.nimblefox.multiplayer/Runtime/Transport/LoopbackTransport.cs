using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// A transport with no network for EditMode tests: the test plays the room. What it delivers is polled
    /// no earlier than <see cref="LatencyMs"/> after delivery and no later than <see cref="LatencyMs"/> +
    /// <see cref="JitterMs"/> (uniform, seeded), never before something delivered earlier. While
    /// <see cref="Visible"/> is false the queue is the hidden tab's (≤ 2,000,000 bytes, see <c>NetInboundQueue</c>).
    /// What the game sends is kept for <see cref="TryTakeSent"/> and <see cref="TryTakeSentText"/>.
    /// <see cref="Poll"/> allocates nothing.
    /// </summary>
    public sealed class LoopbackTransport : ITransport
    {
        readonly Func<double> clock;
        readonly NetInboundQueue inbound = new NetInboundQueue();
        readonly Queue<byte[]> sent = new Queue<byte[]>();
        readonly Queue<string> sentText = new Queue<string>();
        Random random = new Random(0);
        int seed;

        /// <param name="clockMs">The clock in ms; by default a monotonic stopwatch.</param>
        public LoopbackTransport(Func<double> clockMs = null)
        {
            clock = clockMs ?? StopwatchMs;
        }

        static double StopwatchMs() => Stopwatch.GetTimestamp() * 1000.0 / Stopwatch.Frequency;

        public double LatencyMs { get; set; }
        public double JitterMs { get; set; }

        public int Seed
        {
            get => seed;
            set
            {
                seed = value;
                random = new Random(value);
            }
        }

        public bool Visible { get; set; } = true;

        public long QueuedBytes => inbound.QueuedBytes;
        public long PeakQueuedBytes => inbound.PeakQueuedBytes;
        public double NowMs => clock();

        // ---- the room's side ----

        /// <summary>A down frame from the room (copied).</summary>
        public void Deliver(byte[] frame, int offset, int count)
        {
            var copy = new byte[count];
            Buffer.BlockCopy(frame, offset, copy, 0, count);
            Enqueue(NetInbound.Frame, copy);
        }

        /// <summary>A control message from the room.</summary>
        public void DeliverText(string json) => Enqueue(NetInbound.Text, Encoding.UTF8.GetBytes(json));

        void Enqueue(NetInbound kind, byte[] data)
        {
            double due = clock() + LatencyMs + (JitterMs > 0 ? random.NextDouble() * JitterMs : 0);
            inbound.Add(kind, data, Math.Max(due, inbound.LastDueMs), !Visible);
        }

        public bool TryTakeSent(out byte[] frame) => sent.Count > 0 ? (frame = sent.Dequeue()) != null : (frame = null) != null;

        public bool TryTakeSentText(out string json) => sentText.Count > 0 ? (json = sentText.Dequeue()) != null : (json = null) != null;

        // ---- the game's side ----

        public int Poll(byte[] buffer, out NetInbound kind) => inbound.Poll(buffer, clock(), out kind);

        public bool Send(byte[] buffer, int offset, int count)
        {
            var copy = new byte[count];
            Buffer.BlockCopy(buffer, offset, copy, 0, count);
            sent.Enqueue(copy);
            return true;
        }

        public bool SendText(byte[] utf8, int offset, int count)
        {
            sentText.Enqueue(Encoding.UTF8.GetString(utf8, offset, count));
            return true;
        }

        public void Shutdown()
        {
            inbound.Clear();
        }
    }
}
