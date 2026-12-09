// Tests: net transform clock.

using System;
using System.Collections.Generic;
using NUnit.Framework;
using UnityEngine;

namespace NimbleFox.Multiplayer.Tests
{
    public class NetTransformClockTests
    {
        const double ServerAhead = 5_000_000; // the server's clock less the transport's
        const double SendEveryMs = 50, LatencyMs = 40;
        static readonly Vector3 Origin = new Vector3(-20f, 1f, 10f);
        static readonly Vector3 Velocity = new Vector3(3f, 0f, 4f); // 5 units/s

        RoomRig rig;
        Made made;
        double t0;

        [SetUp]
        public void SetUp()
        {
            rig = new RoomRig();
            made = new Made();
        }

        [TearDown]
        public void TearDown()
        {
            made.Dispose();
            rig.Dispose();
        }

        /// <summary>Where the entity truly was at <paramref name="ms"/> on the transport's clock.</summary>
        Vector3 TrueAt(double ms) => Origin + Velocity * (float)((ms - t0) / 1000.0);

        /// <summary>The transport-clock time whose true position <paramref name="drawn"/> is, and how far it is off the line.</summary>
        (double at, double off) Locate(Vector3 drawn)
        {
            var direction = Velocity.normalized;
            var d = drawn - Origin;
            double along = Vector3.Dot(d, direction);
            return (t0 + along / Velocity.magnitude * 1000.0, (d - direction * (float)along).magnitude);
        }

        /// <summary>Joins a room on the rig and syncs NimbleTime to a server <see cref="ServerAhead"/> ms ahead of the transport.</summary>
        void JoinWithServerAhead()
        {
            rig.Say(RoomRig.Welcome("bridge"));
            rig.Say(RoomRig.Joined(new[] { "pA", "pB" }));
            rig.Pump();
            Assert.That(NimbleTime.IsRunning, Is.True, "joined starts the room clock");
            var pings = rig.SentOf("nf:room:ping");
            Assert.That(pings, Is.Not.Empty, "the clock pings at once");
            double t = (double)pings[0]["t"];
            rig.Say($"{{\"type\":\"nf:room:pong\",\"protocol\":1,\"t\":{RoomRig.Num(t)},\"serverTime\":{RoomRig.Num(t + ServerAhead)},\"rttMs\":0}}");
            rig.Pump();
            Assert.That(NimbleTime.ServerNow - rig.Now, Is.EqualTo(ServerAhead).Within(1.0), "the server's clock is far ahead of the transport's");
        }

        /// <summary>
        /// 6 s at 60 fps: the remote owner sends its position every 50 ms, received 40 ms later; each frame the test
        /// sets the clock, feeds what has arrived (owned: stamped with its receive time; snapshot: with its server
        /// time), pumps, and runs both components' Update. Returns, per frame after the first second, how far behind
        /// the transport's clock each drawn position is (ms of true motion) and how far off the line.
        /// </summary>
        (List<double> ownedLag, List<double> snapshotLag, double worstOff) Play(NetTransform owned, NetTransform snapshot)
        {
            t0 = rig.Now;
            var ownedLag = new List<double>();
            var snapshotLag = new List<double>();
            double worstOff = 0, nextSend = t0;
            var inFlight = new Queue<double>(); // send times on the transport's clock
            for (double local = t0; local <= t0 + 6000; local += 1000.0 / 60)
            {
                rig.Now = local;
                while (nextSend <= local)
                {
                    inFlight.Enqueue(nextSend);
                    nextSend += SendEveryMs;
                }
                while (inFlight.Count > 0 && inFlight.Peek() + LatencyMs <= local)
                {
                    double sent = inFlight.Dequeue();
                    owned.AddSample(sent + LatencyMs, TrueAt(sent), Quaternion.identity); // owned: its receive time
                    snapshot.AddSample(sent + ServerAhead, TrueAt(sent), Quaternion.identity); // snapshot: its server time
                }
                rig.Pump();
                UnityMessages.Frame(owned);
                UnityMessages.Frame(snapshot);
                if (local < t0 + 1000) continue;
                var (ownedAt, ownedOff) = Locate(owned.transform.position);
                var (snapshotAt, snapshotOff) = Locate(snapshot.transform.position);
                ownedLag.Add(local - ownedAt);
                snapshotLag.Add(local - snapshotAt);
                worstOff = Math.Max(worstOff, Math.Max(ownedOff, snapshotOff));
            }
            return (ownedLag, snapshotLag, worstOff);
        }

        static double Spread(List<double> xs)
        {
            double min = double.MaxValue, max = double.MinValue;
            foreach (var x in xs)
            {
                min = Math.Min(min, x);
                max = Math.Max(max, x);
            }
            return max - min;
        }

        static double Mean(List<double> xs)
        {
            double sum = 0;
            foreach (var x in xs) sum += x;
            return sum / xs.Count;
        }

        [Test(Description = ": an owned remote entity driven by its own Update interpolates on its receive clock (the transport's, less the interpolation delay) while the server's clock is 5,000,000 ms ahead: it moves smoothly, never stuck on a sample or holding past one")]
        public void OwnedModeDrawsOnItsReceiveClockEachFrame()
        {
            JoinWithServerAhead();
            var owned = made.Add<NetTransform>("owned-remote");
            owned.Mode = NetTransformMode.Owned;
            var snapshot = made.Add<NetTransform>("snapshot");
            snapshot.Mode = NetTransformMode.Snapshot;

            var (ownedLag, snapshotLag, worstOff) = Play(owned, snapshot);
            double delay = NimbleTime.Sync.InterpolationDelayMs;
            double step = SendEveryMs; // one sample's displacement, in ms of motion
            TestContext.WriteLine($"interpolation delay {delay} ms; owned lag {Mean(ownedLag):F2} ms (spread {Spread(ownedLag):F3}); snapshot lag {Mean(snapshotLag):F2} ms (spread {Spread(snapshotLag):F3})");
            Assert.That(ownedLag.Count, Is.GreaterThan(250));
            Assert.That(worstOff, Is.LessThan(0.02 * 0.25), "on the line");

            Assert.That(Spread(snapshotLag), Is.LessThanOrEqualTo(0.02 * step), "snapshot mode (unchanged): smooth on the server's render time");
            Assert.That(Mean(snapshotLag), Is.EqualTo(delay).Within(0.02 * step), "snapshot mode draws at NimbleTime.RenderTime");

            Assert.That(Spread(ownedLag), Is.LessThanOrEqualTo(0.02 * step), "owned mode moves smoothly: the same lag every frame (within 2 % of a sample), no hold and jump");
            Assert.That(Mean(ownedLag), Is.EqualTo(delay + LatencyMs).Within(0.02 * step),
                "owned mode draws at the receive clock's now less the interpolation delay (the samples' latency on top), between its samples");
        }
    }
}
