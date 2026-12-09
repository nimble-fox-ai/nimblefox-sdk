// Tests: time.

using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class TimeTests
    {
        /// <summary>A virtual local clock, a server clock at local + Offset, and a ping/pong path with set delays.</summary>
        sealed class Net
        {
            public double Now = 1000;                 // local ms; deliberately not 0
            public double Offset = 123_456_789.25;    // true server time = local + Offset
            public Func<double> Up = () => 50, Down = () => 50;
            public readonly NimbleTimeSync Sync;
            public readonly List<double> Jumps = new List<double>();
            public int PingsSent;
            readonly List<(double at, double t, double server)> inFlight = new List<(double, double, double)>();

            public Net()
            {
                Sync = new NimbleTimeSync(() => Now);
                Sync.OnTimeJump += j => Jumps.Add(j);
            }

            public double TrueServer => Now + Offset;
            public double Error => Sync.ServerNow - TrueServer;

            /// <summary>Advances the virtual clock in 1 ms steps; sends due pings and delivers pongs; calls each every frame.</summary>
            public void Run(double ms, Action<Net> eachFrame = null)
            {
                for (double end = Now + ms; Now < end;)
                {
                    Now += 1;
                    foreach (var p in inFlight.Where(p => p.at <= Now).ToList())
                    {
                        inFlight.Remove(p);
                        Sync.OnPong(p.t, p.server);
                    }
                    if (((long)Now) % 16 != 0) continue;
                    while (Sync.TryTakePing(out double t))
                    {
                        PingsSent++;
                        double up = Up(), down = Down();
                        inFlight.Add((t + up + down, t, t + up + Offset)); // the server stamps its time when it answers
                    }
                    eachFrame?.Invoke(this);
                }
            }
        }

        static Net Synced(double rtt = 100)
        {
            var n = new Net { Up = () => rtt / 2, Down = () => rtt / 2 };
            n.Sync.Start();
            n.Run(5000);
            return n;
        }

        [Fact(DisplayName = "NimbleTime: a burst of 5 pings at connect, then one every 2 s")]
        public void PingSchedule()
        {
            var n = new Net();
            Assert.False(n.Sync.IsSynced);
            n.Sync.Start();
            n.Run(500);
            Assert.Equal(5, n.PingsSent);
            n.Run(10_000);
            Assert.InRange(n.PingsSent - 5, 4, 6);
        }

        [Fact(DisplayName = "NimbleTime: with a steady 100 ms RTT, ServerNow, RttMs and JitterMs are right and conversions agree")]
        public void SteadyLink()
        {
            var n = Synced();
            Assert.True(n.Sync.IsSynced);
            Assert.InRange(n.Error, -1, 1);
            Assert.InRange(n.Sync.RttMs, 99, 101);
            Assert.InRange(n.Sync.JitterMs, 0, 1);
            Assert.InRange(n.Sync.ToServer(n.Now) - n.Sync.ServerNow, -1e-6, 1e-6);
            Assert.InRange(n.Sync.ToLocal(n.Sync.ToServer(4321.5)) - 4321.5, -1e-6, 1e-6);
            Assert.InRange(n.Sync.ToServer(n.Now + 250) - n.Sync.ServerNow, 250 - 1e-6, 250 + 1e-6);
        }

        [Fact(DisplayName = "(C# side): 100 ms RTT and 20 ms jitter: |ServerNow - true| <= 15 ms after 10 s; monotonic; slews <= 5 ms/s without OnTimeJump")]
        public void JitteryLinkConverges()
        {
            var rng = new Random(859);
            var n = new Net { Up = () => 40 + rng.NextDouble() * 20, Down = () => 40 + rng.NextDouble() * 20 };
            n.Sync.Start();
            double? lastNow = null, lastServer = null;
            int jumpsSeen = 0;
            var problems = new List<string>();
            n.Run(10_000, net =>
            {
                double server = net.Sync.ServerNow;
                if (lastServer.HasValue && server < lastServer.Value) problems.Add($"went back at {net.Now}: {lastServer} -> {server}");
                if (net.Sync.IsSynced && lastNow.HasValue && net.Jumps.Count == jumpsSeen)
                {
                    double step = Math.Abs((server - net.Now) - (lastServer.Value - lastNow.Value));
                    double allowed = 5 * (net.Now - lastNow.Value) / 1000 + 1e-6;
                    if (step > allowed) problems.Add($"stepped {step:F3} ms in {net.Now - lastNow} ms at {net.Now} without OnTimeJump");
                }
                if (net.Sync.IsSynced) { lastNow = net.Now; lastServer = server; jumpsSeen = net.Jumps.Count; }
                else { lastNow = null; lastServer = server; }
            });
            Assert.True(problems.Count == 0, string.Join("\n", problems.Take(5)));
            Assert.InRange(n.Error, -15, 15);
            Assert.InRange(n.Sync.RttMs, 80, 120);
            Assert.InRange(n.Sync.JitterMs, 1, 40);
        }

        [Fact(DisplayName = "NimbleTime: a server clock jump over 250 ms is applied at once and raises OnTimeJump")]
        public void BigJumpAppliedAtOnce()
        {
            var n = Synced();
            int before = n.Jumps.Count;
            n.Offset += 1000;
            n.Up = () => 30; n.Down = () => 30; // the new samples have the lowest RTT, so they win the min-RTT choice
            n.Run(2500);
            Assert.Equal(before + 1, n.Jumps.Count);
            Assert.InRange(n.Jumps.Last(), 990, 1010);
            Assert.InRange(n.Error, -1, 1);
        }

        [Theory(DisplayName = "NimbleTime: a correction of 250 ms or less slews at no more than 5 ms per second, stays monotonic and converges")]
        [InlineData(40)]
        [InlineData(-40)]
        public void SmallCorrectionSlews(double shift)
        {
            var n = Synced();
            int before = n.Jumps.Count;
            n.Offset += shift;
            n.Up = () => 40; n.Down = () => 40;
            double lastNow = n.Now, lastServer = n.Sync.ServerNow;
            var problems = new List<string>();
            n.Run(30_000, net =>
            {
                double server = net.Sync.ServerNow;
                if (server < lastServer) problems.Add($"went back at {net.Now}");
                double step = Math.Abs((server - net.Now) - (lastServer - lastNow));
                if (step > 5 * (net.Now - lastNow) / 1000 + 1e-6) problems.Add($"stepped {step:F3} ms at {net.Now}");
                lastNow = net.Now; lastServer = server;
            });
            Assert.True(problems.Count == 0, string.Join("\n", problems.Take(5)));
            Assert.Equal(before, n.Jumps.Count);
            Assert.InRange(n.Error, -1, 1);
        }

        [Fact(DisplayName = "NimbleTime: a small correction can't be done in 2 s (<= 5 ms/s)")]
        public void SlewIsBounded()
        {
            var n = Synced();
            n.Offset += 40;
            n.Up = () => 40; n.Down = () => 40;
            n.Run(4100); // at most 4.1 s of slewing at 5 ms/s = 20.5 ms of the 40 (SmallCorrectionSlews checks it converges)
            Assert.True(n.Error <= -19, "corrected faster than 5 ms/s: error " + n.Error);
        }

        [Theory(DisplayName = "NimbleTime: InterpolationDelayMs = 2 snapshot intervals + 2 x jitter, clamped to 50-250 ms; RenderTime = ServerNow - delay")]
        [InlineData(50.0, 100.0)]
        [InlineData(1000.0 / 60, 50.0)]
        [InlineData(200.0, 250.0)]
        [InlineData(100.0, 200.0)]
        public void InterpolationDelay(double snapshotIntervalMs, double expected)
        {
            var n = Synced();
            n.Sync.SnapshotIntervalMs = snapshotIntervalMs;
            Assert.InRange(n.Sync.InterpolationDelayMs, expected - 2, expected + 2);
            Assert.InRange(n.Sync.RenderTime - (n.Sync.ServerNow - n.Sync.InterpolationDelayMs), -1e-6, 1e-6);
        }

        [Fact(DisplayName = "NimbleTime: the interpolation delay grows with jitter")]
        public void InterpolationDelayFollowsJitter()
        {
            var rng = new Random(18);
            var n = new Net { Up = () => 40 + rng.NextDouble() * 20, Down = () => 40 + rng.NextDouble() * 20 };
            n.Sync.Start();
            n.Run(10_000);
            n.Sync.SnapshotIntervalMs = 50;
            double want = Math.Min(250, Math.Max(50, 2 * 50 + 2 * n.Sync.JitterMs));
            Assert.True(n.Sync.JitterMs > 1);
            Assert.InRange(n.Sync.InterpolationDelayMs, want - 0.5, want + 0.5);
        }

        [Fact(DisplayName = "NimbleTime: defaults: SnapshotIntervalMs 50 (20 Hz)")]
        public void Defaults()
        {
            Assert.Equal(50.0, new NimbleTimeSync(() => 0).SnapshotIntervalMs);
        }
    }
}
