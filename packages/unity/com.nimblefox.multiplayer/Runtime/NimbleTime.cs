using System;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// The room's clock for the game: the core's <see cref="NimbleTimeSync"/> on the transport's clock,
    /// fed by the room's pings (MpPump's, or 1.x NimbleRoom's). <see cref="RenderTime"/> is what a snapshot-mode
    /// <see cref="NetTransform"/> draws at, <see cref="LocalRenderTime"/> what an owned-mode one draws at.
    /// </summary>
    public static class NimbleTime
    {
        static NimbleTimeSync sync;
        static Func<double> localClock;

        /// <summary>True once a room connection has started the clock.</summary>
        public static bool IsRunning => sync != null;

        public static NimbleTimeSync Sync => sync;

        /// <summary>The server's time now, in ms.</summary>
        public static double ServerNow => sync?.ServerNow ?? 0;

        /// <summary>The server time to draw remote entities at: <see cref="ServerNow"/> less the interpolation delay.</summary>
        public static double RenderTime => sync?.RenderTime ?? 0;

        /// <summary>The transport's clock now (<see cref="ITransport.NowMs"/>, the clock the sync runs on), in ms.</summary>
        public static double LocalNow => localClock?.Invoke() ?? 0;

        /// <summary>
        /// The local time to draw samples stamped with their receive time at: <see cref="LocalNow"/> less the
        /// interpolation delay. Never the server's time.
        /// </summary>
        public static double LocalRenderTime => sync == null ? 0 : LocalNow - sync.InterpolationDelayMs;

        public static double RttMs => sync?.RttMs ?? 0;

        internal static void Start(Func<double> localClockMs)
        {
            localClock = localClockMs;
            if (sync == null) sync = new NimbleTimeSync(localClockMs);
            sync.Start();
        }

        internal static void Stop()
        {
            sync = null;
            localClock = null;
        }
    }
}
