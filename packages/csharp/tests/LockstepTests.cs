// Tests: lockstep.

using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class LockstepTests
    {
        public struct Pad { public sbyte Dx, Dy; public bool Boost; }

        /// <summary>A small deterministic NFixed simulation: two movers that turn, move and push each other apart.</summary>
        sealed class Arena : ISimulation<Pad>
        {
            public Func<bool> Resimulating = () => false;
            public int CorruptFrom = int.MaxValue;
            public int Steps, Resims;
            public readonly List<string> Problems = new List<string>();

            readonly NFixed[] x = new NFixed[2], y = new NFixed[2], heading = new NFixed[2];
            int frame = -1;
            uint score;

            public Arena()
            {
                x[0] = NFixed.FromInt(-3); x[1] = NFixed.FromInt(3);
                y[0] = NFixed.FromRatio(1, 3); y[1] = NFixed.FromRatio(-1, 7);
            }

            public void Step(ReadOnlySpan<Pad> inputs, int f)
            {
                Steps++;
                if (Resimulating()) Resims++;
                if (inputs.Length != 2) Problems.Add("inputs for " + inputs.Length + " seats");
                if (f != frame + 1) Problems.Add("stepped frame " + f + " on the state after frame " + frame);
                frame = f;
                var step = NFixed.FromRatio(1, 20);
                for (int s = 0; s < 2; s++)
                {
                    var speed = inputs[s].Boost ? NFixed.FromRatio(3, 2) : NFixed.FromInt(1);
                    heading[s] = heading[s] + NFixed.FromRatio(inputs[s].Dx, 24);
                    x[s] = x[s] + NFixed.Cos(heading[s]) * step * speed * NFixed.FromInt(inputs[s].Dy);
                    y[s] = y[s] + NFixed.Sin(heading[s]) * step * speed * NFixed.FromInt(inputs[s].Dy);
                }
                var dx = x[1] - x[0];
                var dy = y[1] - y[0];
                var d2 = dx * dx + dy * dy;
                if (d2.Raw < NFixed.FromInt(1).Raw && d2.Raw > 0)
                {
                    var push = NFixed.FromRatio(1, 10) / NFixed.Sqrt(d2);
                    x[0] = x[0] - dx * push; y[0] = y[0] - dy * push;
                    x[1] = x[1] + dx * push; y[1] = y[1] + dy * push;
                    score++;
                }
                if (f >= CorruptFrom) score += 7; // the injected sim difference
            }

            static void Long(NetWriter w, long v) { w.WriteInt((int)(v >> 32), int.MinValue, int.MaxValue); w.WriteInt(unchecked((int)v), int.MinValue, int.MaxValue); }
            static long Long(NetReader r) { long hi = r.ReadInt(int.MinValue, int.MaxValue); long lo = (uint)r.ReadInt(int.MinValue, int.MaxValue); return (hi << 32) | lo; }

            public void Save(NetWriter w)
            {
                w.WriteInt(frame, -1, int.MaxValue);
                Long(w, score);
                for (int s = 0; s < 2; s++) { Long(w, x[s].Raw); Long(w, y[s].Raw); Long(w, heading[s].Raw); }
            }

            public void Load(NetReader r)
            {
                frame = r.ReadInt(-1, int.MaxValue);
                score = (uint)Long(r);
                for (int s = 0; s < 2; s++) { x[s] = NFixed.FromRaw(Long(r)); y[s] = NFixed.FromRaw(Long(r)); heading[s] = NFixed.FromRaw(Long(r)); }
                if (!r.AtEnd) Problems.Add("Load left bytes");
            }

            public uint Checksum() // FNV-1a over the Save bytes
            {
                var w = new NetWriter();
                Save(w);
                uint h = 2166136261;
                foreach (var b in w.ToArray()) { h ^= b; h *= 16777619; }
                return h;
            }
        }

        /// <summary>The true input of a seat for a frame: changes every 7 frames, so predictions miss and force rollbacks.</summary>
        static Pad Input(int seat, int frame)
        {
            uint h = (uint)(frame / 7) * 2654435761u ^ (uint)(seat + 1) * 40503u;
            h ^= h >> 13; h *= 0x5bd1e995; h ^= h >> 15;
            return new Pad { Dx = (sbyte)(h % 3 - 1), Dy = (sbyte)(h / 3 % 3 - 1), Boost = h / 9 % 4 == 0 };
        }

        /// <summary>The oracle: the simulation stepped directly with every seat's true inputs (default before InputDelay).</summary>
        static Dictionary<int, uint> OracleChecksums(int frames, int inputDelay, int every)
        {
            var sim = new Arena();
            var sums = new Dictionary<int, uint>();
            var inputs = new Pad[2];
            for (int f = 0; f < frames; f++)
            {
                for (int s = 0; s < 2; s++) inputs[s] = f < inputDelay ? default : Input(s, f);
                sim.Step(inputs, f);
                if (f % every == 0) sums[f] = sim.Checksum();
            }
            Assert.Empty(sim.Problems);
            return sums;
        }

        sealed class Peer
        {
            public LockstepSession<Pad> Session;
            public Arena Sim;
            public readonly Dictionary<int, uint> Checksums = new Dictionary<int, uint>();
            public readonly List<int> RolledBack = new List<int>();
            public readonly List<(int frame, int at)> Desyncs = new List<(int, int)>();
            public readonly List<string> Problems = new List<string>();
            public int Stalls, LastInputFrame = -1;
        }

        /// <summary>
        /// Two peers through a relay with `latency` frames from one client to the other (100 ms RTT to the relay at 60 fps
        /// = 6 frames client to client). Each loop iteration is one 60 Hz frame of wall time for both.
        /// </summary>
        static Peer[] Play(LockstepMode mode, int untilFrame, int latency, int corruptSeat = -1, int corruptFrom = int.MaxValue,
            Func<Peer[], bool> done = null, int maxLoops = 20_000)
        {
            var peers = new Peer[2];
            var queue = new List<(int due, int to, Action<LockstepSession<Pad>> deliver)>();
            int loop = 0;
            for (int s = 0; s < 2; s++)
            {
                var cfg = new LockstepConfig { Mode = mode, Seats = 2, LocalSeat = s };
                var sim = new Arena { CorruptFrom = s == corruptSeat ? corruptFrom : int.MaxValue };
                var p = new Peer { Sim = sim, Session = new LockstepSession<Pad>(sim, cfg) };
                sim.Resimulating = () => p.Session.IsResimulating;
                int me = s, other = 1 - s;
                p.Session.OnLocalInput += (frame, input) =>
                {
                    if (frame != p.Session.Frame + cfg.InputDelay) p.Problems.Add($"local input stamped {frame} at frame {p.Session.Frame}");
                    queue.Add((loop + latency, other, ss => ss.AddRemoteInput(me, frame, input)));
                };
                p.Session.OnChecksum += (frame, sum) =>
                {
                    if (p.Checksums.ContainsKey(frame)) p.Problems.Add("checksum for frame " + frame + " twice");
                    p.Checksums[frame] = sum;
                    queue.Add((loop + latency, other, ss => ss.AddRemoteChecksum(me, frame, sum)));
                };
                p.Session.OnRolledBack += frame =>
                {
                    p.RolledBack.Add(frame);
                    int depth = p.Session.Frame - frame;
                    if (depth < 1 || depth > cfg.MaxRollback) p.Problems.Add($"rolled back to {frame} at frame {p.Session.Frame} (depth {depth})");
                };
                p.Session.OnDesync += frame => p.Desyncs.Add((frame, p.Session.Frame));
                peers[s] = p;
            }
            for (; loop < maxLoops && peers.Any(p => p.Session.Frame < untilFrame) && !(done?.Invoke(peers) ?? false); loop++)
            {
                foreach (var m in queue.Where(m => m.due <= loop).ToList())
                {
                    queue.Remove(m);
                    m.deliver(peers[m.to].Session);
                }
                foreach (var p in peers)
                {
                    if (p.Session.Frame != p.LastInputFrame)
                    {
                        p.LastInputFrame = p.Session.Frame;
                        p.Session.SetLocalInput(Input(Array.IndexOf(peers, p), p.Session.Frame + 2));
                    }
                    if (!p.Session.Tick()) p.Stalls++;
                }
            }
            if (done?.Invoke(peers) ?? false) return peers;
            foreach (var p in peers) Assert.True(p.Session.Frame >= untilFrame, $"stuck at frame {p.Session.Frame} after {loop} loops");
            return peers;
        }

        static void AssertMatchesOracle(Peer[] peers, int lastFrame)
        {
            var oracle = OracleChecksums(lastFrame + 1, 2, 30);
            foreach (var p in peers)
            {
                Assert.Empty(p.Problems);
                Assert.Empty(p.Sim.Problems);
                Assert.Empty(p.Desyncs);
                var missing = oracle.Keys.Where(f => !p.Checksums.ContainsKey(f)).ToList();
                Assert.True(missing.Count == 0, "no checksum for frames " + string.Join(",", missing.Take(5)));
                var wrong = oracle.Where(o => p.Checksums[o.Key] != o.Value).Select(o => o.Key).ToList();
                Assert.True(wrong.Count == 0, "checksums differ from the oracle at frames " + string.Join(",", wrong.Take(5)));
                Assert.All(p.Checksums.Keys, f => Assert.Equal(0, f % 30));
            }
        }

        [Fact(DisplayName = "lockstep: LockstepConfig defaults: Rollback, 60 fps, input delay 2, max rollback 8, checksum every 30")]
        public void ConfigDefaults()
        {
            var c = new LockstepConfig();
            Assert.Equal(LockstepMode.Rollback, c.Mode);
            Assert.Equal(60, c.FrameRate);
            Assert.Equal(2, c.InputDelay);
            Assert.Equal(8, c.MaxRollback);
            Assert.Equal(30, c.ChecksumEvery);
            Assert.Equal(2, c.Seats);
            Assert.Equal(0, c.LocalSeat);
        }

        [Fact(DisplayName = "lockstep_sync (core): checksums equal over 3,000 frames at 100 ms RTT with forced rollbacks, and equal to the oracle")]
        public void RollbackStaysInSync()
        {
            var peers = Play(LockstepMode.Rollback, untilFrame: 3060, latency: 6); // run on until frame 3000 is confirmed
            AssertMatchesOracle(peers, 3000);
            foreach (var p in peers)
            {
                Assert.True(p.RolledBack.Count >= 50, "only " + p.RolledBack.Count + " rollbacks were forced");
                Assert.True(p.Sim.Resims > 0, "IsResimulating was never true during a Step");
                Assert.True(p.Sim.Steps - p.Sim.Resims >= 3000, "every frame is simulated once outside re-simulation");
            }
        }

        [Fact(DisplayName = "lockstep_sync (core): an injected sim difference raises OnDesync within 60 frames, on both peers")]
        public void InjectedDifferenceRaisesDesync()
        {
            var peers = Play(LockstepMode.Rollback, untilFrame: 1200, latency: 6, corruptSeat: 1, corruptFrom: 1000,
                done: ps => ps.All(p => p.Desyncs.Count > 0)); // the match may stop at the desync
            foreach (var p in peers)
            {
                Assert.NotEmpty(p.Desyncs);
                var (frame, at) = p.Desyncs[0];
                Assert.InRange(frame, 1000, 1060);
                Assert.True(at <= 1060, "OnDesync raised at frame " + at);
            }
        }

        [Fact(DisplayName = "lockstep: rollback never goes deeper than MaxRollback; with 333 ms between peers the session stalls instead")]
        public void StallsBeyondMaxRollback()
        {
            var peers = Play(LockstepMode.Rollback, untilFrame: 660, latency: 20);
            AssertMatchesOracle(peers, 600);
            foreach (var p in peers) Assert.True(p.Stalls > 0, "Tick never waited for remote input");
        }

        [Fact(DisplayName = "lockstep: Delay mode waits for every input, never predicts or rolls back, and stays in sync")]
        public void DelayModeWaits()
        {
            var peers = Play(LockstepMode.Delay, untilFrame: 660, latency: 6);
            AssertMatchesOracle(peers, 600);
            foreach (var p in peers)
            {
                Assert.Empty(p.RolledBack);
                Assert.Equal(0, p.Sim.Resims);
                Assert.Equal(p.Session.Frame, p.Sim.Steps);
                Assert.True(p.Stalls > 0, "Tick never waited for remote input");
            }
        }

        [Fact(DisplayName = "lockstep: SetLocalInput is stamped Frame + InputDelay, once per frame; frames before the delay use default input")]
        public void LocalInputStamping()
        {
            var sim = new Arena();
            var s = new LockstepSession<Pad>(sim, new LockstepConfig { Seats = 2, LocalSeat = 1 });
            var sent = new List<(int frame, Pad input)>();
            s.OnLocalInput += (f, i) => sent.Add((f, i));
            Assert.Equal(0, s.Frame);
            Assert.False(s.IsResimulating);
            var pad = new Pad { Dx = 1, Dy = -1, Boost = true };
            s.SetLocalInput(pad);
            s.SetLocalInput(new Pad { Dx = -1 });
            Assert.Equal(new[] { (2, pad) }, sent);
            Assert.True(s.Tick()); // frame 0: every seat's input is the default, nothing to wait for
            Assert.Equal(1, s.Frame);
            s.SetLocalInput(pad);
            Assert.Equal(3, sent.Last().frame);
            Assert.True(s.Tick());
            Assert.Equal(2, s.Frame);
            Assert.Empty(sim.Problems);
        }
    }
}
