using System;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// The server clock as seen by a client, with the algorithm fixed so tests can check it: a burst of 5
    /// pings at connect, then one every 2 s; the offset of the minimum-RTT sample of the last 10; corrections slew at
    /// ≤ 5 ms per second, and a change of more than 250 ms is applied at once with <see cref="OnTimeJump"/>.
    /// Times are milliseconds. The Unity layer's static <c>NimbleTime</c> forwards to one instance.
    /// </summary>
    public sealed class NimbleTimeSync
    {
        public const int BurstPings = 5;
        public const double BurstSpacingMs = 100;
        public const double PingIntervalMs = 2000;
        public const int SampleWindow = 10;
        public const double MaxSlewMsPerSecond = 5;
        public const double JumpThresholdMs = 250;

        readonly Func<double> clock;
        readonly (double rtt, double offset)[] samples = new (double, double)[SampleWindow];
        int sampleCount, nextSample;

        bool started;
        int burstLeft;
        double startedAt, nextPingAt;

        double offset, targetOffset, slewedAt;

        /// <param name="localClockMs">A monotonic local clock; it is read whenever a value is asked for.</param>
        public NimbleTimeSync(Func<double> localClockMs)
        {
            clock = localClockMs ?? throw new ArgumentNullException(nameof(localClockMs));
        }

        /// <summary>Raised with the change in ms when the offset is moved at once (by more than 250 ms).</summary>
        public event Action<double> OnTimeJump;

        public bool IsSynced { get; private set; }
        public double RttMs { get; private set; }
        public double JitterMs { get; private set; }

        /// <summary>The interval between the server's snapshots (default 50 ms, 20 Hz).</summary>
        public double SnapshotIntervalMs { get; set; } = 50;

        /// <summary>2 snapshot intervals + 2 × jitter, clamped to 50–250 ms.</summary>
        public double InterpolationDelayMs => Math.Min(250, Math.Max(50, 2 * SnapshotIntervalMs + 2 * JitterMs));

        public double ServerNow => ToServer(clock());

        /// <summary>The time remote objects are drawn at.</summary>
        public double RenderTime => ServerNow - InterpolationDelayMs;

        public double ToServer(double localMs) => localMs + CurrentOffset();
        public double ToLocal(double serverMs) => serverMs - CurrentOffset();

        /// <summary>
        /// Called on every connect: starts the ping schedule. A reconnect (maybe to another host) forgets the previous
        /// connection's samples and RTT, but keeps the offset, so the first new sample slews or jumps from it.
        /// </summary>
        public void Start()
        {
            sampleCount = nextSample = 0;
            RttMs = JitterMs = 0;
            started = true;
            startedAt = nextPingAt = clock();
            burstLeft = BurstPings;
        }

        /// <summary>True when a ping is due; <paramref name="t"/> is its local send time, sent as <c>nf:room:ping.t</c>.</summary>
        public bool TryTakePing(out double t)
        {
            t = 0;
            if (!started) return false;
            double now = clock();
            if (now < nextPingAt) return false;
            t = now;
            if (burstLeft > 0)
            {
                burstLeft--;
                nextPingAt = burstLeft > 0 ? startedAt + (BurstPings - burstLeft) * BurstSpacingMs : now + PingIntervalMs;
            }
            else
            {
                nextPingAt += PingIntervalMs;
                if (nextPingAt <= now) nextPingAt = now + PingIntervalMs; // after a pause, no catch-up run of pings
            }
            return true;
        }

        /// <summary>A pong: the ping's echoed local time <paramref name="t"/> and the server's time when it answered.</summary>
        public void OnPong(double t, double serverTime)
        {
            double now = clock();
            double rtt = now - t;
            if (rtt < 0 || double.IsNaN(rtt) || double.IsNaN(serverTime) || double.IsInfinity(serverTime)) return;

            if (sampleCount == 0)
            {
                RttMs = rtt;
                JitterMs = 0;
            }
            else
            {
                // RFC 6298's smoothing (α = 1/8, β = 1/4), started at zero jitter.
                JitterMs += (Math.Abs(RttMs - rtt) - JitterMs) / 4;
                RttMs += (rtt - RttMs) / 8;
            }
            samples[nextSample] = (rtt, serverTime + rtt / 2 - now);
            nextSample = (nextSample + 1) % SampleWindow;
            sampleCount = Math.Min(sampleCount + 1, SampleWindow);

            var best = samples[0];
            for (int k = 1; k < sampleCount; k++) if (samples[k].rtt < best.rtt) best = samples[k];

            Slew(now);
            targetOffset = best.offset;
            if (!IsSynced)
            {
                offset = targetOffset;
                IsSynced = true;
            }
            else if (Math.Abs(targetOffset - offset) > JumpThresholdMs)
            {
                double change = targetOffset - offset;
                offset = targetOffset;
                OnTimeJump?.Invoke(change);
            }
        }

        double CurrentOffset()
        {
            Slew(clock());
            return offset;
        }

        /// <summary>Moves the applied offset towards the target by at most 5 ms per second elapsed.</summary>
        void Slew(double now)
        {
            double elapsed = now - slewedAt;
            slewedAt = now;
            if (elapsed <= 0 || offset == targetOffset) return;
            double step = MaxSlewMsPerSecond * elapsed / 1000;
            double gap = targetOffset - offset;
            offset = Math.Abs(gap) <= step ? targetOffset : offset + Math.Sign(gap) * step;
        }
    }
}
