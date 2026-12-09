using System;
using System.Collections.Generic;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// Client-side prediction of the local player: inputs step the movement model at once, and each
    /// server state at <c>AckSeq</c> is reconciled by replaying the inputs the server hasn't acknowledged yet.
    /// Small corrections are blended out of <see cref="DisplayPosition"/>; large ones snap.
    /// </summary>
    public sealed class NetPredictor<TState, TInput>
    {
        readonly IMovementModel<TState, TInput> model;
        readonly Func<TState, NetVec3> position;
        readonly List<(uint seq, TInput input, float dt)> pending = new List<(uint, TInput, float)>();
        uint lastSeq, lastAck;

        // The visual error left from the last correction, and how much predicted time has passed since it.
        NetVec3 correction;
        double sinceCorrectionMs;

        public NetPredictor(IMovementModel<TState, TInput> model, TState initial, Func<TState, NetVec3> position)
        {
            this.model = model ?? throw new ArgumentNullException(nameof(model));
            this.position = position ?? throw new ArgumentNullException(nameof(position));
            Current = initial;
        }

        public TState Current { get; private set; }
        public int PendingCount => pending.Count;

        /// <summary>Errors shorter than this (in world units) blend; longer ones snap.</summary>
        public float SmoothThreshold { get; set; } = 0.5f;

        /// <summary>How long a small correction takes to blend out, in predicted time.</summary>
        public double CorrectionSmoothingMs { get; set; } = 100;

        /// <summary>Where to draw the local player.</summary>
        public NetVec3 DisplayPosition
        {
            get
            {
                var p = position(Current);
                double left = CorrectionSmoothingMs > 0 ? 1 - sinceCorrectionMs / CorrectionSmoothingMs : 0;
                if (left <= 0) return p;
                float k = (float)left;
                return new NetVec3(p.X + correction.X * k, p.Y + correction.Y * k, p.Z + correction.Z * k);
            }
        }

        /// <summary>Steps the prediction with this tick's input and returns the <c>seq</c> it is sent with.</summary>
        public uint Predict(TInput input, float dt)
        {
            uint seq = ++lastSeq;
            pending.Add((seq, input, dt));
            Current = model.Step(Current, input, dt);
            sinceCorrectionMs += dt * 1000.0;
            return seq;
        }

        /// <summary>
        /// Takes the server's state after input <paramref name="ackSeq"/> and replays the later inputs. A state older
        /// than one already applied (a reordered snapshot) is ignored: the inputs it would need are gone.
        /// </summary>
        public void Reconcile(TState serverState, uint ackSeq)
        {
            if (ackSeq < lastAck) return;
            lastAck = ackSeq;
            var shown = DisplayPosition;
            int acked = 0;
            while (acked < pending.Count && pending[acked].seq <= ackSeq) acked++; // pending is in seq order
            pending.RemoveRange(0, acked);
            var s = serverState;
            foreach (var p in pending) s = model.Step(s, p.input, p.dt);
            Current = s;

            var now = position(Current);
            var error = new NetVec3(shown.X - now.X, shown.Y - now.Y, shown.Z - now.Z);
            float length = MathF.Sqrt(error.X * error.X + error.Y * error.Y + error.Z * error.Z);
            correction = length < SmoothThreshold ? error : default;
            sinceCorrectionMs = 0;
        }
    }
}
