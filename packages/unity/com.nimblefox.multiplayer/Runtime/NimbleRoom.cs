using System;
using System.Collections.Generic;
using System.Text;

namespace NimbleFox.Multiplayer
{
    /// <summary>A player in the room (PI's PlayerCard).</summary>
    public sealed class NetPlayer
    {
        public string Pid { get; internal set; }
        public int Slot { get; internal set; }
        public string Name { get; internal set; }
        public int Color { get; internal set; }
        public bool You { get; internal set; }
        public bool Guest { get; internal set; }
        public bool Spectator { get; internal set; }
    }

    /// <summary>
    /// SDK 1.x's room for the game, on the pump: it reads the control messages the transport
    /// delivers and writes the game's. The handshake (<c>nf:room:init</c> with the hello's nonce) is the transport's;
    /// after the welcome the game asks for the site's lobby or Quick play (1.x shims), and the page
    /// opens the room over its port. Frames the game sends get their reliable <c>seq</c> per channel here, from 1 on
    /// each joined connection. After the pump's resync (a hidden tab's queue overflowed and dropped what it held,
    /// control messages too) it asks for the room as it is now (<c>nf:room:resync</c>); the <c>joined</c> answering it
    /// refreshes the same connection. It stays one minor version: SDK 2.0's games use <see cref="Mp"/> and
    /// <see cref="Room"/>, which draw nothing of the site's.
    /// Upgrade note: a build on this 2.0 package says <c>unity/2.0.0</c> to the page even while the game
    /// still uses NimbleRoom, so a reload while seated gets 2.x's behaviour: the seat is held 10 s and nothing rejoins by
    /// itself; the game is back in its room only if its start-up calls <see cref="Lobby"/> again (the page turns that
    /// into taking the seat back). <see cref="Stop"/> leaves the page's port open for Mp.
    /// </summary>
    [Obsolete("NimbleRoom is SDK 1.x's site lobby; use Mp (InitAsync, CreateRoomAsync, JoinRoomAsync, QuickPlayAsync) and Room (SDK 2.0). It goes in the next minor version.")]
    public static class NimbleRoom
    {
        const int Protocol = 1;

        static ITransport transport;
        static NimbleNetPump pump;
        static readonly List<NetPlayer> players = new List<NetPlayer>();
        static readonly Dictionary<int, uint> upSeq = new Dictionary<int, uint>();
        static byte[] frame = new byte[1024];
        static readonly StringBuilder text = new StringBuilder();
        static string resyncRequest; // the resync waiting for its answer
        static double resyncRetryAt = -1;

        /// <summary>"bridge" once welcomed (the page's port carries the room).</summary>
        public static string Transport { get; private set; }

        public static bool Welcomed { get; private set; }
        public static bool InRoom { get; private set; }
        public static string MyPid { get; private set; }
        public static int Seat { get; private set; } = -1;
        public static string RoomId { get; private set; }
        public static string Mode { get; private set; }
        public static string Status { get; private set; } = "idle";

        /// <summary>Everyone in the room, the local player included (<see cref="NetPlayer.You"/>).</summary>
        public static IReadOnlyList<NetPlayer> Players => players;

        public static event Action OnWelcome;
        /// <summary>
        /// Joined (again): <see cref="Players"/>, <see cref="Seat"/> and the room are known. A resync's refresh raises it
        /// only when it is the first sight of the room (not in one when it came); in a room the refresh raises
        /// <see cref="OnPlayerLeft"/>/<see cref="OnPlayerJoined"/> for what changed instead.
        /// </summary>
        public static event Action OnReady;
        public static event Action<string> OnStatus;
        public static event Action<NetPlayer> OnPlayerJoined;
        /// <summary>A player left, with the reason; null for a leave learned from a resync's refresh (its message was dropped).</summary>
        public static event Action<NetPlayer, string> OnPlayerLeft;
        /// <summary>An <c>nf:room:message</c>: from (a pid or "server"), the event and its data (a <see cref="NetJson"/> value).</summary>
        public static event Action<string, string, object> OnMessage;
        /// <summary>
        /// An <c>nf:room:state</c> of scope <c>player</c>: the player and the patch. A resync's refresh raises it once per
        /// pid in its <c>states</c>, with that player's whole state.
        /// </summary>
        public static event Action<string, IDictionary<string, object>> OnPlayerState;
        /// <summary>Any control message, parsed, after this class has read it.</summary>
        public static event Action<IDictionary<string, object>> OnControl;
        public static event Action<string> OnLeft;
        /// <summary>An <c>nf:room:error</c>: the code and the request id it answers (or null).</summary>
        public static event Action<string, string> OnError;

        /// <summary>Starts the room on <paramref name="t"/>, pumped by <see cref="NimbleNetPump.Instance"/>.</summary>
        public static void Start(ITransport t)
        {
            Stop();
            transport = t;
            pump = NimbleNetPump.Instance;
            pump.Transport = t;
            pump.OnText += Read;
            pump.OnPumped += Tick;
            pump.OnResync += Resync;
        }

        public static void Stop()
        {
            if (pump != null)
            {
                pump.OnText -= Read;
                pump.OnPumped -= Tick;
                pump.OnResync -= Resync;
            }
            // the WebGL port is one, shared with Mp (MpPump): only a transport nobody else runs on is shut.
            if (transport != null && transport != MpPump.Transport) transport.Shutdown();
            transport = null;
            pump = null;
            players.Clear();
            upSeq.Clear();
            Welcomed = InRoom = false;
            resyncRequest = null;
            resyncRetryAt = -1;
            Transport = MyPid = RoomId = null;
            Seat = -1;
            Status = "idle";
            NimbleTime.Stop();
        }

        public static NetPlayer PlayerByPid(string pid)
        {
            foreach (var p in players) if (p.Pid == pid) return p;
            return null;
        }

        public static NetPlayer PlayerBySlot(int slot)
        {
            foreach (var p in players) if (p.Slot == slot) return p;
            return null;
        }

        // ---- what the game says ----

        /// <summary>Opens the platform's lobby (Quick play, create, join) for <paramref name="mode"/>.</summary>
        public static bool Lobby(string mode = null, string view = null) =>
            SendControl("nf:room:lobby", "mode", mode, "view", view);

        public static bool QuickPlay(string mode) => SendControl("nf:room:quickplay", "mode", mode);

        public static bool Leave() => SendControl("nf:room:leave");

        /// <summary>An event to the other players (or <paramref name="to"/>), as <c>nf:room:send</c>.</summary>
        public static bool Send(string eventName, object data, IList<string> to = null) =>
            SendControl("nf:room:send", "event", eventName, "data", data ?? NullData, "to", to);

        /// <summary>The local player's own state (<c>nf:room:state</c>, scope <c>mine</c>).</summary>
        public static bool SetMine(IDictionary<string, object> patch) =>
            SendControl("nf:room:state", "scope", "mine", "patch", patch);

        static readonly object NullData = new NullJson();

        sealed class NullJson { }

        /// <summary>
        /// Sends one up frame: a reliable frame gets the channel's next <c>seq</c>. Channel 0 is reserved for
        /// acks. False when not in a room or when the transport can't send now.
        /// </summary>
        public static bool SendFrame(int kind, int channel, bool reliable, bool latestWins, byte[] payload, int offset, int count)
        {
            if (transport == null || !InRoom) return false;
            uint seq = 0;
            if (reliable)
            {
                upSeq.TryGetValue(channel, out seq);
                seq++;
            }
            int length = 8 + count;
            if (frame.Length < length) frame = new byte[Math.Max(length, frame.Length * 2)];
            frame[0] = (byte)kind;
            frame[1] = (byte)((reliable ? 1 : 0) | (latestWins ? 2 : 0));
            frame[2] = (byte)channel;
            frame[3] = (byte)(channel >> 8);
            frame[4] = (byte)seq;
            frame[5] = (byte)(seq >> 8);
            frame[6] = (byte)(seq >> 16);
            frame[7] = (byte)(seq >> 24);
            Buffer.BlockCopy(payload, offset, frame, 8, count);
            if (!transport.Send(frame, 0, length)) return false;
            if (reliable) upSeq[channel] = seq;
            return true;
        }

        /// <summary>Sends a control message <c>{type, protocol, name: value, …}</c>; null values are left out.</summary>
        public static bool SendControl(string type, params object[] fields)
        {
            if (transport == null) return false;
            text.Clear();
            text.Append("{\"type\":");
            NetJson.WriteString(text, type);
            text.Append(",\"protocol\":").Append(Protocol);
            for (int i = 0; i + 1 < fields.Length; i += 2)
            {
                if (fields[i + 1] == null) continue;
                text.Append(',');
                NetJson.WriteString(text, (string)fields[i]);
                text.Append(':');
                if (fields[i + 1] is NullJson) text.Append("null");
                else NetJson.Write(text, fields[i + 1]);
            }
            text.Append('}');
            var utf8 = Encoding.UTF8.GetBytes(text.ToString());
            return transport.SendText(utf8, 0, utf8.Length);
        }

        // ---- what the room says ----

        static void Read(ReadOnlySpan<byte> utf8)
        {
            if (!NetJson.TryParse(utf8.ToArray(), out var value) || !(value is IDictionary<string, object> msg)) return;
            string type = Str(msg, "type");
            switch (type)
            {
                case "nf:room:welcome":
                    Welcomed = true;
                    Transport = Str(msg, "transport") ?? "bridge";
                    if (msg.TryGetValue("you", out var you) && you is IDictionary<string, object> card) MyPid = Str(card, "pid");
                    OnWelcome?.Invoke();
                    break;
                case "nf:room:status":
                    Status = Str(msg, "state") ?? Status;
                    OnStatus?.Invoke(Status);
                    break;
                case "nf:room:joined":
                    Joined(msg);
                    break;
                case "nf:room:player":
                    Player(msg);
                    break;
                case "nf:room:message":
                    OnMessage?.Invoke(Str(msg, "from"), Str(msg, "event"), msg.TryGetValue("data", out var data) ? data : null);
                    break;
                case "nf:room:state":
                    if (Str(msg, "scope") == "player" && msg.TryGetValue("patch", out var patch) && patch is IDictionary<string, object> p)
                        OnPlayerState?.Invoke(Str(msg, "pid"), p);
                    break;
                case "nf:room:pong":
                    if (NimbleTime.Sync != null && msg.TryGetValue("t", out var t) && t is double sent && msg.TryGetValue("serverTime", out var st) && st is double server)
                        NimbleTime.Sync.OnPong(sent, server);
                    break;
                case "nf:room:left":
                    InRoom = false;
                    resyncRequest = null;
                    resyncRetryAt = -1;
                    OnLeft?.Invoke(Str(msg, "reason"));
                    break;
                case "nf:room:error":
                    // The resync waiting for its answer was refused for now: ask again once retryAfterMs has passed.
                    if (resyncRequest != null && Str(msg, "requestId") == resyncRequest && Str(msg, "code") == "RATE_LIMITED")
                        resyncRetryAt = transport.NowMs + (msg.TryGetValue("retryAfterMs", out var after) && after is double ms && ms >= 0 ? ms : 1000);
                    OnError?.Invoke(Str(msg, "code"), Str(msg, "requestId"));
                    break;
            }
            OnControl?.Invoke(msg);
        }

        static void Joined(IDictionary<string, object> msg)
        {
            // Only the answer to nf:room:resync carries a request id: the same connection, so the up seqs go on and the
            // roster's changes since are raised. A new connection's joined restarts the seqs at 1.
            bool refresh = Str(msg, "requestId") != null;
            bool firstSight = refresh && !InRoom; // the overflow dropped the connection's own joined
            var before = refresh ? new List<NetPlayer>(players) : null;
            InRoom = true;
            resyncRequest = null;
            resyncRetryAt = -1;
            if (!refresh) upSeq.Clear();
            players.Clear();
            if (msg.TryGetValue("room", out var room) && room is IDictionary<string, object> r)
            {
                RoomId = Str(r, "id");
                Mode = Str(r, "mode");
            }
            if (msg.TryGetValue("you", out var you) && you is IDictionary<string, object> y)
            {
                MyPid = Str(y, "pid") ?? MyPid;
                if (y.TryGetValue("seat", out var seat) && seat is double s) Seat = (int)s;
            }
            if (msg.TryGetValue("players", out var list) && list is IList<object> cards)
                foreach (var c in cards)
                    if (c is IDictionary<string, object> card) players.Add(Card(card));
            if (refresh)
            {
                if (!NimbleTime.IsRunning) NimbleTime.Start(() => transport.NowMs);
                if (!firstSight)
                {
                    foreach (var p in before)
                        if (PlayerByPid(p.Pid) == null) OnPlayerLeft?.Invoke(p, null); // why it left was in the dropped message
                    foreach (var p in players)
                        if (!before.Exists(b => b.Pid == p.Pid)) OnPlayerJoined?.Invoke(p);
                }
                if (msg.TryGetValue("states", out var states) && states is IDictionary<string, object> byPid)
                    foreach (var kv in byPid)
                        if (kv.Value is IDictionary<string, object> state) OnPlayerState?.Invoke(kv.Key, state);
                if (firstSight) OnReady?.Invoke();
                return;
            }
            NimbleTime.Start(() => transport.NowMs);
            OnReady?.Invoke();
        }

        /// <summary>
        /// The pump's queue dropped what it held while hidden, control messages too: asks the platform for the room as it
        /// is now. It answers with a <c>joined</c> carrying the request id, or with the status and <c>left</c> when the
        /// room ended meanwhile.
        /// </summary>
        static void Resync()
        {
            resyncRequest = null;
            resyncRetryAt = -1;
            resyncRequest = NetRequestIds.New();
            if (!SendControl("nf:room:resync", "requestId", resyncRequest)) resyncRequest = null;
        }

        static void Player(IDictionary<string, object> msg)
        {
            if (!msg.TryGetValue("player", out var value) || !(value is IDictionary<string, object> card)) return;
            var player = Card(card);
            var known = PlayerByPid(player.Pid);
            switch (Str(msg, "event"))
            {
                case "join":
                    if (known != null) players.Remove(known);
                    players.Add(player);
                    OnPlayerJoined?.Invoke(player);
                    break;
                case "leave":
                    if (known != null) players.Remove(known);
                    OnPlayerLeft?.Invoke(player, Str(msg, "reason"));
                    break;
                default:
                    if (known != null) players[players.IndexOf(known)] = player;
                    break;
            }
        }

        static NetPlayer Card(IDictionary<string, object> c) => new NetPlayer
        {
            Pid = Str(c, "pid"),
            Slot = c.TryGetValue("slot", out var slot) && slot is double s ? (int)s : -1,
            Name = Str(c, "name"),
            Color = c.TryGetValue("color", out var color) && color is double k ? (int)k : 0,
            You = c.TryGetValue("you", out var you) && you is bool y && y,
            Guest = c.TryGetValue("guest", out var guest) && guest is bool g && g,
            Spectator = c.TryGetValue("spectator", out var spectator) && spectator is bool w && w,
        };

        static string Str(IDictionary<string, object> map, string key) => map.TryGetValue(key, out var v) ? v as string : null;

        static void Tick()
        {
            if (transport == null) return;
            if (resyncRetryAt >= 0 && transport.NowMs >= resyncRetryAt)
            {
                resyncRetryAt = -1;
                Resync();
            }
            if (InRoom && NimbleTime.Sync != null && NimbleTime.Sync.TryTakePing(out double t)) SendControl("nf:room:ping", "t", t);
        }
    }
}
