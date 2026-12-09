using System;
using Stopwatch = System.Diagnostics.Stopwatch;
using UnityEngine;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// A down frame as the pump hands it out, over the pump's own buffer: valid only during the
    /// <see cref="NimbleNetPump.OnFrame"/> call. Copy <see cref="Payload"/> to keep it.
    /// </summary>
    public readonly ref struct NetFrameView
    {
        public int Kind { get; }
        public bool Reliable { get; }
        public bool LatestWins { get; }
        public bool Compressed { get; }
        public bool Json { get; }
        public int Channel { get; }
        public uint Seq { get; }

        /// <summary>The sender's slot; 0xFFFF is the server.</summary>
        public int From { get; }

        public ReadOnlySpan<byte> Payload { get; }

        /// <summary>The whole encoded frame, header included.</summary>
        public ReadOnlySpan<byte> Bytes { get; }

        internal NetFrameView(ReadOnlySpan<byte> frame)
        {
            Bytes = frame;
            Kind = frame[0];
            int flags = frame[1];
            Reliable = (flags & 1) != 0;
            LatestWins = (flags & 2) != 0;
            Compressed = (flags & 4) != 0;
            Json = (flags & 8) != 0;
            Channel = frame[2] | frame[3] << 8;
            Seq = (uint)(frame[4] | frame[5] << 8 | frame[6] << 16 | frame[7] << 24);
            From = frame[8] | frame[9] << 8;
            Payload = frame.Slice(DownHeaderBytes);
        }

        internal const int DownHeaderBytes = 10;
    }

    public delegate void NetFrameHandler(NetFrameView frame);

    public delegate void NetTextHandler(ReadOnlySpan<byte> utf8Json);

    /// <summary>
    /// The network pump: before the game's own <c>Update</c> (execution order −1000) it drains the
    /// transport until it is empty or <see cref="DrainBudgetMs"/> have passed, and only then dispatches what it drained,
    /// in arrival order, so no handler runs in the middle of a drain or of the game's frame. Delivery is pulled from
    /// the transport (no <c>SendMessage</c>, no callbacks from JS) and, in steady state, allocates nothing: frames are
    /// copied into a buffer that grows to the largest batch and are handed out as <see cref="NetFrameView"/>s over it
    ///.
    /// </summary>
    [DefaultExecutionOrder(-1000)]
    public sealed class NimbleNetPump : MonoBehaviour
    {
        public const double DrainBudgetMs = 4;

        /// <summary>This pump's time budget for one drain (<see cref="DrainBudgetMs"/>); 0 drains one message per pump.</summary>
        internal double drainBudgetMs = DrainBudgetMs;

        static NimbleNetPump instance;

        /// <summary>The one pump, created on first use (kept across scene loads when playing).</summary>
        public static NimbleNetPump Instance
        {
            get
            {
                if (instance == null)
                {
                    var go = new GameObject("NimbleNetPump");
                    instance = go.AddComponent<NimbleNetPump>();
                    if (Application.isPlaying) DontDestroyOnLoad(go);
                }
                return instance;
            }
        }

        public ITransport Transport { get; set; }

        /// <summary>A down frame, valid only during the call.</summary>
        public event NetFrameHandler OnFrame;

        /// <summary>A control message (the UTF-8 of its JSON object), valid only during the call.</summary>
        public event NetTextHandler OnText;

        /// <summary>Raised on the pump after the transport's visibility changed: true when it went hidden.</summary>
        public event Action<bool> OnPaused;

        /// <summary>The transport's queue overflowed while hidden and dropped what it held: get the current state again.</summary>
        public event Action OnResync;

        /// <summary>Raised at the end of each <see cref="Pump"/>, after dispatching (the facades send acks and pings here).</summary>
        public event Action OnPumped;

        /// <summary>Frames shorter than a down header, dropped.</summary>
        public int Dropped { get; private set; }

        // What one pump drained: the bytes back to back, and (kind, offset, length) per message, in arrival order.
        struct Drained
        {
            public NetInbound Kind;
            public int Offset, Length;
        }

        byte[] poll = new byte[2048];
        byte[] arena = new byte[16384];
        Drained[] drained = new Drained[64];
        bool paused;

        void Update() => Pump();

        /// <summary>What <c>Update</c> does: drain for at most <see cref="DrainBudgetMs"/>, then dispatch.</summary>
        public void Pump()
        {
            var transport = Transport;
            if (transport == null) return;

            bool hidden = !transport.Visible;
            if (hidden != paused)
            {
                paused = hidden;
                Raise(OnPaused, hidden);
            }

            long start = Stopwatch.GetTimestamp();
            long budget = (long)(drainBudgetMs * Stopwatch.Frequency / 1000.0);
            int n = 0, used = 0;
            while (true)
            {
                int length = transport.Poll(poll, out var kind);
                if (length < 0)
                {
                    poll = new byte[Math.Max(-length, poll.Length * 2)];
                    continue;
                }
                if (kind == NetInbound.None) break;
                if (n == drained.Length) Array.Resize(ref drained, n * 2);
                if (used + length > arena.Length) Array.Resize(ref arena, Math.Max(used + length, arena.Length * 2));
                Buffer.BlockCopy(poll, 0, arena, used, length);
                drained[n++] = new Drained { Kind = kind, Offset = used, Length = length };
                used += length;
                if (Stopwatch.GetTimestamp() - start >= budget) break;
            }

            for (int i = 0; i < n; i++)
            {
                var d = drained[i];
                try
                {
                    switch (d.Kind)
                    {
                        case NetInbound.Frame:
                            if (d.Length < NetFrameView.DownHeaderBytes)
                            {
                                Dropped++;
                                break;
                            }
                            OnFrame?.Invoke(new NetFrameView(new ReadOnlySpan<byte>(arena, d.Offset, d.Length)));
                            break;
                        case NetInbound.Text:
                            OnText?.Invoke(new ReadOnlySpan<byte>(arena, d.Offset, d.Length));
                            break;
                        case NetInbound.Resync:
                            OnResync?.Invoke();
                            break;
                    }
                }
                catch (Exception e)
                {
                    Debug.LogException(e); // one handler's exception doesn't lose the rest of the batch
                }
            }
            try
            {
                OnPumped?.Invoke();
            }
            catch (Exception e)
            {
                Debug.LogException(e);
            }
        }

        static void Raise(Action<bool> handler, bool value)
        {
            try
            {
                handler?.Invoke(value);
            }
            catch (Exception e)
            {
                Debug.LogException(e);
            }
        }

        void OnDestroy()
        {
            if (instance == this) instance = null;
        }
    }
}
