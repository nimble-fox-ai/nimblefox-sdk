// Tests: edge case.

using System;
using System.Text;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class EdgeCaseTests
    {
        public struct Pos { public float X; }
        public struct Vel { public float V; }

        sealed class Slider : IMovementModel<Pos, Vel>
        {
            public Pos Step(Pos s, Vel i, float dt) => new Pos { X = s.X + i.V * dt };
        }

        static readonly Func<Pos, NetVec3> At = s => new NetVec3(s.X, 0f, 0f);

        [Fact(DisplayName = "Reconcile ignores a snapshot older than one already applied")]
        public void OlderSnapshotIsIgnored()
        {
            var model = new Slider();
            var p = new NetPredictor<Pos, Vel>(model, new Pos(), At);
            for (int k = 1; k <= 10; k++) p.Predict(new Vel { V = 6f }, 0.1f);
            var server5 = new Pos { X = 3.1f };
            p.Reconcile(server5, 5);
            var expected = server5;
            for (int k = 6; k <= 10; k++) expected = model.Step(expected, new Vel { V = 6f }, 0.1f);
            Assert.Equal(expected, p.Current);
            p.Reconcile(new Pos { X = 1.7f }, 3); // arrives late, out of order
            Assert.Equal(expected, p.Current);
            Assert.Equal(5, p.PendingCount);
            p.Reconcile(expected, 10);
            Assert.Equal(0, p.PendingCount);
        }

        [Fact(DisplayName = "a steady Predict and Reconcile loop allocates nothing")]
        public void ReconcileDoesNotAllocate()
        {
            var model = new Slider();
            var p = new NetPredictor<Pos, Vel>(model, new Pos(), At);
            var server = new Pos();
            uint seq = 0;
            void Cycle(int n)
            {
                for (int k = 0; k < n; k++)
                {
                    seq = p.Predict(new Vel { V = 1f }, 1f / 60f);
                    p.Predict(new Vel { V = -1f }, 1f / 60f);
                    server = model.Step(server, new Vel { V = 1f }, 1f / 60f);
                    p.Reconcile(server, seq);
                    server = model.Step(server, new Vel { V = -1f }, 1f / 60f);
                    _ = p.DisplayPosition;
                }
            }
            Cycle(100);
            long before = GC.GetAllocatedBytesForCurrentThread();
            Cycle(1000);
            long allocated = GC.GetAllocatedBytesForCurrentThread() - before;
            Assert.True(allocated < 512, allocated + " bytes allocated over 1,000 reconciles");
        }

        [Fact(DisplayName = "Start() on a reconnect forgets the old connection's samples, so the new host's clock is used at once")]
        public void StartForgetsOldSamples()
        {
            double now = 1000;
            var sync = new NimbleTimeSync(() => now);
            double jump = 0;
            sync.OnTimeJump += j => jump = j;

            // Host A: offset 1,000 ms over a fast 20 ms path. The pongs are delivered rtt later by the simulated path.
            double rtt = 20, offset = 1000;
            void Run(double ms)
            {
                var pending = new System.Collections.Generic.List<(double at, double t)>();
                for (double end = now + ms; now < end; now += 1)
                {
                    while (sync.TryTakePing(out double t)) pending.Add((t + rtt, t));
                    for (int k = pending.Count - 1; k >= 0; k--)
                        if (pending[k].at <= now) { sync.OnPong(pending[k].t, pending[k].t + rtt / 2 + offset); pending.RemoveAt(k); }
                }
            }
            sync.Start();
            Run(5000);
            Assert.InRange(sync.ServerNow - (now + 1000), -1, 1);
            Assert.InRange(sync.RttMs, 19, 21);

            // Reconnect to host B: offset 5,000 ms over a slower 60 ms path. The old 20 ms samples would win min-RTT.
            rtt = 60;
            offset = 5000;
            sync.Start();
            Run(1000);
            Assert.InRange(jump, 3990, 4010);
            Assert.InRange(sync.ServerNow - (now + 5000), -1, 1);
            Assert.InRange(sync.RttMs, 59, 61);
            Assert.True(sync.IsSynced);
        }

        [Fact(DisplayName = "DecodeText allocates nothing per scalar")]
        public void ScalarsDoNotAllocate()
        {
            static string Message(int scalars)
            {
                var sb = new StringBuilder("{\"type\":\"nf:room:ping\",\"a\":[");
                for (int k = 0; k < scalars; k++) sb.Append(k % 3 == 0 ? "true," : k % 3 == 1 ? "null," : "12.5e3,");
                return sb.Append("false]}").ToString();
            }
            string small = Message(10), big = Message(3000);
            NetProtocol.DecodeText(small);
            NetProtocol.DecodeText(big);
            long a = GC.GetAllocatedBytesForCurrentThread();
            Assert.True(NetProtocol.DecodeText(small).Ok);
            long b = GC.GetAllocatedBytesForCurrentThread();
            Assert.True(NetProtocol.DecodeText(big).Ok);
            long c = GC.GetAllocatedBytesForCurrentThread();
            long perScalar = ((c - b) - (b - a)) / 2990;
            Assert.True(perScalar == 0, "about " + perScalar + " bytes per scalar (small " + (b - a) + ", big " + (c - b) + ")");
        }
    }
}
