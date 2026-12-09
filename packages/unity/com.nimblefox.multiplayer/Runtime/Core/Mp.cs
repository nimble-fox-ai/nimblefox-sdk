using System;
using System.Collections.Generic;
using System.Runtime.ExceptionServices;
using System.Threading;
using System.Threading.Tasks;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// The bridge port as the SDK core sees it: the Unity layer's over the <c>.jslib</c>, or a
    /// test's. Nothing here keeps a thread: the core runs on the caller's (WebGL's main thread, through the pump).
    /// </summary>
    public interface IMpPort
    {
        /// <summary>Posts one control message (a JSON object) to the page; false when it can't now.</summary>
        bool PostText(string json);

        /// <summary>
        /// Starts a write of the frame's clipboard: 0 when the frame has no clipboard (the page then copies), else the
        /// write's id for <see cref="CopyState"/>. A browser may refuse the write later.
        /// </summary>
        int TryCopy(string text);

        /// <summary>A write's state: 0 still waiting, 1 written, -1 refused (or an id this port doesn't know).</summary>
        int CopyState(int id);

        /// <summary>Tells the page the game has shown its first screen (<c>nimble-loaded</c>).</summary>
        void PostLoaded();

        /// <summary>The port's clock in milliseconds.</summary>
        double NowMs { get; }
    }

    /// <summary>
    /// SDK 2.0: who is playing, and making, finding and joining rooms; the same API as the JS
    /// SDK's <c>mp</c>. Every call asks the page's host shell one <c>nf:mp:req</c> on the port and settles with its
    /// <c>nf:mp:res</c>; a call never throws: a refusal is a faulted Task with a <see cref="NimbleException"/>
    /// (BAD_REQUEST, without asking, for an argument that can't be right). Answers and events come inside
    /// <see cref="Receive"/>, and timers run in <see cref="Tick"/>, on the caller's thread; the Unity layer calls both
    /// from its pump. With no port attached (not in a page of ours, or the Editor), <see cref="InitAsync"/> gives
    /// available false at once.
    /// </summary>
    public static class Mp
    {
        public const string SdkVersion = "2.0.0";

        internal static MpCore C = new MpCore(null);

        internal static Action<MpPlayer> player;
        internal static Action<MpSession> available;
        internal static Action<string> warning;

        /// <summary>The player's identity changed (a sign-in, sign-out or account switch). A held seat keeps its old id until it ends.</summary>
        public static event Action<MpPlayer> OnPlayer { add => player += value; remove => player -= value; }

        /// <summary><see cref="InitAsync"/> was answered after its 3 s, so online play is available after all.</summary>
        public static event Action<MpSession> OnAvailable { add => available += value; remove => available -= value; }

        /// <summary>A call the SDK ignored, and why (the JS SDK's console warnings); the Unity layer logs it.</summary>
        public static event Action<string> OnWarning { add => warning += value; remove => warning -= value; }

        /// <summary>Runs the SDK on <paramref name="port"/>, forgetting everything it knew (any earlier port's too).</summary>
        public static void Attach(IMpPort port) => C = new MpCore(port);

        /// <summary>Forgets the port and everything else. Calls still pending never settle.</summary>
        public static void Detach() => C = new MpCore(null);

        /// <summary>One control message from the page (the JSON of its object). Rethrows a game handler's exception after the message is handled.</summary>
        public static void Receive(string json) => C.Receive(json);

        /// <summary>Runs what is due by the port's clock (init's 3 s, a request's 30 s TIMEOUT, retries, setMine's pacing).</summary>
        public static void Tick() => C.Tick();

        /// <summary>Who is playing, what the page was opened for, and whether online play is available here. Asks once.</summary>
        public static Task<MpSession> InitAsync() => C.Init();

        /// <summary>
        /// Tells the page the game has shown its first screen, so the page lets the player press it. InitAsync does it
        /// when it settles; call this earlier if the first screen is ready sooner. Once per load.
        /// </summary>
        public static void Loaded() => C.Loaded();

        /// <summary>Makes a room and seats this player in it as its host; <see cref="Room.OnReady"/> follows. Private unless Access is Public.</summary>
        public static Task<MpRoom> CreateRoomAsync(CreateRoom options) =>
            C.Seat("createRoom", options == null ? null : MpArgs.Of("mode", options.Mode, "access", Wire(options.Access), "maxPlayers", options.MaxPlayers, "meta", options.Meta));

        /// <summary>Joins the room of a code (4–6 letters and digits, either case); <see cref="Room.OnReady"/> follows.</summary>
        public static Task<MpRoom> JoinRoomAsync(string code) => C.Seat("joinRoom", MpArgs.Of("code", code));

        /// <summary>Watches the room of a code as a spectator (a stream's viewer); <see cref="Room.OnReady"/>
        /// follows. A spectator sees what players see and, where the mode takes actions, sends the host <see cref="Room.SendAction"/>.</summary>
        public static Task<MpRoom> WatchRoomAsync(string code) => C.Seat("watchRoom", MpArgs.Of("code", code));

        /// <summary>Open rooms of the game to join by code, not full first, then the fullest.</summary>
        public static Task<IReadOnlyList<RoomSummary>> ListRoomsAsync(ListRooms options = null) =>
            C.Call("listRooms", MpArgs.Of("mode", options?.Mode, "where", options?.Where, "limit", options?.Limit), false, v => MpCore.List(v, MpCore.RoomSummaryOf));

        /// <summary>Seats this player in an open room of the mode (matching <paramref name="where"/>), or opens one.</summary>
        public static Task<MpRoom> QuickPlayAsync(string mode, IDictionary<string, object> where = null) => C.Seat("quickPlay", MpArgs.Of("mode", mode, "where", where));

        /// <summary>The game's servers.</summary>
        public static Task<IReadOnlyList<ServerSummary>> ListServersAsync() => C.Call("listServers", MpArgs.Of(), false, v => MpCore.List(v, MpCore.ServerSummaryOf));

        /// <summary>Joins one of the game's servers by its id; <see cref="Room.OnReady"/> follows. A server still waking is asked once more by itself.</summary>
        public static Task<MpRoom> JoinServerAsync(string id) => C.Seat("joinServer", MpArgs.Of("id", id));

        /// <summary>This player no longer meets that player in rooms.</summary>
        public static Task BlockAsync(string pid) => C.Call<object>("block", MpArgs.Of("pid", pid), false, v => null);

        public static Task UnblockAsync(string pid) => C.Call<object>("unblock", MpArgs.Of("pid", pid), false, v => null);

        /// <summary>How many are playing the game (or a mode) now, and in how many rooms.</summary>
        public static Task<PlayerCount> CountAsync(string mode = null) => C.Call("count", MpArgs.Of("mode", mode), false, MpCore.PlayerCountOf);

        internal static string Wire(Enum value) => value == null ? null : MpArgs.Kebab(value);
    }

    /// <summary>The SDK's state on one port: the requests, timers, session and room. <see cref="Mp.Detach"/> drops it whole.</summary>
    internal sealed partial class MpCore
    {
        const double InitTimeoutMs = 3000, RequestTimeoutMs = 30000;

        readonly IMpPort port;
        /// <summary>Clipboard writes still waiting for the browser's answer, polled in <see cref="Tick"/>.</summary>
        readonly List<(int id, Action<bool> done)> copies = new List<(int, Action<bool>)>();
        bool welcomed;
        readonly List<Action> afterWelcome = new List<Action>();
        readonly string idPrefix = NetRequestIds.New().Substring(0, 8);
        long ids;

        sealed class Pending
        {
            public string Op;
            public Action<object> Ok;
            public Action<NimbleException> Fail;
            public Timer Timeout;
        }

        readonly Dictionary<string, Pending> pending = new Dictionary<string, Pending>();

        internal sealed class Timer
        {
            public double At;
            public long Seq;
            public Action Fn;
            public bool Cancelled;
        }

        readonly List<Timer> timers = new List<Timer>();
        long timerSeq;

        Task<MpSession> session;
        MpSession settled;
        bool loaded, seating;

        /// <summary>A game handler's exceptions while a message or tick is handled, rethrown after it.</summary>
        readonly List<ExceptionDispatchInfo> thrown = new List<ExceptionDispatchInfo>();

        public MpCore(IMpPort port)
        {
            this.port = port;
        }

        double Now => port?.NowMs ?? 0;

        // ---------- receiving ----------

        public void Receive(string json)
        {
            if (!NetJson.TryParse(json, out var value) || !(value is IDictionary<string, object> msg)) return;
            if (!(Get(msg, "protocol") is double protocol) || protocol != NetProtocol.ProtocolVersion) return;
            try
            {
                switch (Str(msg, "type"))
                {
                    case "nf:room:welcome":
                        OnWelcome(msg);
                        break;
                    case "nf:mp:res":
                        OnAnswer(msg);
                        break;
                    case "nf:mp:player":
                        OnPlayer(msg);
                        break;
                    default:
                        Apply(msg);
                        break;
                }
            }
            finally
            {
                Flush();
            }
        }

        public void Tick()
        {
            if (port == null) return;
            try
            {
                double now = Now;
                while (true)
                {
                    Timer due = null;
                    foreach (var t in timers)
                        if (!t.Cancelled && t.At <= now && (due == null || t.At < due.At || (t.At == due.At && t.Seq < due.Seq))) due = t;
                    if (due == null) break;
                    timers.Remove(due);
                    due.Cancelled = true;
                    Guard(due.Fn);
                }
                timers.RemoveAll(t => t.Cancelled);
                for (int i = 0; i < copies.Count; i++)
                {
                    var (id, done) = copies[i];
                    int state = port.CopyState(id);
                    if (state == 0) continue;
                    copies.RemoveAt(i--);
                    Guard(() => done(state > 0));
                }
            }
            finally
            {
                Flush();
            }
        }

        void OnWelcome(IDictionary<string, object> msg)
        {
            if (Get(msg, "limits") is IDictionary<string, object> limits)
            {
                if (Get(limits, "maxMessageBytes") is double bytes && bytes > 0) maxMessageBytes = (int)bytes;
                if (Get(limits, "maxMessagesPerSecond") is double rate && rate > 0) maxMessagesPerSecond = rate;
            }
            if (welcomed) return;
            welcomed = true;
            var waiting = afterWelcome.ToArray();
            afterWelcome.Clear();
            foreach (var fn in waiting) Guard(fn); // one call's failure never stops the ones after it
        }

        void AfterWelcome(Action fn)
        {
            if (welcomed) fn();
            else afterWelcome.Add(fn);
        }

        /// <summary>An <c>nf:mp:res</c>: settles its request, once. One that isn't a well-formed answer settles nothing.</summary>
        void OnAnswer(IDictionary<string, object> msg)
        {
            if (!(Get(msg, "id") is string id) || !pending.TryGetValue(id, out var p)) return;
            if (!(Get(msg, "ok") is bool ok)) return;
            NimbleException refusal = null;
            if (!ok && (refusal = Refusal(Get(msg, "error"))) == null) return;
            pending.Remove(id);
            if (p.Timeout != null) p.Timeout.Cancelled = true;
            if (ok) p.Ok(Get(msg, "value"));
            else p.Fail(refusal);
        }

        /// <summary>A refusal in an answer, as the protocol has it, or null when it isn't one.</summary>
        static NimbleException Refusal(object value)
        {
            if (!(value is IDictionary<string, object> e)) return null;
            if (!(Get(e, "code") is string code) || !Contains(NetErrors.Codes, code) || !(Get(e, "retryable") is bool)) return null;
            var message = Get(e, "message");
            var after = Get(e, "retryAfterMs");
            var allowed = Get(e, "allowed");
            var field = Get(e, "field");
            var reason = Get(e, "reason");
            if ((message != null && !(message is string)) || (field != null && !(field is string)) || (reason != null && !MpArgs.IsId(reason))) return null;
            if (after != null && !(after is double ms && ms >= 0 && ms == Math.Floor(ms))) return null;
            List<string> allow = null;
            if (allowed != null)
            {
                if (!(allowed is IList<object> list)) return null;
                allow = new List<string>();
                foreach (var a in list)
                {
                    if (!(a is string s)) return null;
                    allow.Add(s);
                }
            }
            return new NimbleException(code, (string)message, (double?)after, allow, (string)field, (string)reason);
        }

        static bool Contains(IReadOnlyList<string> list, string s)
        {
            foreach (var x in list)
                if (x == s) return true;
            return false;
        }

        /// <summary>The shell's <c>nf:mp:player</c>: the identity changed.</summary>
        void OnPlayer(IDictionary<string, object> msg)
        {
            if (!(Get(msg, "player") is IDictionary<string, object> card) || !MpArgs.IsPid(Get(card, "id"))) return;
            var copy = PlayerOf(card);
            if (settled != null && settled.Available)
            {
                settled = new MpSession
                {
                    Available = true, Reason = settled.Reason, Player = copy, Launch = settled.Launch, Host = settled.Host,
                    Capabilities = settled.Capabilities, Modes = settled.Modes, Sdk = settled.Sdk,
                };
                session = Task.FromResult(settled);
            }
            Raise(Mp.player, copy);
        }

        // ---------- calls ----------

        public Task<MpSession> Init()
        {
            if (session != null) return session;
            var tcs = new TaskCompletionSource<MpSession>();
            session = tcs.Task;
            bool done = false;
            Timer timer = null;
            void Settle(MpSession s)
            {
                if (done) return;
                done = true;
                if (timer != null) timer.Cancelled = true;
                settled = s;
                Loaded();
                tcs.TrySetResult(s);
            }
            if (port == null)
            {
                Settle(Unavailable("unsupported-host"));
                return session;
            }
            timer = Later(InitTimeoutMs, () => Settle(Unavailable("timeout")));
            AfterWelcome(() => Ask("init", MpArgs.Of(), false, value =>
            {
                var s = SessionOf(value);
                if (!done)
                {
                    Settle(s);
                    return;
                }
                // Late: the game hears it, and InitAsync gives it from now on.
                if (!s.Available || (settled != null && settled.Available)) return;
                settled = s;
                session = Task.FromResult(s);
                Raise(Mp.available, s);
            }, _ => Settle(Unavailable("service-down"))));
            return session;
        }

        public void Loaded()
        {
            if (loaded) return;
            loaded = true;
            port?.PostLoaded();
        }

        /// <summary>Online play available (and this player in a room, for the room's calls), else the reason.</summary>
        void Ready(bool inRoom, Action ok, Action<NimbleException> fail)
        {
            var init = Init();
            void Go(MpSession s)
            {
                if (Mp.C != this) return; // detached meanwhile
                if (!s.Available) fail(new NimbleException("MULTIPLAYER_OFF", "Online play isn't available here."));
                else if (inRoom && !this.inRoom) fail(new NimbleException("NOT_IN_ROOM", "Not in a room."));
                else ok();
            }
            if (init.IsCompleted) Go(init.Result);
            else init.ContinueWith(t => Go(t.Result), CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        }

        /// <summary>A checked call: BAD_REQUEST here, then MULTIPLAYER_OFF or NOT_IN_ROOM, then the shell's answer.</summary>
        public Task<T> Call<T>(string op, Dictionary<string, object> args, bool inRoom, Func<object, T> convert)
        {
            var tcs = new TaskCompletionSource<T>();
            if (args == null || !MpArgs.Check(op, args))
            {
                tcs.SetException(BadArgs(op));
                return tcs.Task;
            }
            Ready(inRoom, () => Ask(op, args, true, v => tcs.TrySetResult(convert(v)), e => tcs.TrySetException(e)), e => tcs.TrySetException(e));
            return tcs.Task;
        }

        /// <summary>The calls that seat this player in a room: one at a time.</summary>
        public Task<MpRoom> Seat(string op, Dictionary<string, object> args)
        {
            var tcs = new TaskCompletionSource<MpRoom>();
            if (args == null || !MpArgs.Check(op, args))
            {
                tcs.SetException(BadArgs(op));
                return tcs.Task;
            }
            if (seating)
            {
                tcs.SetException(new NimbleException("ALREADY_IN_ROOM", op + ": another room is already being joined"));
                return tcs.Task;
            }
            seating = true;
            void Seated(object value)
            {
                seating = false;
                var room = RoomOf(value);
                // /63: who hosts a server is the relay's to say, which the shell can't know at its ticket; so a
                // server's IsHost follows the room, as Room.IsHost does.
                if (op == "joinServer") room.FollowsRoom = true;
                mpRoom = room;
                freshSeat = true;
                tcs.TrySetResult(room);
            }
            void Failed(NimbleException e)
            {
                seating = false;
                tcs.TrySetException(e);
            }
            void Waking(NimbleException e)
            {
                // a server that is waking answers SERVER_ASLEEP_RETRY "waking"; it is asked once more after retryAfterMs.
                if (e.Code != "SERVER_ASLEEP_RETRY" || e.Reason != "waking")
                {
                    Failed(e);
                    return;
                }
                Later(e.RetryAfterMs ?? 0, () => Ready(false, () => Ask(op, args, true, Seated, Failed), Failed));
            }
            Ready(false, () => Ask(op, args, true, Seated, op == "joinServer" ? (Action<NimbleException>)Waking : Failed), Failed);
            return tcs.Task;
        }

        /// <summary>Asks the shell, unchecked for availability; no answer in 30 s is TIMEOUT (init waits as long as it takes).</summary>
        public void Ask(string op, Dictionary<string, object> args, bool timeout, Action<object> ok, Action<NimbleException> fail)
        {
            var id = NewId();
            var p = new Pending { Op = op, Ok = ok, Fail = fail };
            if (timeout)
                p.Timeout = Later(RequestTimeoutMs, () =>
                {
                    if (pending.Remove(id)) fail(new NimbleException("TIMEOUT", op + ": the page didn't answer"));
                });
            pending[id] = p;
            if (port.PostText(NetJson.Stringify(new Dictionary<string, object> { ["type"] = "nf:mp:req", ["protocol"] = NetProtocol.ProtocolVersion, ["id"] = id, ["op"] = op, ["args"] = args })))
                return;
            pending.Remove(id);
            if (p.Timeout != null) p.Timeout.Cancelled = true;
            fail(new NimbleException("NETWORK", op + ": the page can't be reached"));
        }

        static NimbleException BadArgs(string op) => new NimbleException("BAD_REQUEST", "mp " + op + ": an argument can't be right");

        internal string NewId() => idPrefix + "-" + ToBase36(++ids);

        static string ToBase36(long n)
        {
            const string digits = "0123456789abcdefghijklmnopqrstuvwxyz";
            var chars = new Stack<char>();
            do
            {
                chars.Push(digits[(int)(n % 36)]);
                n /= 36;
            }
            while (n > 0);
            return new string(chars.ToArray());
        }

        // ---------- timers and the game's handlers ----------

        internal Timer Later(double ms, Action fn)
        {
            var t = new Timer { At = Now + Math.Max(0, ms), Seq = ++timerSeq, Fn = fn };
            timers.Add(t);
            return t;
        }

        void Guard(Action fn)
        {
            try
            {
                fn();
            }
            catch (Exception e)
            {
                thrown.Add(ExceptionDispatchInfo.Capture(e));
            }
        }

        /// <summary>Raises an event to each handler; a handler's exception is rethrown after the message or tick is handled.</summary>
        internal void Raise<T>(Action<T> handlers, T arg)
        {
            if (handlers == null) return;
            foreach (Action<T> h in handlers.GetInvocationList()) Guard(() => h(arg));
        }

        internal void Raise<T1, T2>(Action<T1, T2> handlers, T1 a, T2 b)
        {
            if (handlers == null) return;
            foreach (Action<T1, T2> h in handlers.GetInvocationList()) Guard(() => h(a, b));
        }

        internal void Warn(string text) => Raise(Mp.warning, text);

        void Flush()
        {
            if (thrown.Count == 0) return;
            var first = thrown[0];
            thrown.Clear();
            first.Throw();
        }

        // ---------- values from the page ----------

        internal static object Get(IDictionary<string, object> map, string key) => map != null && map.TryGetValue(key, out var v) ? v : null;

        internal static string Str(IDictionary<string, object> map, string key) => Get(map, key) as string;

        static bool Bool(IDictionary<string, object> map, string key) => Get(map, key) is bool b && b;

        internal static int Int(IDictionary<string, object> map, string key, int otherwise = 0) => Get(map, key) is double d && d >= int.MinValue && d <= int.MaxValue ? (int)d : otherwise;

        static int? OptInt(IDictionary<string, object> map, string key) => Get(map, key) is double d && d >= int.MinValue && d <= int.MaxValue ? (int)d : (int?)null;

        internal static IReadOnlyList<T> List<T>(object value, Func<IDictionary<string, object>, T> of)
        {
            var list = new List<T>();
            if (value is IList<object> items)
                foreach (var item in items)
                    if (item is IDictionary<string, object> map) list.Add(of(map));
            return list;
        }

        static IReadOnlyList<string> Strings(object value)
        {
            var list = new List<string>();
            if (value is IList<object> items)
                foreach (var item in items)
                    if (item is string s) list.Add(s);
            return list;
        }

        static MpSession Unavailable(string reason) => new MpSession
        {
            Available = false, Reason = reason, Player = new MpPlayer { Id = "", Name = "", Guest = true }, Launch = null, Host = new MpHost { Kind = "embed", Origin = "" },
            Capabilities = new string[0], Modes = new MpMode[0], Sdk = Mp.SdkVersion,
        };

        /// <summary>init's answer over the stand-ins: what the page said wins.</summary>
        static MpSession SessionOf(object value)
        {
            var s = Unavailable(null);
            var v = value as IDictionary<string, object>;
            if (v == null) return s;
            s.Available = Bool(v, "available");
            s.Reason = Str(v, "reason");
            if (Get(v, "player") is IDictionary<string, object> player) s.Player = PlayerOf(player);
            if (v.ContainsKey("launch")) s.Launch = Get(v, "launch") is IDictionary<string, object> launch ? LaunchOf(launch) : null;
            if (Get(v, "host") is IDictionary<string, object> host) s.Host = new MpHost { Kind = Str(host, "kind"), Origin = Str(host, "origin") };
            if (v.ContainsKey("capabilities")) s.Capabilities = Strings(Get(v, "capabilities"));
            if (v.ContainsKey("modes"))
                s.Modes = List(Get(v, "modes"), m => new MpMode
                {
                    Id = Str(m, "id"), Label = Str(m, "label"), Architecture = Str(m, "architecture"), MinPlayers = OptInt(m, "minPlayers"),
                    MaxPlayers = OptInt(m, "maxPlayers"), Start = Str(m, "start"),
                });
            return s;
        }

        static MpPlayer PlayerOf(IDictionary<string, object> p) => new MpPlayer
        {
            Id = Str(p, "id"), Name = Str(p, "name"), Guest = Bool(p, "guest"), SignedIn = Bool(p, "signedIn"), IsOwner = Bool(p, "isOwner"),
        };

        static MpLaunch LaunchOf(IDictionary<string, object> l) => new MpLaunch
        {
            Room = Str(l, "room"), Server = Str(l, "server"), InvitedBy = Str(l, "invitedBy"),
            Resume = Get(l, "resume") is IDictionary<string, object> r ? new MpResume { Room = Str(r, "room"), Server = Str(r, "server") } : null,
        };

        static MpRoom RoomOf(object value)
        {
            var r = value as IDictionary<string, object>;
            return new MpRoom
            {
                RoomId = Str(r, "roomId"), Code = Str(r, "code"), Mode = Str(r, "mode"), Access = Str(r, "access") == "public" ? RoomAccess.Public : RoomAccess.Private,
                MaxPlayers = Int(r, "maxPlayers"), Region = Str(r, "region"), IsHost = Bool(r, "isHost"), Start = Str(r, "start"), Server = Str(r, "server"),
                InviteUrl = Str(r, "inviteUrl"),
            };
        }

        internal static RoomSummary RoomSummaryOf(IDictionary<string, object> r) => new RoomSummary
        {
            Code = Str(r, "code"), Mode = Str(r, "mode"), Players = Int(r, "players"), MaxPlayers = Int(r, "maxPlayers"), Meta = Get(r, "meta") as IDictionary<string, object>,
            Region = Str(r, "region"), Phase = Str(r, "phase"), Full = Bool(r, "full"),
        };

        internal static ServerSummary ServerSummaryOf(IDictionary<string, object> s) => new ServerSummary
        {
            Id = Str(s, "id"), Name = Str(s, "name"), Players = Int(s, "players"), MaxPlayers = Int(s, "maxPlayers"), Region = Str(s, "region"), Status = Str(s, "status"),
            Meta = Get(s, "meta") as IDictionary<string, object>,
        };

        internal static PlayerCount PlayerCountOf(object value)
        {
            var c = value as IDictionary<string, object>;
            return new PlayerCount { Playing = Int(c, "playing"), Rooms = Int(c, "rooms") };
        }

        internal static CopyResult CopyResultOf(object value)
        {
            var c = value as IDictionary<string, object>;
            return new CopyResult { Copied = Bool(c, "copied"), Url = Str(c, "url") };
        }

        internal static ShareResult ShareResultOf(object value) => new ShareResult { Shared = Bool(value as IDictionary<string, object>, "shared") };

        internal bool HasPort => port != null;

        internal bool PostRoom(Dictionary<string, object> msg)
        {
            if (port == null) return false;
            msg["protocol"] = NetProtocol.ProtocolVersion;
            return port.PostText(NetJson.Stringify(msg));
        }

        /// <summary>Writes the frame's clipboard; <paramref name="done"/> hears whether it was written. False when the frame can't.</summary>
        internal bool TryCopy(string text, Action<bool> done)
        {
            int id = port == null ? 0 : port.TryCopy(text);
            if (id <= 0) return false;
            copies.Add((id, done));
            return true;
        }
    }
}
