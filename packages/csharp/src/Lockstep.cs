using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace NimbleFox.Multiplayer
{
    /// <summary>A deterministic simulation for <c>lockstep</c> games: NFixed math only, no UnityEngine.</summary>
    public interface ISimulation<TInput> where TInput : struct
    {
        void Step(ReadOnlySpan<TInput> inputsBySeat, int frame);

        /// <summary>The complete state.</summary>
        void Save(NetWriter w);

        void Load(NetReader r);

        /// <summary>E.g. FNV-1a over the Save bytes.</summary>
        uint Checksum();
    }

    public enum LockstepMode { Rollback, Delay }

    public sealed class LockstepConfig
    {
        public LockstepMode Mode { get; set; } = LockstepMode.Rollback;
        public int FrameRate { get; set; } = 60;
        public int InputDelay { get; set; } = 2;
        public int MaxRollback { get; set; } = 8;
        public int ChecksumEvery { get; set; } = 30;
        public int Seats { get; set; } = 2;
        public int LocalSeat { get; set; }
    }

    /// <summary>
    /// The lockstep and rollback core. It never touches the network: the game layer sends what
    /// <see cref="OnLocalInput"/> and <see cref="OnChecksum"/> raise to the relay and feeds back what the relay delivers
    /// through <see cref="AddRemoteInput"/> and <see cref="AddRemoteChecksum"/>. The fixed-step accumulator that calls
    /// <see cref="Tick"/> lives in the Unity pump.
    /// </summary>
    public sealed class LockstepSession<TInput> where TInput : struct
    {
        // Inputs without references compare by their bytes: no boxing, and no custom Equals can hide a misprediction.
        static readonly bool bytewise = !RuntimeHelpers.IsReferenceOrContainsReferences<TInput>();
        static readonly EqualityComparer<TInput> equality = EqualityComparer<TInput>.Default;

        readonly ISimulation<TInput> sim;
        readonly bool rollback;
        readonly int seats, localSeat, inputDelay, maxRollback, checksumEvery, ring, inputWindow;

        // Confirmed inputs per seat by frame, and per seat the last frame up to which every input is confirmed.
        readonly Dictionary<int, TInput>[] confirmed;
        readonly int[] contiguous;
        TInput lastLocal;

        // Rollback: the state at the start of each recent frame and the inputs it was simulated with, by frame % ring.
        // The buffers, writer and reader are reused, so a steady match allocates nothing per frame.
        readonly byte[][] saved;
        readonly int[] savedLength;
        readonly TInput[][] used;
        readonly NetWriter writer = new NetWriter();
        readonly NetReader reader = new NetReader(Array.Empty<byte>());
        readonly List<int> drop = new List<int>();
        readonly TInput[] inputs;
        int rollbackTo = int.MaxValue;

        // Checksums: after the latest Step of each checksum frame not yet reported; reported ones; peers' early ones.
        readonly Dictionary<int, uint> stepSums = new Dictionary<int, uint>();
        readonly Dictionary<int, uint> ownSums = new Dictionary<int, uint>();
        readonly Dictionary<(int seat, int frame), uint> remoteSums = new Dictionary<(int, int), uint>();
        readonly HashSet<int> desynced = new HashSet<int>();
        int nextChecksum;

        public LockstepSession(ISimulation<TInput> sim, LockstepConfig cfg)
        {
            this.sim = sim ?? throw new ArgumentNullException(nameof(sim));
            if (cfg == null) throw new ArgumentNullException(nameof(cfg));
            if (cfg.Seats < 1 || cfg.LocalSeat < 0 || cfg.LocalSeat >= cfg.Seats || cfg.InputDelay < 0 || cfg.MaxRollback < 0
                || cfg.ChecksumEvery < 1 || cfg.FrameRate < 1)
                throw new ArgumentException("invalid lockstep config", nameof(cfg));
            rollback = cfg.Mode == LockstepMode.Rollback;
            seats = cfg.Seats;
            localSeat = cfg.LocalSeat;
            inputDelay = cfg.InputDelay;
            maxRollback = cfg.MaxRollback;
            checksumEvery = cfg.ChecksumEvery;
            ring = maxRollback + 2;
            // No honest peer runs this far ahead: it would be waiting for our inputs (10 s of frames is ample).
            inputWindow = inputDelay + maxRollback + 10 * cfg.FrameRate;

            confirmed = new Dictionary<int, TInput>[seats];
            contiguous = new int[seats];
            for (int s = 0; s < seats; s++)
            {
                confirmed[s] = new Dictionary<int, TInput>();
                contiguous[s] = inputDelay - 1; // frames before the delay are default input for everyone
            }
            inputs = new TInput[seats];
            if (rollback)
            {
                saved = new byte[ring][];
                savedLength = new int[ring];
                used = new TInput[ring][];
                for (int k = 0; k < ring; k++) used[k] = new TInput[seats];
            }
        }

        /// <summary>The frame's input for the relay: (frame, input).</summary>
        public event Action<int, TInput> OnLocalInput;

        /// <summary>Re-simulated from this frame after a misprediction; re-sync visuals.</summary>
        public event Action<int> OnRolledBack;

        /// <summary>The checksum after a confirmed frame, for the relay: (frame, checksum).</summary>
        public event Action<int, uint> OnChecksum;

        /// <summary>A peer's checksum for this frame differs from ours; the match ends unranked.</summary>
        public event Action<int> OnDesync;

        /// <summary>
        /// Remote inputs and checksums dropped because their seat doesn't exist or their frame is implausibly far ahead.
        /// They come from the network, so they are counted rather than thrown.
        /// </summary>
        public int RejectedCount { get; private set; }

        /// <summary>The next frame to simulate (= frames simulated so far).</summary>
        public int Frame { get; private set; }

        /// <summary>True while re-simulating after a rollback: skip sounds and particles.</summary>
        public bool IsResimulating { get; private set; }

        /// <summary>The local input for frame <c>Frame + InputDelay</c>; later calls before <see cref="Frame"/> changes are ignored.</summary>
        public void SetLocalInput(TInput input)
        {
            int frame = Frame + inputDelay;
            if (confirmed[localSeat].ContainsKey(frame)) return;
            Confirm(localSeat, frame, input);
            lastLocal = input;
            OnLocalInput?.Invoke(frame, input);
        }

        /// <summary>A peer's input, relayed by the server (which stamps the seat).</summary>
        public void AddRemoteInput(int seat, int frame, TInput input)
        {
            if (seat < 0 || seat >= seats || frame > Frame + inputWindow)
            {
                RejectedCount++;
                return;
            }
            if (seat == localSeat || frame <= contiguous[seat] || confirmed[seat].ContainsKey(frame)) return;
            Confirm(seat, frame, input);
            // A frame already simulated with a different (predicted) input is re-simulated on the next Tick. Such a
            // frame is never older than MaxRollback: Tick doesn't run ahead of that.
            if (rollback && frame < Frame && !Same(used[frame % ring][seat], input))
                rollbackTo = Math.Min(rollbackTo, frame);
        }

        /// <summary>A peer's checksum, relayed by the server; raises <see cref="OnDesync"/> when it differs from ours.</summary>
        public void AddRemoteChecksum(int seat, int frame, uint checksum)
        {
            if (seat < 0 || seat >= seats || frame > nextChecksum + 64 * checksumEvery)
            {
                RejectedCount++;
                return;
            }
            if (seat == localSeat || frame % checksumEvery != 0) return;
            if (ownSums.TryGetValue(frame, out uint own))
            {
                if (own != checksum) Desync(frame);
            }
            else if (frame >= nextChecksum) remoteSums[(seat, frame)] = checksum;
        }

        /// <summary>Simulates frame <see cref="Frame"/> and returns true, or returns false while it has to wait for input.</summary>
        public bool Tick()
        {
            if (rollbackTo < Frame) RollBack();
            rollbackTo = int.MaxValue;

            bool ready = rollback ? RollbackDepthAfterStep() <= maxRollback : AllRemoteConfirmed(Frame);
            if (ready)
            {
                if (!confirmed[localSeat].ContainsKey(Frame + inputDelay)) SetLocalInput(lastLocal); // the game skipped a frame
                Simulate(Frame, resimulating: false);
                Frame++;
                if (Frame % 64 == 0) Prune();
            }
            ReportChecksums();
            return ready;
        }

        void RollBack()
        {
            int from = rollbackTo;
            reader.Reset(saved[from % ring], savedLength[from % ring]);
            sim.Load(reader);
            IsResimulating = true;
            try
            {
                for (int f = from; f < Frame; f++) Simulate(f, resimulating: true);
            }
            finally
            {
                IsResimulating = false;
            }
            OnRolledBack?.Invoke(from);
        }

        /// <summary>How deep a rollback could go after simulating this frame: to the earliest predicted input.</summary>
        int RollbackDepthAfterStep()
        {
            int earliestPredicted = int.MaxValue;
            for (int s = 0; s < seats; s++)
                if (s != localSeat) earliestPredicted = Math.Min(earliestPredicted, contiguous[s] + 1);
            return earliestPredicted > Frame ? 0 : Frame + 1 - earliestPredicted;
        }

        bool AllRemoteConfirmed(int frame)
        {
            for (int s = 0; s < seats; s++)
                if (s != localSeat && contiguous[s] < frame && !confirmed[s].ContainsKey(frame)) return false;
            return true;
        }

        void Simulate(int frame, bool resimulating)
        {
            if (rollback)
            {
                writer.Reset();
                sim.Save(writer);
                savedLength[frame % ring] = writer.CopyTo(ref saved[frame % ring]);
            }
            for (int s = 0; s < seats; s++)
            {
                inputs[s] = InputFor(s, frame);
                if (rollback) used[frame % ring][s] = inputs[s];
            }
            sim.Step(inputs, frame);
            if (frame % checksumEvery == 0) stepSums[frame] = sim.Checksum();
        }

        static bool Same(TInput a, TInput b)
        {
            if (!bytewise) return equality.Equals(a, b);
            var x = MemoryMarshal.AsBytes(MemoryMarshal.CreateReadOnlySpan(ref a, 1));
            var y = MemoryMarshal.AsBytes(MemoryMarshal.CreateReadOnlySpan(ref b, 1));
            return x.SequenceEqual(y);
        }

        /// <summary>The confirmed input, or the prediction: the seat's latest confirmed input.</summary>
        TInput InputFor(int seat, int frame)
        {
            if (frame < inputDelay) return default;
            if (confirmed[seat].TryGetValue(frame, out var input)) return input;
            int latest = contiguous[seat];
            return latest < inputDelay ? default : confirmed[seat][latest];
        }

        void Confirm(int seat, int frame, TInput input)
        {
            var c = confirmed[seat];
            c[frame] = input;
            while (c.ContainsKey(contiguous[seat] + 1)) contiguous[seat]++;
        }

        /// <summary>Reports checksum frames once every input up to them is confirmed, in frame order.</summary>
        void ReportChecksums()
        {
            int allConfirmed = int.MaxValue;
            for (int s = 0; s < seats; s++) allConfirmed = Math.Min(allConfirmed, contiguous[s]);
            while (nextChecksum < Frame && nextChecksum <= allConfirmed && nextChecksum < rollbackTo)
            {
                int frame = nextChecksum;
                nextChecksum += checksumEvery;
                uint sum = stepSums[frame];
                stepSums.Remove(frame);
                ownSums[frame] = sum;
                OnChecksum?.Invoke(frame, sum);
                for (int s = 0; s < seats; s++)
                {
                    if (!remoteSums.TryGetValue((s, frame), out uint theirs)) continue;
                    remoteSums.Remove((s, frame));
                    if (theirs != sum) Desync(frame);
                }
            }
        }

        void Desync(int frame)
        {
            if (desynced.Add(frame)) OnDesync?.Invoke(frame);
        }

        /// <summary>Drops inputs no rollback or prediction can need, and old checksums and desync frames.</summary>
        void Prune()
        {
            int oldestFrame = Frame - ring;
            for (int s = 0; s < seats; s++)
            {
                int keepFrom = Math.Min(contiguous[s], oldestFrame);
                foreach (int f in confirmed[s].Keys) if (f < keepFrom) drop.Add(f);
                foreach (int f in drop) confirmed[s].Remove(f);
                drop.Clear();
            }
            int oldestSum = nextChecksum - 64 * checksumEvery;
            foreach (int f in ownSums.Keys) if (f < oldestSum) drop.Add(f);
            foreach (int f in drop) ownSums.Remove(f);
            drop.Clear();
            foreach (int f in desynced) if (f < oldestSum) drop.Add(f);
            foreach (int f in drop) desynced.Remove(f);
            drop.Clear();
        }
    }
}
