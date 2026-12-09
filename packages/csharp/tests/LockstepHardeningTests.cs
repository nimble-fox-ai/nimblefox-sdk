// Tests: lockstep hardening.

using System;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class LockstepHardeningTests
    {
        public interface IValue { int Value { get; } }

        /// <summary>A plain input struct (not IEquatable), so a comparer that boxes would allocate on every input.</summary>
        public struct Move : IValue
        {
            public sbyte Dx;
            public bool Boost;
            public int Value => Dx * 2 + (Boost ? 1 : 0);
        }

        /// <summary>An input whose custom Equals calls every two values equal; rollback must not trust it.</summary>
        public struct Sticky : IValue
        {
            public int V;
            public int Value => V;
            public override bool Equals(object obj) => obj is Sticky;
            public override int GetHashCode() => 0;
        }

        static Move MoveFor(int seat, int frame) => new Move { Dx = (sbyte)((frame / 5 + seat) % 3 - 1), Boost = (frame / 11 + seat) % 2 == 0 };
        static Sticky StickyFor(int seat, int frame) => new Sticky { V = (frame / 6 + seat * 3) % 4 };

        /// <summary>A deterministic integer simulation that allocates nothing in Step, Save, Load or Checksum.</summary>
        sealed class Counter<T> : ISimulation<T> where T : struct, IValue
        {
            readonly int[] x = new int[2];
            int frame = -1;
            public int CorruptFrom = int.MaxValue;

            public void Step(ReadOnlySpan<T> inputs, int f)
            {
                frame = f;
                for (int s = 0; s < 2; s++) x[s] = unchecked(x[s] * 31 + inputs[s].Value + f);
            }

            public void Save(NetWriter w)
            {
                w.WriteInt(frame, -1, int.MaxValue);
                for (int s = 0; s < 2; s++) w.WriteInt(x[s], int.MinValue, int.MaxValue);
            }

            public void Load(NetReader r)
            {
                frame = r.ReadInt(-1, int.MaxValue);
                for (int s = 0; s < 2; s++) x[s] = r.ReadInt(int.MinValue, int.MaxValue);
            }

            public uint Checksum()
            {
                uint h = 2166136261;
                h = (h ^ (uint)frame) * 16777619;
                for (int s = 0; s < 2; s++) h = (h ^ (uint)x[s]) * 16777619;
                return frame >= CorruptFrom ? h + 7 : h;
            }
        }

        struct Message<T>
        {
            public int Due, To, Seat, Frame;
            public bool IsChecksum;
            public T Input;
            public uint Sum;
        }

        /// <summary>Two sessions through a relay with a fixed latency in frames; its queue is preallocated.</summary>
        sealed class Match<T> where T : struct, IValue
        {
            public readonly LockstepSession<T>[] Sessions = new LockstepSession<T>[2];
            public readonly Counter<T>[] Sims = { new Counter<T>(), new Counter<T>() };
            public readonly uint[][] Sums = { new uint[1000], new uint[1000] };
            public int RolledBack, Desyncs, Stalls;
            readonly Func<int, int, T> input;
            readonly int latency;
            readonly Message<T>[] queue = new Message<T>[4096];
            readonly int[] lastFrame = { -1, -1 };
            int queued, loop;

            public Match(Func<int, int, T> input, int latency, int corruptSeat = -1)
            {
                this.input = input;
                this.latency = latency;
                for (int s = 0; s < 2; s++)
                {
                    if (s == corruptSeat) Sims[s].CorruptFrom = 0;
                    var peer = new Peer(this, s);
                    var session = new LockstepSession<T>(Sims[s], new LockstepConfig { Seats = 2, LocalSeat = s });
                    session.OnLocalInput += peer.LocalInput;
                    session.OnChecksum += peer.Checksum;
                    session.OnRolledBack += peer.RolledBack;
                    session.OnDesync += peer.Desync;
                    Sessions[s] = session;
                }
            }

            sealed class Peer
            {
                readonly Match<T> m;
                readonly int seat;
                public Peer(Match<T> m, int seat) { this.m = m; this.seat = seat; }
                public void LocalInput(int frame, T i) => m.Send(new Message<T> { To = 1 - seat, Seat = seat, Frame = frame, Input = i });
                public void Checksum(int frame, uint sum)
                {
                    if (frame / 30 < m.Sums[seat].Length) m.Sums[seat][frame / 30] = sum;
                    m.Send(new Message<T> { To = 1 - seat, Seat = seat, Frame = frame, IsChecksum = true, Sum = sum });
                }
                public void RolledBack(int frame) => m.RolledBack++;
                public void Desync(int frame) => m.Desyncs++;
            }

            void Send(Message<T> message)
            {
                message.Due = loop + latency;
                queue[queued++] = message;
            }

            /// <summary>Runs until both sessions have simulated <paramref name="frames"/> more frames.</summary>
            public void Run(int frames)
            {
                int until = Math.Max(Sessions[0].Frame, Sessions[1].Frame) + frames;
                for (int guard = 0; (Sessions[0].Frame < until || Sessions[1].Frame < until) && guard < 50 * frames; guard++, loop++)
                {
                    int kept = 0;
                    for (int k = 0; k < queued; k++)
                    {
                        var msg = queue[k];
                        if (msg.Due > loop) { queue[kept++] = msg; continue; }
                        if (msg.IsChecksum) Sessions[msg.To].AddRemoteChecksum(msg.Seat, msg.Frame, msg.Sum);
                        else Sessions[msg.To].AddRemoteInput(msg.Seat, msg.Frame, msg.Input);
                    }
                    queued = kept;
                    for (int s = 0; s < 2; s++)
                    {
                        var session = Sessions[s];
                        if (session.Frame != lastFrame[s])
                        {
                            lastFrame[s] = session.Frame;
                            session.SetLocalInput(input(s, session.Frame + 2));
                        }
                        if (!session.Tick()) Stalls++;
                    }
                }
                Assert.True(Sessions[0].Frame >= until && Sessions[1].Frame >= until, "the match got stuck");
            }
        }

        /// <summary>Checksums of the simulation stepped directly with the true inputs (default before InputDelay 2).</summary>
        static uint[] Oracle<T>(Func<int, int, T> input, int frames) where T : struct, IValue
        {
            var sim = new Counter<T>();
            var sums = new uint[frames / 30 + 1];
            var inputs = new T[2];
            for (int f = 0; f < frames; f++)
            {
                for (int s = 0; s < 2; s++) inputs[s] = f < 2 ? default : input(s, f);
                sim.Step(inputs, f);
                if (f % 30 == 0) sums[f / 30] = sim.Checksum();
            }
            return sums;
        }

        [Fact(DisplayName = "a steady rollback match allocates nothing per frame, rollbacks included")]
        public void SteadyMatchDoesNotAllocate()
        {
            var match = new Match<Move>(MoveFor, latency: 4);
            match.Run(2500); // past the first pruning cycles, so the session's tables have their final size
            int rolledBack = match.RolledBack;
            long before = GC.GetAllocatedBytesForCurrentThread();
            match.Run(1000);
            long allocated = GC.GetAllocatedBytesForCurrentThread() - before;
            Assert.True(match.RolledBack - rolledBack >= 20, "too few rollbacks while measuring: " + (match.RolledBack - rolledBack));
            Assert.True(allocated < 1024, allocated + " bytes allocated over 1,000 frames");
            Assert.Equal(0, match.Desyncs);
        }

        [Fact(DisplayName = "an input whose Equals hides differences still rolls back, and stays in sync")]
        public void CustomEqualsDoesNotHideMispredictions()
        {
            var match = new Match<Sticky>(StickyFor, latency: 6);
            match.Run(1200);
            var oracle = Oracle<Sticky>(StickyFor, 1201);
            Assert.True(match.RolledBack >= 50, "only " + match.RolledBack + " rollbacks");
            Assert.Equal(0, match.Desyncs);
            for (int s = 0; s < 2; s++)
                for (int k = 0; k * 30 <= 1080; k++) Assert.Equal(oracle[k], match.Sums[s][k]);
        }

        [Fact(DisplayName = "a seat number that doesn't exist is dropped and counted, not thrown")]
        public void BadSeatsAreRejected()
        {
            var match = new Match<Move>(MoveFor, latency: 4);
            match.Run(100);
            var session = match.Sessions[0];
            session.AddRemoteInput(-1, session.Frame, default);
            session.AddRemoteInput(2, session.Frame, default);
            session.AddRemoteChecksum(7, 30, 1);
            session.AddRemoteChecksum(-3, 30, 1);
            Assert.Equal(4, session.RejectedCount);
            match.Run(200);
            Assert.Equal(0, match.Desyncs);
            Assert.Equal(4, session.RejectedCount);
        }

        [Fact(DisplayName = "inputs and checksums far in the future are dropped without being stored; near ones are kept")]
        public void FarFutureFloodIsNotStored()
        {
            var match = new Match<Move>(MoveFor, latency: 4);
            match.Run(300);
            var session = match.Sessions[0];
            session.AddRemoteInput(1, session.Frame + 20, MoveFor(1, session.Frame + 20)); // plausible: kept
            Assert.Equal(0, session.RejectedCount);
            int far = session.Frame + 100_000;
            long before = GC.GetAllocatedBytesForCurrentThread();
            for (int k = 0; k < 50_000; k++)
            {
                session.AddRemoteInput(1, far + k, default);
                session.AddRemoteChecksum(1, (far + k) * 30, 1);
            }
            long allocated = GC.GetAllocatedBytesForCurrentThread() - before;
            Assert.Equal(100_000, session.RejectedCount);
            Assert.True(allocated < 1024, allocated + " bytes allocated by a flood of 100,000 far-future messages");
            match.Run(300);
            Assert.Equal(0, match.Desyncs);
        }

        [Fact(DisplayName = "old desync frames are pruned, so a long desynced match doesn't grow")]
        public void DesyncFramesArePruned()
        {
            var match = new Match<Move>(MoveFor, latency: 4, corruptSeat: 1);
            match.Run(3000);
            int desyncs = match.Desyncs;
            long before = GC.GetAllocatedBytesForCurrentThread();
            match.Run(3000);
            long allocated = GC.GetAllocatedBytesForCurrentThread() - before;
            Assert.True(match.Desyncs - desyncs >= 150, "OnDesync stopped: " + (match.Desyncs - desyncs));
            Assert.True(allocated < 1024, allocated + " bytes allocated over 3,000 desynced frames");
        }
    }
}
