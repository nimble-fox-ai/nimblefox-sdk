// Tests: pump.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using NUnit.Framework;
using UnityEngine;

namespace NimbleFox.Multiplayer.Tests
{
    public class PumpTests
    {
        Made made;

        [SetUp] public void SetUp() => made = new Made();
        [TearDown] public void TearDown() => made.Dispose();

        NimbleNetPump Pump(ITransport transport)
        {
            var pump = made.Add<NimbleNetPump>("pump-test");
            pump.Transport = transport;
            return pump;
        }

        [Test(Description = "the pump runs at [DefaultExecutionOrder(-1000)], so its handlers run before the game's Update")]
        public void RunsAtMinus1000()
        {
            var order = typeof(NimbleNetPump).GetCustomAttribute<DefaultExecutionOrder>();
            Assert.That(order, Is.Not.Null, "[DefaultExecutionOrder] on NimbleNetPump");
            Assert.That(order.order, Is.EqualTo(-1000));
            Assert.That(NimbleNetPump.DrainBudgetMs, Is.EqualTo(4.0));
        }

        [Test(Description = "NimbleNetPump.Instance creates the one pump on first use and returns it after")]
        public void CreatedOnFirstUse()
        {
            var first = NimbleNetPump.Instance;
            try
            {
                Assert.That(first, Is.Not.Null);
                Assert.That(NimbleNetPump.Instance, Is.SameAs(first));
                Assert.That(UnityEngine.Object.FindObjectsByType<NimbleNetPump>(FindObjectsSortMode.None).Length, Is.EqualTo(1));
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(first.gameObject);
            }
        }

        [Test(Description = "a pump drains for at most 4 ms (each Poll here takes 50 µs: at most 82 polls), then dispatches every frame it drained, in order; the next pump goes on from there")]
        public void DrainsAtMostFourMillisecondsThenDispatches()
        {
            var transport = new SlowTransport(pollUs: 50);
            var pump = Pump(transport);
            var got = new List<uint>();
            pump.OnFrame += f =>
            {
                transport.Log.Add("frame");
                got.Add(f.Seq);
                Assert.That(Frames.NumberOf(f.Payload), Is.EqualTo(f.Seq));
            };

            pump.Pump();
            Assert.That(transport.Polls, Is.InRange(1, 82), "4 ms / 50 µs + 1, and one retry after growing the buffer");
            Assert.That(got.Count, Is.EqualTo(transport.Handed), "everything drained is dispatched in the same pump");
            Assert.That(transport.Log.IndexOf("frame"), Is.GreaterThan(transport.Log.LastIndexOf("poll")), "drain first, then dispatch");
            Assert.That(got, Is.EqualTo(Enumerable.Range(1, got.Count).Select(i => (uint)i).ToList()));

            int before = got.Count;
            transport.Log.Clear();
            pump.Pump();
            Assert.That(got.Count, Is.GreaterThan(before));
            Assert.That(got, Is.EqualTo(Enumerable.Range(1, got.Count).Select(i => (uint)i).ToList()), "the next pump continues in order, each once");
        }

        /// <summary>
        /// the pump's time budget for one drain, an instance field or
        /// property <c>drainBudgetMs</c> (double, <see cref="NimbleNetPump.DrainBudgetMs"/> by default), internal or
        /// public, so a test can take the wall clock out of what it checks.
        /// </summary>
        static void SetDrainBudget(NimbleNetPump pump, double ms)
        {
            const BindingFlags flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
            var field = typeof(NimbleNetPump).GetField("drainBudgetMs", flags);
            var property = typeof(NimbleNetPump).GetProperty("drainBudgetMs", flags);
            Assert.That(field?.FieldType == typeof(double) || (property?.PropertyType == typeof(double) && property.CanWrite), Is.True,
                "NimbleNetPump has an instance double drainBudgetMs (the drain's time budget, DrainBudgetMs by default)");
            if (field != null) field.SetValue(pump, ms);
            else property.SetValue(pump, ms);
        }

        [Test(Description = "a pump isn't capped by a count: 1,000 cheap frames waiting arrive in one Pump, in order, each once (with the time budget out of the way, so load can't fail it)")]
        public void CheapFramesAllArriveInOnePump()
        {
            var loop = new LoopbackTransport();
            for (uint i = 1; i <= 1000; i++) loop.Deliver(Frames.Numbered(i), 0, Frames.Numbered(i).Length);
            var pump = Pump(loop);
            SetDrainBudget(pump, 60_000); // what is checked is "no count cap", not "1,000 polls fit in 4 ms of wall time"
            var got = new List<uint>();
            pump.OnFrame += f => got.Add(f.Seq);
            pump.Pump();
            Assert.That(got, Is.EqualTo(Enumerable.Range(1, 1000).Select(i => (uint)i).ToList()));
            pump.Pump();
            Assert.That(got.Count, Is.EqualTo(1000), "nothing twice");
        }

        [Test(Description = "the budget cuts the drain off: with a budget of 0 each Pump drains exactly one message, in order, and the rest wait for the next")]
        public void ZeroBudgetDrainsOneMessagePerPump()
        {
            var loop = new LoopbackTransport();
            for (uint i = 1; i <= 5; i++) loop.Deliver(Frames.Numbered(i), 0, Frames.Numbered(i).Length);
            var pump = Pump(loop);
            SetDrainBudget(pump, 0);
            var got = new List<uint>();
            pump.OnFrame += f => got.Add(f.Seq);
            for (int k = 1; k <= 5; k++)
            {
                pump.Pump();
                Assert.That(got.Count, Is.EqualTo(k), $"pump {k} drained one");
            }
            Assert.That(got, Is.EqualTo(new List<uint> { 1, 2, 3, 4, 5 }));
            pump.Pump();
            Assert.That(got.Count, Is.EqualTo(5), "nothing twice");
        }

        [Test(Description = " (Poll returns −needed): a 64 KiB frame between small ones arrives whole and in order")]
        public void LargeFramesArriveWhole()
        {
            var loop = new LoopbackTransport();
            var big = new byte[65536 - 10];
            for (int i = 0; i < big.Length; i++) big[i] = (byte)(i * 31 + 7);
            var frames = new[] { Frames.Numbered(1), Frames.Down(4, 0, 1, big, latestWins: true), Frames.Numbered(2), Frames.Down(4, 0, 1, new byte[] { 9 }, latestWins: true) };
            foreach (var f in frames) loop.Deliver(f, 0, f.Length);
            var pump = Pump(loop);
            var got = new List<byte[]>();
            var kinds = new List<int>();
            pump.OnFrame += f => { kinds.Add(f.Kind); got.Add(f.Payload.ToArray()); };
            pump.Pump();
            Assert.That(kinds, Is.EqualTo(new[] { 2, 4, 2, 4 }));
            Assert.That(got[1], Is.EqualTo(big));
            Assert.That(got[3], Is.EqualTo(new byte[] { 9 }));
        }

        [Test(Description = "frames and control messages arrive interleaved in the order they came; the frame view carries the header")]
        public void FramesAndTextInArrivalOrder()
        {
            var loop = new LoopbackTransport();
            var order = new List<string>();
            loop.DeliverText("{\"type\":\"nf:room:welcome\",\"protocol\":1}");
            loop.Deliver(Frames.Numbered(1), 0, Frames.Numbered(1).Length);
            loop.DeliverText("{\"type\":\"nf:room:status\",\"protocol\":1,\"state\":\"joined\"}");
            var snapshot = Frames.Down(4, 0, 1, new byte[] { 1, 2, 3 }, latestWins: true);
            loop.Deliver(snapshot, 0, snapshot.Length);
            var relayed = Frames.Down(3, 0, 5, new byte[] { 4 }, latestWins: true, from: 2);
            loop.Deliver(relayed, 0, relayed.Length);
            var pump = Pump(loop);
            pump.OnText += utf8 => order.Add(System.Text.Encoding.UTF8.GetString(utf8.ToArray()).Contains("welcome") ? "welcome" : "status");
            pump.OnFrame += f => order.Add($"k{f.Kind} ch{f.Channel} seq{f.Seq} from{f.From} rel{(f.Reliable ? 1 : 0)} lw{(f.LatestWins ? 1 : 0)}");
            pump.Pump();
            Assert.That(order, Is.EqualTo(new[] { "welcome", "k2 ch2 seq1 from65535 rel1 lw0", "status", "k4 ch1 seq0 from65535 rel0 lw1", "k3 ch5 seq0 from2 rel0 lw1" }));
        }

        [Test(Description = "the transport's visibility raises OnPaused(true) on the next pump, once, and OnPaused(false) when it's back")]
        public void VisibilityRaisesOnPaused()
        {
            var loop = new LoopbackTransport();
            var pump = Pump(loop);
            var paused = new List<bool>();
            pump.OnPaused += p => paused.Add(p);
            pump.Pump();
            Assert.That(paused, Is.Empty, "visible from the start: nothing");
            loop.Visible = false;
            pump.Pump();
            pump.Pump();
            loop.Visible = true;
            pump.Pump();
            Assert.That(paused, Is.EqualTo(new[] { true, false }));
        }

        [Test(Description = ": the four transports exist and are ITransport")]
        public void TransportsExist()
        {
            var unity = typeof(NimbleNetPump).Assembly;
            Assert.That(unity.GetName().Name, Is.EqualTo("NimbleFox.Multiplayer.Unity"));
            // DirectTransport is gone with direct mode.
            foreach (var name in new[] { "BridgeTransport", "EditorTransport", "LoopbackTransport" })
            {
                var type = unity.GetType("NimbleFox.Multiplayer." + name);
                Assert.That(type, Is.Not.Null, name);
                Assert.That(typeof(ITransport).IsAssignableFrom(type), name + " is an ITransport");
            }
        }
    }
}
