using System;
using UnityEngine;

namespace NimbleFox.Multiplayer
{
    public enum NetTransformMode
    {
        /// <summary>Level 2: samples are snapshots stamped with the server's time.</summary>
        Snapshot,
        /// <summary>
        /// Level 1 (<c>sync</c>): a remote instance's samples are player states stamped with their receive time on the
        /// transport's clock (<see cref="ITransport.NowMs"/>, <see cref="NimbleTime.LocalNow"/>).
        /// </summary>
        Owned,
    }

    /// <summary>
    /// Draws a networked entity between the samples around the render time: linear position and slerped
    /// rotation, or Hermite when the samples carry velocity; past the newest sample it extrapolates for at most
    /// <see cref="ExtrapolateMs"/> and then holds; two samples further apart than <see cref="TeleportDistance"/> snap
    /// (never drawn in between, nothing extrapolated from the jump); an entity isn't shown until the render time
    /// reaches <see cref="SpawnTimeMs"/>. Each frame it applies the time its <see cref="Mode"/>'s samples are on:
    /// <see cref="NimbleTime.RenderTime"/> (server time) in snapshot mode, <see cref="NimbleTime.LocalRenderTime"/>
    /// (the transport's clock) in owned mode; tests may call <see cref="Apply"/> with a time of their own.
    /// </summary>
    public sealed class NetTransform : MonoBehaviour
    {
        public NetTransformMode Mode = NetTransformMode.Snapshot;
        public string EntityId;

        /// <summary>How long past the newest sample to extrapolate before holding.</summary>
        public double ExtrapolateMs = 100;

        /// <summary>Two samples further apart than this snap; 0 never snaps.</summary>
        public float TeleportDistance;

        /// <summary>The render time from which the entity is shown; 0 = from its first sample.</summary>
        public double SpawnTimeMs;

        public bool Shown { get; private set; }

        struct Sample
        {
            public double TimeMs;
            public Vector3 Position;
            public Quaternion Rotation;
            public Vector3 Velocity;
            public bool HasVelocity;
        }

        const int Capacity = 32;
        readonly Sample[] samples = new Sample[Capacity];
        int first, count;
        Renderer[] renderers;

        public void AddSample(double timeMs, Vector3 position, Quaternion rotation) => Add(timeMs, position, rotation, Vector3.zero, false);

        public void AddSample(double timeMs, Vector3 position, Quaternion rotation, Vector3 velocity) => Add(timeMs, position, rotation, velocity, true);

        /// <summary>Forgets the samples (a respawn, or a new connection).</summary>
        public void Clear()
        {
            first = count = 0;
        }

        void Add(double timeMs, Vector3 position, Quaternion rotation, Vector3 velocity, bool hasVelocity)
        {
            var s = new Sample { TimeMs = timeMs, Position = position, Rotation = rotation, Velocity = velocity, HasVelocity = hasVelocity };
            // Samples are kept in time order; a late one goes to its place, one with a time already held replaces it.
            int at = count;
            while (at > 0 && At(at - 1).TimeMs > timeMs) at--;
            if (at > 0 && At(at - 1).TimeMs == timeMs)
            {
                samples[Index(at - 1)] = s;
                return;
            }
            if (count == Capacity)
            {
                if (at == 0) return; // older than everything held
                first = (first + 1) % Capacity;
                count--;
                at--;
            }
            for (int i = count; i > at; i--) samples[Index(i)] = samples[Index(i - 1)];
            samples[Index(at)] = s;
            count++;
        }

        int Index(int i) => (first + i) % Capacity;
        Sample At(int i) => samples[Index(i)];

        void Update()
        {
            if (NimbleTime.IsRunning) Apply(Mode == NetTransformMode.Owned ? NimbleTime.LocalRenderTime : NimbleTime.RenderTime);
        }

        /// <summary>Sets the transform for <paramref name="renderTimeMs"/>.</summary>
        public void Apply(double renderTimeMs)
        {
            Show(SpawnTimeMs <= 0 || renderTimeMs >= SpawnTimeMs);
            if (count == 0) return;
            var newest = At(count - 1);
            if (renderTimeMs >= newest.TimeMs)
            {
                Extrapolate(newest, renderTimeMs);
                return;
            }
            var oldest = At(0);
            if (renderTimeMs <= oldest.TimeMs)
            {
                Set(oldest.Position, oldest.Rotation);
                return;
            }
            int i = count - 2;
            while (i > 0 && At(i).TimeMs > renderTimeMs) i--;
            var a = At(i);
            var b = At(i + 1);
            if (Jump(a, b))
            {
                var end = renderTimeMs < b.TimeMs ? a : b;
                Set(end.Position, end.Rotation);
                return;
            }
            double span = b.TimeMs - a.TimeMs;
            float u = (float)((renderTimeMs - a.TimeMs) / span);
            Vector3 position;
            if (a.HasVelocity && b.HasVelocity)
            {
                // Cubic Hermite with the samples' velocities (units/s) over the span in seconds.
                float dt = (float)(span / 1000.0), u2 = u * u, u3 = u2 * u;
                position = (2 * u3 - 3 * u2 + 1) * a.Position + (u3 - 2 * u2 + u) * dt * a.Velocity
                    + (-2 * u3 + 3 * u2) * b.Position + (u3 - u2) * dt * b.Velocity;
            }
            else position = Vector3.LerpUnclamped(a.Position, b.Position, u);
            Set(position, Quaternion.Slerp(a.Rotation, b.Rotation, u));
        }

        void Extrapolate(Sample newest, double renderTimeMs)
        {
            double ahead = Math.Min(renderTimeMs - newest.TimeMs, Math.Max(0, ExtrapolateMs));
            Vector3 velocity = Vector3.zero;
            if (newest.HasVelocity) velocity = newest.Velocity;
            else if (count >= 2)
            {
                var previous = At(count - 2);
                if (!Jump(previous, newest) && newest.TimeMs > previous.TimeMs)
                    velocity = (newest.Position - previous.Position) / (float)((newest.TimeMs - previous.TimeMs) / 1000.0);
            }
            Set(newest.Position + velocity * (float)(ahead / 1000.0), newest.Rotation);
        }

        bool Jump(Sample a, Sample b) => TeleportDistance > 0 && (b.Position - a.Position).sqrMagnitude > TeleportDistance * TeleportDistance;

        void Set(Vector3 position, Quaternion rotation) => transform.SetPositionAndRotation(position, rotation);

        void Show(bool shown)
        {
            if (shown == Shown && renderers != null) return;
            Shown = shown;
            renderers = GetComponentsInChildren<Renderer>(true);
            foreach (var r in renderers) r.enabled = shown;
        }
    }
}
