using System;
using System.Text;
using UnityEngine;
using UnityEngine.Scripting;

// Kept in every build, though a game refers only to the core's Mp and Room: without it Unity's linker drops this
// assembly, MpPump.Boot with it, and online play is never available in a WebGL build (e2e, 4 Dec 2026).
[assembly: AlwaysLinkAssembly]

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// The core's <see cref="Mp"/> port over a transport: control messages go up as the transport's
    /// text, and the clipboard and <c>nimble-loaded</c> are the <c>.jslib</c>'s in WebGL. Elsewhere there is no page:
    /// nothing is copied here (the page's copy is asked for) and nothing is told.
    /// </summary>
    public sealed class TransportMpPort : IMpPort
    {
        readonly ITransport transport;

        public TransportMpPort(ITransport transport)
        {
            this.transport = transport ?? throw new ArgumentNullException(nameof(transport));
        }

        public bool PostText(string json)
        {
            var utf8 = Encoding.UTF8.GetBytes(json);
            return transport.SendText(utf8, 0, utf8.Length);
        }

        public int TryCopy(string text) => WebGLTransport.Copy(text);

        public int CopyState(int id) => WebGLTransport.CopyState(id);

        public void PostLoaded() => WebGLTransport.Loaded();

        public double NowMs => transport.NowMs;
    }

    /// <summary>
    /// Runs SDK 2.0 (<see cref="Mp"/>, <see cref="Room"/>) on the network pump: each control message the pump drains
    /// goes to <see cref="Mp.Receive"/>, and <see cref="Mp.Tick"/> runs after every pump, so answers and events come on
    /// the main thread before the game's <c>Update</c>. In a WebGL build it starts by itself on the page's port before
    /// the first scene loads; elsewhere online play isn't available (<see cref="Mp.InitAsync"/> says
    /// "unsupported-host") unless a test or tool calls <see cref="Start"/>. It also keeps <see cref="NimbleTime"/>
    /// running in a room (its pings and pongs) for <see cref="NetTransform"/>.
    /// </summary>
    [Preserve]
    public static class MpPump
    {
        static ITransport transport;
        static TransportMpPort port;
        static NimbleNetPump pump;
        static bool timeStarted;

#if UNITY_WEBGL && !UNITY_EDITOR
        [Preserve, RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.BeforeSceneLoad)]
        static void Boot()
        {
            try
            {
                Start(new BridgeTransport());
            }
            catch (InvalidOperationException)
            {
                // Not in a page of ours (no __nfRoom): Mp stays unavailable.
            }
        }
#endif

        /// <summary>The transport Mp runs on, or null.</summary>
        public static ITransport Transport => transport;

        /// <summary>Runs Mp on <paramref name="t"/>, pumped by <see cref="NimbleNetPump.Instance"/>; Mp forgets what it knew.</summary>
        public static void Start(ITransport t)
        {
            Stop();
            transport = t ?? throw new ArgumentNullException(nameof(t));
            pump = NimbleNetPump.Instance;
            pump.Transport = t;
            pump.OnText += Read;
            pump.OnPumped += Tick;
            Mp.OnWarning += Warn;
            Room.OnReady += StartTime;
            Room.OnClosed += StopTime;
            port = new TransportMpPort(t);
            Mp.Attach(port);
        }

        /// <summary>Detaches Mp and leaves the pump and transport to whoever else uses them.</summary>
        public static void Stop()
        {
            if (pump != null)
            {
                pump.OnText -= Read;
                pump.OnPumped -= Tick;
                if (pump.Transport == transport) pump.Transport = null;
            }
            Mp.OnWarning -= Warn;
            Room.OnReady -= StartTime;
            Room.OnClosed -= StopTime;
            if (transport != null) Mp.Detach();
            StopTime(null);
            transport = null;
            port = null;
            pump = null;
        }

        static void Read(ReadOnlySpan<byte> utf8)
        {
            var json = Encoding.UTF8.GetString(utf8);
            if (timeStarted && NimbleTime.Sync != null && json.Contains("\"nf:room:pong\"")) Pong(json);
            Mp.Receive(json);
        }

        static void Pong(string json)
        {
            if (NetJson.TryParse(json, out var value) && value is System.Collections.Generic.IDictionary<string, object> msg
                && msg.TryGetValue("type", out var type) && type as string == "nf:room:pong"
                && msg.TryGetValue("t", out var t) && t is double sent && msg.TryGetValue("serverTime", out var st) && st is double server)
                NimbleTime.Sync.OnPong(sent, server);
        }

        static void Tick()
        {
            Mp.Tick();
            if (timeStarted && Room.Info != null && NimbleTime.Sync != null && NimbleTime.Sync.TryTakePing(out double t))
                port.PostText("{\"type\":\"nf:room:ping\",\"protocol\":1,\"t\":" + t.ToString("R", System.Globalization.CultureInfo.InvariantCulture) + "}");
        }

        // Only in a room Mp seated this player in: a 1.x game's NimbleRoom runs the clock in its own rooms.
        static void StartTime(RoomInfo info)
        {
            if (transport == null || Room.Code == null) return;
            var t = transport;
            NimbleTime.Start(() => t.NowMs);
            timeStarted = true;
        }

        static void StopTime(string reason)
        {
            if (!timeStarted) return;
            timeStarted = false;
            NimbleTime.Stop();
        }

        static void Warn(string text) => Debug.LogWarning(text);
    }
}
