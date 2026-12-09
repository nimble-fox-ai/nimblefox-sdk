// Tests: loopback.

using System;
using System.Collections.Generic;
using System.Linq;
using NUnit.Framework;
using UnityEngine.TestTools.Constraints;
using Is = UnityEngine.TestTools.Constraints.Is;

namespace NimbleFox.Multiplayer.Tests
{
    public class LoopbackTests
    {
        Made made;

        [SetUp] public void SetUp() => made = new Made();
        [TearDown] public void TearDown() => made.Dispose();

        double now;

        [Test(Description = "Loopback holds each message for LatencyMs (+ up to JitterMs) of its clock, never reorders, and records what the game sent")]
        public void LatencyAndOrder()
        {
            var loop = new LoopbackTransport(() => now) { LatencyMs = 50, JitterMs = 20, Seed = 859 };
            var buffer = new byte[256];
            for (uint i = 1; i <= 20; i++)
            {
                now = i * 5;
                loop.Deliver(Frames.Numbered(i), 0, Frames.Numbered(i).Length);
            }
            now = 5 + 49.9;
            Assert.That(loop.Poll(buffer, out var kind), NUnit.Framework.Is.EqualTo(0), "nothing before its latency");
            Assert.That(kind, NUnit.Framework.Is.EqualTo(NetInbound.None));
            var got = new List<uint>();
            for (now = 50; now < 400; now += 1)
            {
                int n;
                while ((n = loop.Poll(buffer, out kind)) > 0)
                {
                    Assert.That(kind, NUnit.Framework.Is.EqualTo(NetInbound.Frame));
                    var f = NetProtocol.DecodeFrame(buffer.Take(n).ToArray(), NetDirection.Down);
                    Assert.That(f.Ok, f.Code);
                    Assert.That(now, NUnit.Framework.Is.GreaterThanOrEqualTo(f.Value.Seq * 5 + 50), "not before its latency");
                    Assert.That(now, NUnit.Framework.Is.LessThanOrEqualTo(f.Value.Seq * 5 + 50 + 20 + 1), "within latency + jitter (FIFO never holds one longer)");
                    got.Add(f.Value.Seq);
                }
            }
            Assert.That(got, NUnit.Framework.Is.EqualTo(Enumerable.Range(1, 20).Select(i => (uint)i).ToList()), "in order, each once");

            var up = Frames.Numbered(7);
            Assert.That(loop.Send(up, 0, up.Length));
            Assert.That(loop.TryTakeSent(out var sent));
            Assert.That(sent, NUnit.Framework.Is.EqualTo(up));
            var text = System.Text.Encoding.UTF8.GetBytes("{\"type\":\"nf:room:ping\",\"protocol\":1,\"t\":1}");
            Assert.That(loop.SendText(text, 0, text.Length));
            Assert.That(loop.TryTakeSentText(out var json));
            Assert.That(json, NUnit.Framework.Is.EqualTo("{\"type\":\"nf:room:ping\",\"protocol\":1,\"t\":1}"));
            Assert.That(loop.TryTakeSent(out _), NUnit.Framework.Is.False);
        }

        [Test(Description = "Poll returns −needed and consumes nothing when the buffer is too small")]
        public void PollNeedsABiggerBuffer()
        {
            var loop = new LoopbackTransport();
            var frame = Frames.Numbered(1, extra: 100);
            loop.Deliver(frame, 0, frame.Length);
            Assert.That(loop.Poll(new byte[10], out var kind), NUnit.Framework.Is.EqualTo(-frame.Length));
            Assert.That(kind, NUnit.Framework.Is.EqualTo(NetInbound.None));
            var buffer = new byte[frame.Length];
            Assert.That(loop.Poll(buffer, out kind), NUnit.Framework.Is.EqualTo(frame.Length));
            Assert.That(buffer, NUnit.Framework.Is.EqualTo(frame));
        }

        // ---- -----------------------------------------------------------------------------------------------

        int received;
        long checksum;

        void Count(NetFrameView frame)
        {
            received++;
            checksum += frame.Payload.Length + frame.Seq;
        }

        [Test(Description = "transport → pump → OnFrame makes zero managed allocations per message in steady state (reliable messages, latest-wins snapshots up to 16 KiB, relayed patches)")]
        public void SteadyStateDeliveryAllocatesNothing()
        {
            var loop = new LoopbackTransport();
            var pump = made.Add<NimbleNetPump>("pump-alloc");
            pump.Transport = loop;
            pump.OnFrame += Count;
            uint seq = 0;
            var batches = new List<byte[][]>();
            for (int b = 0; b < 12; b++)
            {
                var frames = new List<byte[]>();
                for (int i = 0; i < 100; i++)
                {
                    frames.Add(Frames.Numbered(++seq, extra: 60));
                    if (i % 10 == 0) frames.Add(Frames.Down(4, 0, 1, new byte[i % 20 == 0 ? 16384 : 900], latestWins: true));
                    if (i % 5 == 0) frames.Add(Frames.Down(3, 0, 4, new byte[40], latestWins: true, from: 1));
                }
                batches.Add(frames.ToArray());
            }

            // Warm up: buffers grow to the largest frame and every path is jitted.
            for (int b = 0; b < 2; b++)
            {
                foreach (var f in batches[b]) loop.Deliver(f, 0, f.Length);
                pump.Pump();
            }
            int before = received;
            for (int b = 2; b < batches.Count; b++)
            {
                foreach (var f in batches[b]) loop.Deliver(f, 0, f.Length); // the room's side: outside the measurement
                Assert.That(() => pump.Pump(), Is.Not.AllocatingGCMemory(), "batch " + b);
            }
            Assert.That(received - before, NUnit.Framework.Is.EqualTo(batches.Skip(2).Sum(x => x.Length)), "every frame arrived");
            Assert.That(checksum, NUnit.Framework.Is.GreaterThan(0));
        }

        // ---- the hidden tab's bounded queue ------------------------------------------------------

        static List<(NetInbound kind, byte[] bytes)> Drain(LoopbackTransport loop)
        {
            var all = new List<(NetInbound, byte[])>();
            var buffer = new byte[70000];
            while (true)
            {
                int n = loop.Poll(buffer, out var kind);
                Assert.That(n, NUnit.Framework.Is.GreaterThanOrEqualTo(0), "the buffer is big enough");
                if (kind == NetInbound.None) return all; // empty
                all.Add((kind, buffer.Take(n).ToArray()));
            }
        }

        static uint SeqOf(byte[] frame) => NetProtocol.DecodeFrame(frame, NetDirection.Down).Value.Seq;

        [Test(Description = "while hidden the queue keeps every reliable frame and control message and only the newest latest-wins frame per channel, in arrival order; no resync under the bound")]
        public void HiddenKeepsReliableAndNewestLatestWins()
        {
            var loop = new LoopbackTransport { Visible = false };
            uint seq = 0;
            for (int i = 0; i < 300; i++)
            {
                var r = Frames.Numbered(++seq, extra: 500);
                loop.Deliver(r, 0, r.Length);
                var snapshot = Frames.Down(4, 0, 1, BitConverter.GetBytes(i), latestWins: true);
                loop.Deliver(snapshot, 0, snapshot.Length);
                var patch = Frames.Down(3, 0, 7, BitConverter.GetBytes(1000 + i), latestWins: true, from: 3);
                loop.Deliver(patch, 0, patch.Length);
                if (i % 100 == 0) loop.DeliverText("{\"type\":\"nf:room:player\",\"protocol\":1}");
            }
            Assert.That(loop.PeakQueuedBytes, NUnit.Framework.Is.LessThanOrEqualTo(2_000_000));
            loop.Visible = true;
            var got = Drain(loop);
            Assert.That(got.Any(m => m.kind == NetInbound.Resync), NUnit.Framework.Is.False, "under the bound: no resync");
            var reliable = got.Where(m => m.kind == NetInbound.Frame && m.bytes[0] == 2).Select(m => SeqOf(m.bytes)).ToList();
            Assert.That(reliable, NUnit.Framework.Is.EqualTo(Enumerable.Range(1, 300).Select(i => (uint)i).ToList()), "every reliable frame, in order");
            var latest = got.Where(m => m.kind == NetInbound.Frame && m.bytes[0] != 2).ToList();
            Assert.That(latest.Count, NUnit.Framework.Is.EqualTo(2), "one latest-wins frame per channel");
            Assert.That(BitConverter.ToInt32(latest.Single(m => m.bytes[0] == 4).bytes, 10), NUnit.Framework.Is.EqualTo(299), "the newest snapshot");
            Assert.That(BitConverter.ToInt32(latest.Single(m => m.bytes[0] == 3).bytes, 10), NUnit.Framework.Is.EqualTo(1299), "the newest patch");
            Assert.That(got.Count(m => m.kind == NetInbound.Text), NUnit.Framework.Is.EqualTo(3), "every control message");
        }

        [Test(Description = ": hidden past 2,000,000 bytes the queue never exceeds the bound, drops everything and reports one resync first, then what came after")]
        public void HiddenOverflowDropsAndResyncs()
        {
            var loop = new LoopbackTransport { Visible = false };
            uint seq = 0;
            for (int i = 0; i < 2600; i++) // 2600 × ~1 KiB reliable: past the bound once
            {
                var r = Frames.Numbered(++seq, extra: 1000);
                loop.Deliver(r, 0, r.Length);
                Assert.That(loop.QueuedBytes, NUnit.Framework.Is.LessThanOrEqualTo(2_000_000));
            }
            Assert.That(loop.PeakQueuedBytes, NUnit.Framework.Is.LessThanOrEqualTo(2_000_000));
            Assert.That(loop.PeakQueuedBytes, NUnit.Framework.Is.GreaterThan(1_900_000), "it did fill up to the bound");
            loop.Visible = true;
            var got = Drain(loop);
            Assert.That(got.Count(m => m.kind == NetInbound.Resync), NUnit.Framework.Is.EqualTo(1), "one resync");
            Assert.That(got[0].kind, NUnit.Framework.Is.EqualTo(NetInbound.Resync), "the resync comes first");
            var after = got.Skip(1).Select(m => SeqOf(m.bytes)).ToList();
            Assert.That(after, NUnit.Framework.Is.Not.Empty, "what arrived after the overflow is kept");
            Assert.That(after, NUnit.Framework.Is.EqualTo(Enumerable.Range((int)after[0], after.Count).Select(i => (uint)i).ToList()), "in order");
            Assert.That(after.Last(), NUnit.Framework.Is.EqualTo(2600u));
            Assert.That(after.Count, NUnit.Framework.Is.LessThan(2000), "the frames before the overflow were dropped");
        }

        [Test(Description = "the pump raises OnResync for the transport's resync, before the frames that follow it")]
        public void PumpRaisesOnResync()
        {
            var loop = new LoopbackTransport { Visible = false };
            for (uint i = 1; i <= 2600; i++) loop.Deliver(Frames.Numbered(i, extra: 1000), 0, Frames.Numbered(i, extra: 1000).Length);
            var pump = made.Add<NimbleNetPump>("pump-resync");
            pump.Transport = loop;
            var order = new List<string>();
            pump.OnResync += () => order.Add("resync");
            pump.OnFrame += f => order.Add("frame");
            loop.Visible = true;
            for (int i = 0; i < 20 && order.Count(x => x == "frame") < 10; i++) pump.Pump();
            Assert.That(order.First(), NUnit.Framework.Is.EqualTo("resync"));
            Assert.That(order.Count(x => x == "resync"), NUnit.Framework.Is.EqualTo(1));
        }
    }
}
