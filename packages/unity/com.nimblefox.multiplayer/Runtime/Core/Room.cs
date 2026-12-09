using System;
using System.Collections.Generic;
using System.Text;
using System.Threading.Tasks;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// The room this player is in: the JS SDK's <c>room</c> in C#. One room at a time: a seat
    /// through <see cref="Mp"/> in another room closes this one ("switched"). Its events come inside
    /// <see cref="Mp.Receive"/>; <see cref="OnReady"/> comes once this player is seated, before the match, and play
    /// starts on <see cref="OnMatch"/> "started". The <c>…Async</c> calls go through the page's host shell and fail
    /// with a <see cref="NimbleException"/>; the rest go to the room as its own messages.
    /// </summary>
    public static class Room
    {
        internal static Action<RoomInfo> ready;
        internal static Action<SoloEvent> solo;
        internal static Action<string> closed;
        internal static Action<RoomPlayer> join;
        internal static Action<RoomPlayer, string> leave;
        internal static Action<RoomPlayer> host;
        internal static Action<RoomPlayer> update;
        internal static Action<RoomEvent> evt;
        internal static Action<RoomPlayer> state;
        internal static Action<string> shared;
        internal static Action<object> privateValue;
        internal static Action<MatchEvent> match;
        internal static Action<Readiness> readiness;
        internal static Action<NimbleException> error;
        internal static Action<string> connection;
        internal static Action<string> timer;
        internal static Action<ChatMessage> chat;
        internal static Action<bool> paused;
        internal static Action<int> spectators;
        internal static Action<SpectatorAction> action;
        internal static Action<ServerSaved> saved;
        internal static Action<ServerUpdating> updating;
        internal static Action<ServerMigration> migrate;

        /// <summary>This player is seated (in the waiting room, before the match).</summary>
        public static event Action<RoomInfo> OnReady { add => ready += value; remove => ready -= value; }
        public static event Action<SoloEvent> OnSolo { add => solo += value; remove => solo -= value; }
        /// <summary>The room is over for this player: "left", "kicked", "switched", "error", …</summary>
        public static event Action<string> OnClosed { add => closed += value; remove => closed -= value; }
        public static event Action<RoomPlayer> OnJoin { add => join += value; remove => join -= value; }
        /// <summary>A player went (status "left"), with the reason.</summary>
        public static event Action<RoomPlayer, string> OnLeave { add => leave += value; remove => leave -= value; }
        public static event Action<RoomPlayer> OnHost { add => host += value; remove => host -= value; }
        /// <summary>A player's name, colour, seat or guest changed.</summary>
        public static event Action<RoomPlayer> OnUpdate { add => update += value; remove => update -= value; }
        public static event Action<RoomEvent> OnEvent { add => evt += value; remove => evt -= value; }
        /// <summary>A player's own state changed (<see cref="GetState"/>).</summary>
        public static event Action<RoomPlayer> OnState { add => state += value; remove => state -= value; }
        /// <summary>A shared key changed (<see cref="GetShared"/>).</summary>
        public static event Action<string> OnShared { add => shared += value; remove => shared -= value; }
        public static event Action<object> OnPrivate { add => privateValue += value; remove => privateValue -= value; }
        public static event Action<MatchEvent> OnMatch { add => match += value; remove => match -= value; }
        public static event Action<Readiness> OnReadiness { add => readiness += value; remove => readiness -= value; }
        public static event Action<NimbleException> OnError { add => error += value; remove => error -= value; }
        /// <summary>The link to the room: "connected", "reconnecting", "resumed", "lost".</summary>
        public static event Action<string> OnConnection { add => connection += value; remove => connection -= value; }
        public static event Action<string> OnTimer { add => timer += value; remove => timer -= value; }
        public static event Action<ChatMessage> OnChat { add => chat += value; remove => chat -= value; }
        public static event Action<bool> OnPaused { add => paused += value; remove => paused -= value; }
        public static event Action<int> OnSpectators { add => spectators += value; remove => spectators -= value; }
        /// <summary>The host's game gets each spectator's action.</summary>
        public static event Action<SpectatorAction> OnAction { add => action += value; remove => action -= value; }
        /// <summary>A persistent server saved its world.</summary>
        public static event Action<ServerSaved> OnSaved { add => saved += value; remove => saved -= value; }
        /// <summary>A new version was published: the server closes ("updated") soon.</summary>
        public static event Action<ServerUpdating> OnUpdating { add => updating += value; remove => updating -= value; }
        /// <summary>The host's game decides what of an older saved world to keep: <see cref="Server"/>.</summary>
        public static event Action<ServerMigration> OnMigrate { add => migrate += value; remove => migrate -= value; }

        static MpCore C => Mp.C;

        public static RoomInfo Info => C.info;

        public static RoomPlayer Me => C.me;

        /// <summary>The live players (no spectators) in seat order.</summary>
        public static IReadOnlyList<RoomPlayer> Players => C.players.ToArray();

        public static bool IsHost => C.me != null && C.me.Id == C.hostPid;

        /// <summary>The room's code, to type in <see cref="Mp.JoinRoomAsync"/>: the room Mp seated this player in.</summary>
        public static string Code => C.mpRoom?.Code;

        /// <summary>The room's invite link, which the page made on its own host.</summary>
        public static string InviteUrl => C.mpRoom?.InviteUrl;

        /// <summary>The persistent server this room is, or null in any other room.</summary>
        public static RoomServer Server => C.server != null && C.inRoom ? new RoomServer(C.server.Id) : null;

        public static object GetShared(string key) => key != null && C.sharedValues.TryGetValue(key, out var v) ? v : null;

        public static long GetRevision(string key) => key != null && C.revs.TryGetValue(key, out var r) ? r : 0;

        /// <summary>Writes one shared key; it changes for everyone (this player included) when the room's state arrives.</summary>
        public static void SetShared(string key, object value, bool hostOnly = true) =>
            C.SendState(key, value, new Dictionary<string, object> { ["hostOnly"] = hostOnly });

        /// <summary>Compare-and-set: whether the room applied it (the key was still at <paramref name="rev"/>).</summary>
        public static Task<bool> SetSharedIfAsync(string key, object value, long rev) => C.SetSharedIf(key, value, rev);

        public static void SetTimer(string name, double seconds) => C.SetTimer(name, seconds);

        /// <summary>This player's own state: at most one message per 50 ms, always the latest value.</summary>
        public static void SetMine(IDictionary<string, object> value)
        {
            if (value == null) throw new ArgumentNullException(nameof(value));
            C.SetMine(value);
        }

        public static IDictionary<string, object> GetState(string pid) => C.GetState(pid);

        public static object GetPrivate() => C.privateState;

        /// <summary>Sends an event to the others (or one player, the host, or all, this player included); its code says why when nothing went.</summary>
        public static SendResult Send(string type, object data, SendTo to = SendTo.Others, string playerId = null) => C.Send(type, data, to, playerId);

        public static void Emote(string id) => C.Emote(id);

        /// <summary>A spectator's action for the room's host, where the mode takes them: at most
        /// <see cref="NetLimits.SpectatorActionMaxBytes"/> of JSON, one per <see cref="NetLimits.SpectatorActionIntervalMs"/>.
        /// Checked here first; nothing is sent on a refusal.</summary>
        public static SendResult SendAction(string type, object data) => C.SendAction(type, data);

        /// <summary>The host mutes a spectator by its tag (an action's <c>From</c>): true when the room did,
        /// false for a tag it has no spectator for.</summary>
        public static Task<bool> MuteSpectatorAsync(string id) => C.Moderate("mute", id);

        /// <summary>The host lets a muted spectator act again.</summary>
        public static Task<bool> UnmuteSpectatorAsync(string id) => C.Moderate("unmute", id);

        /// <summary>The host drops a spectator from the room for the room's life.</summary>
        public static Task<bool> DropSpectatorAsync(string id) => C.Moderate("drop", id);

        /// <summary>
        /// Ends the match with its result: one <c>nf:room:result</c> with the standings for every player (the winner
        /// first, then by score, then the rest). Only the host's call counts; any other is ignored with a warning.
        /// </summary>
        public static void EndMatch(string winner = null, IDictionary<string, double> scores = null) => C.EndMatch(winner, scores);

        public static void Leave() => C.Leave();

        /// <summary>
        /// Copies the invite link: with the game's clipboard if it may, else the page copies the link it made. Call it
        /// from a UI click handler; <c>Url</c> is the link, to show for copying by hand when <c>Copied</c> is false.
        /// </summary>
        public static Task<CopyResult> CopyInviteAsync() => C.CopyInvite();

        /// <summary>Opens the device's share sheet with the invite link and the game's <paramref name="text"/>, where there is one.</summary>
        public static Task<ShareResult> ShareInviteAsync(string text = null) => C.Call("shareInvite", MpArgs.Of("text", text), true, MpCore.ShareResultOf);

        /// <summary>This player's Ready; every game hears <see cref="OnReadiness"/>.</summary>
        public static Task SetReadyAsync(bool ready) => C.Call<object>("setReady", MpArgs.Of("ready", ready), true, v => null);

        /// <summary>The host starts the match (HOST_ONLY for others, NOT_ALLOWED where it starts by itself).</summary>
        public static Task StartAsync() => C.Call<object>("start", MpArgs.Of(), true, v => null);

        /// <summary>The host starts the next match in the same room, after Match over.</summary>
        public static Task PlayAgainAsync() => C.Call<object>("playAgain", MpArgs.Of(), true, v => null);

        /// <summary>Removes a player: the room's current host may; a ban beyond the room is for the owner and moderators.</summary>
        public static Task KickAsync(string pid, Kick kick = null) =>
            C.Call<object>("kick", MpArgs.Of("pid", pid, "ban", Mp.Wire(kick?.Ban), "hours", kick?.Hours), true, v => null);

        /// <summary>Reports a player in this room, for one of the site's reasons.</summary>
        public static Task ReportAsync(string pid, ReportReason reason) =>
            C.Call<object>("report", MpArgs.Of("pid", pid, "reason", Enum.IsDefined(typeof(ReportReason), reason) ? MpArgs.Kebab(reason) : null), true, v => null);

        /// <summary>The host sets the room's metadata, which open lists show. The shell decides who may (HOST_ONLY, or
        /// NOT_IN_ROOM outside a room), so the request always goes up.</summary>
        public static Task SetMetaAsync(IDictionary<string, object> meta) => C.Call<object>("setMeta", MpArgs.Of("meta", meta), false, v => null);

        /// <summary>The host makes the room private (by code and link only) or public (listed, and quick play fills it); the
        /// shell decides who may, as <see cref="SetMetaAsync"/>.</summary>
        public static Task SetAccessAsync(RoomAccess access) =>
            C.Call<object>("setAccess", MpArgs.Of("access", Enum.IsDefined(typeof(RoomAccess), access) ? MpArgs.Kebab(access) : null), false, v => null);
    }

    /// <summary>The persistent server a room is (<see cref="Room.Server"/>). Keep and reset are the host's answer to <see cref="Room.OnMigrate"/>.</summary>
    public sealed class RoomServer
    {
        internal RoomServer(string id)
        {
            Id = id;
        }

        public string Id { get; }

        /// <summary>Keeps the old saved world (optionally transformed; it must fit the caps).</summary>
        public Task KeepAsync(IDictionary<string, object> shared = null) => Decide(MpArgs.Of("decision", "keep", "shared", shared));

        /// <summary>Starts the world empty; the old one stays in the backups.</summary>
        public Task ResetAsync() => Decide(MpArgs.Of("decision", "reset"));

        Task Decide(Dictionary<string, object> args)
        {
            var c = Mp.C;
            if (c.server == null || c.server.Id != Id || !c.inRoom)
                return Task.FromException(new NimbleException("NOT_IN_ROOM", "Not on server " + Id + "."));
            return c.Call<object>("serverDecide", args, true, v => null);
        }
    }

    internal sealed partial class MpCore
    {
        const double SetMineIntervalMs = 50, BucketFactor = 1.5, BucketShare = 0.95;

        internal sealed class ServerState
        {
            public string Id;
            public double StateVersion;
        }

        int maxMessageBytes = NetLimits.MaxMessageBytes;
        double maxMessagesPerSecond = NetLimits.MaxMessagesPerSecond;

        internal bool inRoom;
        bool closed, joinedOnce, reconnecting, warnedOver, bridgeOutage;
        int epoch;
        string roomPhase, raisedPhase, appliedHost;
        internal RoomInfo info;
        internal MpRoom mpRoom;
        internal bool freshSeat;
        internal RoomPlayer me;
        internal string hostPid;
        internal List<RoomPlayer> players = new List<RoomPlayer>();
        Dictionary<string, bool> readyOf = new Dictionary<string, bool>();
        internal Dictionary<string, object> sharedValues = new Dictionary<string, object>();
        internal Dictionary<string, long> revs = new Dictionary<string, long>();
        Dictionary<string, IDictionary<string, object>> states = new Dictionary<string, IDictionary<string, object>>();
        IDictionary<string, object> ownState;
        internal object privateState;
        internal ServerState server;
        readonly Dictionary<string, (Action<bool> done, int epoch)> applied = new Dictionary<string, (Action<bool>, int)>();
        /// <summary>The host's moderation calls waiting for the room's answer, with the connection epoch each went out on.</summary>
        readonly Dictionary<string, (TaskCompletionSource<bool> task, int epoch)> moderations = new Dictionary<string, (TaskCompletionSource<bool>, int)>();
        /// <summary>When this spectator last posted an action; the SDK keeps exactly 5 s from it.</summary>
        double lastActionAt = double.NegativeInfinity;
        static readonly System.Text.RegularExpressions.Regex Tag = new System.Text.RegularExpressions.Regex(@"^[a-z2-7]{16}\z", System.Text.RegularExpressions.RegexOptions.CultureInvariant);

        double? tokens;
        double refilledAt, rateRaisedAt = double.NegativeInfinity;
        bool rateQueued;
        IDictionary<string, object> mine;
        double mineSentAt = double.NegativeInfinity;
        Timer mineTimer;

        // ---------- what the room says ----------

        void Apply(IDictionary<string, object> msg)
        {
            switch (Str(msg, "type"))
            {
                case "nf:room:joined":
                    OnJoined(msg);
                    return;
                case "nf:room:player":
                    OnPlayerCard(msg);
                    return;
                case "nf:room:host":
                {
                    if (!(Get(msg, "pid") is string pid)) return;
                    hostPid = appliedHost = pid;
                    foreach (var p in players) p.IsHost = p.Id == pid;
                    if (me != null) me.IsHost = me.Id == pid;
                    Raise(Room.host, Find(pid) ?? Stranger(pid));
                    return;
                }
                case "nf:room:state":
                    OnState(msg);
                    return;
                case "nf:room:applied":
                {
                    if (Get(msg, "requestId") is string mid && moderations.TryGetValue(mid, out var moderation))
                    {
                        moderations.Remove(mid);
                        if (Get(msg, "ok") is bool done && done) moderation.task.TrySetResult(true);
                        else if (Str(msg, "code") == "unknown_spectator") moderation.task.TrySetResult(false);
                        else moderation.task.TrySetException(new NimbleException("BAD_REQUEST", Str(msg, "code")));
                        return;
                    }
                    if (!(Get(msg, "requestId") is string id) || !applied.TryGetValue(id, out var pending)) return;
                    applied.Remove(id);
                    pending.done(Get(msg, "ok") is bool ok && ok);
                    return;
                }
                case "nf:room:timer":
                    if (Str(msg, "name") is string name) Raise(Room.timer, name);
                    return;
                case "nf:room:message":
                {
                    if (!(Str(msg, "event") is string type) || !(Str(msg, "from") is string from)) return;
                    Raise(Room.evt, new RoomEvent { Type = type, From = from, Data = Get(msg, "data") });
                    return;
                }
                case "nf:room:chat":
                    Raise(Room.chat, new ChatMessage { From = Str(msg, "from"), Kind = Str(msg, "kind"), Id = Str(msg, "id"), Text = Str(msg, "text") });
                    return;
                case "nf:room:error":
                {
                    if (!(Str(msg, "code") is string code)) return;
                    // a refusal answering a moderation call rejects it, and is no error event.
                    if (Get(msg, "requestId") is string mid && moderations.TryGetValue(mid, out var moderation))
                    {
                        moderations.Remove(mid);
                        moderation.task.TrySetException(new NimbleException(code, Str(msg, "message"), Get(msg, "retryAfterMs") as double?));
                        return;
                    }
                    // An error answering a setSharedIf settles it.
                    if (Get(msg, "requestId") is string id && applied.TryGetValue(id, out var pending))
                    {
                        applied.Remove(id);
                        pending.done(false);
                    }
                    Raise(Room.error, new NimbleException(code, Str(msg, "message"), Get(msg, "retryAfterMs") as double?));
                    return;
                }
                case "nf:room:visibility":
                    if (Get(msg, "visible") is bool visible) Raise(Room.paused, !visible);
                    return;
                case "nf:room:status":
                    if (Str(msg, "state") == "reconnecting")
                    {
                        if (!bridgeOutage)
                        {
                            bridgeOutage = true;
                            epoch++;
                        }
                        if (joinedOnce && !closed && !reconnecting)
                        {
                            reconnecting = true;
                            Raise(Room.connection, "reconnecting");
                        }
                    }
                    return;
                case "nf:room:left":
                    Close(Str(msg, "reason") ?? "left");
                    return;
                case "nf:room:solo":
                    Raise(Room.solo, new SoloEvent { Mode = Str(msg, "mode"), Kind = Str(msg, "kind") });
                    return;
                case "nf:room:spectators":
                    Raise(Room.spectators, Int(msg, "count"));
                    return;
                case "nf:room:spectatorAction":
                    if (!(Str(msg, "from") is string tag) || !(Str(msg, "event") is string kind)) return;
                    Raise(Room.action, new SpectatorAction { From = tag, Type = kind, Data = Get(msg, "data") });
                    return;
                case "nf:room:server":
                    switch (Str(msg, "event"))
                    {
                        case "saved":
                            Raise(Room.saved, new ServerSaved { At = Get(msg, "at") is double at ? at : 0 });
                            return;
                        case "updating":
                            Raise(Room.updating, new ServerUpdating { InMs = Get(msg, "inMs") is double inMs ? inMs : 0 });
                            return;
                        case "migrate":
                            Raise(Room.migrate, new ServerMigration
                            {
                                From = Int(msg, "from"), To = Int(msg, "to"), Shared = Get(msg, "shared") as IDictionary<string, object>,
                                Mine = Get(msg, "mine") as IDictionary<string, object>,
                            });
                            return;
                    }
                    return;
                case "nf:room:match":
                {
                    var phase = Str(msg, "phase");
                    if (phase == null) return;
                    roomPhase = phase;
                    if (phase != "over") warnedOver = false;
                    // Only the two a game acts on, and only when it changes: the relay repeats the current match after
                    // every joined, which is no new start.
                    if ((phase != "started" && phase != "over") || phase == raisedPhase) return;
                    raisedPhase = phase;
                    var e = new MatchEvent { Phase = phase };
                    if (phase == "over" && Get(msg, "results") is IList<object> results)
                    {
                        var standings = new List<Standing>();
                        foreach (var r in results)
                            if (r is IDictionary<string, object> s)
                                standings.Add(new Standing { Pid = Str(s, "pid"), Rank = Int(s, "rank"), Score = Get(s, "score") as double? });
                        e.Standings = standings;
                    }
                    Raise(Room.match, e);
                    return;
                }
            }
        }

        RoomPlayer Find(string pid)
        {
            foreach (var p in players)
                if (p.Id == pid) return p;
            return null;
        }

        RoomPlayer Card(IDictionary<string, object> card)
        {
            var pid = Str(card, "pid");
            return new RoomPlayer
            {
                Id = pid, Name = Str(card, "name"), Color = Int(card, "color"), Seat = Int(card, "slot", -1), IsHost = pid == hostPid,
                IsMe = (me != null && pid == me.Id) || Get(card, "you") is bool you && you, IsSpectator = Get(card, "spectator") is bool s && s,
                Guest = Get(card, "guest") is bool g && g, Status = "here",
            };
        }

        RoomPlayer Stranger(string pid) => new RoomPlayer { Id = pid, Name = "", Seat = -1, IsHost = pid == hostPid, Guest = true, Status = "here" };

        static bool VisiblyChanged(RoomPlayer old, RoomPlayer next) => old.Name != next.Name || old.Color != next.Color || old.Seat != next.Seat || old.Guest != next.Guest;

        static string Json(object v)
        {
            try
            {
                return NetJson.Stringify(v);
            }
            catch (ArgumentException)
            {
                return null;
            }
        }

        void OnJoined(IDictionary<string, object> msg)
        {
            if (!(Get(msg, "room") is IDictionary<string, object> room) || !(Str(room, "id") is string roomId)) return;
            if (!(Get(msg, "you") is IDictionary<string, object> you) || !(Str(you, "pid") is string myPid)) return;
            var cards = new List<IDictionary<string, object>>();
            if (Get(msg, "players") is IList<object> list)
                foreach (var c in list)
                    if (c is IDictionary<string, object> card && Str(card, "pid") != null) cards.Add(card);

            // One room per frame: another room's joined while seated is a switch, which closes this one first; after a
            // close, the room an Mp call seated this player in starts afresh.
            bool switched = joinedOnce && !closed && info != null && roomId != info.RoomId;
            if (switched || (closed && freshSeat))
            {
                ResetRoom();
                if (switched) Raise(Room.closed, "switched");
            }
            freshSeat = false;
            bool first = !joinedOnce;
            joinedOnce = true;
            inRoom = !closed;
            hostPid = Str(room, "hostPid");
            if (hostPid == null)
                foreach (var c in cards)
                    if (Get(c, "host") is bool h && h)
                    {
                        hostPid = Str(c, "pid");
                        break;
                    }
            IDictionary<string, object> myCard = null;
            foreach (var c in cards)
                if (Str(c, "pid") == myPid) myCard = c;
            if (myCard != null)
            {
                me = Card(myCard);
                me.IsMe = true;
            }
            else
                me = new RoomPlayer { Id = myPid, Name = "", Seat = Int(you, "seat"), IsHost = myPid == hostPid, IsMe = true, IsSpectator = Get(room, "spectator") is bool sp && sp, Guest = true, Status = "here" };
            me.Seat = Int(you, "seat");
            var before = players;
            var hostBefore = appliedHost;
            players = new List<RoomPlayer>();
            cards.Sort((a, b) => Int(a, "slot").CompareTo(Int(b, "slot")));
            readyOf = new Dictionary<string, bool>();
            foreach (var c in cards)
            {
                if (Get(c, "spectator") is bool s && s) continue;
                var pid = Str(c, "pid");
                players.Add(pid == me.Id ? me : Card(c));
                readyOf[pid] = Get(c, "ready") is bool r && r;
            }
            info = new RoomInfo { RoomId = roomId, ModeId = Str(room, "mode"), Region = Str(room, "region"), Rejoined = !first };
            if (Get(room, "spectatorActions") is IDictionary<string, object> limits)
                info.SpectatorActions = new SpectatorActionLimits { MaxBytes = Int(limits, "maxBytes"), IntervalMs = Int(limits, "intervalMs") };
            server = null;
            if (Get(msg, "server") is IDictionary<string, object> srv && Str(srv, "id") is string serverId)
            {
                server = new ServerState { Id = serverId, StateVersion = Get(srv, "stateVersion") is double sv ? sv : 0 };
                info.Server = serverId;
                if (Get(srv, "mineVersion") is IDictionary<string, object> mv) info.MineVersion = new MineVersion { From = Int(mv, "from"), To = Int(mv, "to") };
            }
            // The joined message's state replaces the SDK's copy; events for what changed.
            var newShared = Get(msg, "shared") as IDictionary<string, object> ?? new Dictionary<string, object>();
            var changedKeys = new List<string>();
            foreach (var k in Union(sharedValues.Keys, newShared.Keys))
                if (Json(GetOr(sharedValues, k)) != Json(GetOr(newShared, k))) changedKeys.Add(k);
            sharedValues = new Dictionary<string, object>(newShared);
            revs = new Dictionary<string, long>();
            if (Get(msg, "revs") is IDictionary<string, object> newRevs)
                foreach (var kv in newRevs)
                    if (kv.Value is double rev) revs[kv.Key] = (long)rev;
            var newStates = new Dictionary<string, IDictionary<string, object>>();
            if (Get(msg, "states") is IDictionary<string, object> st)
                foreach (var kv in st)
                    if (kv.Value is IDictionary<string, object> one) newStates[kv.Key] = one;
            var changedPids = new List<string>();
            foreach (var p in Union(states.Keys, newStates.Keys))
                if (Json(GetOr(states, p)) != Json(GetOr(newStates, p))) changedPids.Add(p);
            states = newStates;
            if (msg.ContainsKey("private")) privateState = Get(msg, "private");
            foreach (var k in changedKeys) Raise(Room.shared, k);
            foreach (var p in changedPids) Raise(Room.state, Find(p) ?? Stranger(p));
            appliedHost = hostPid;
            bridgeOutage = false;
            if (!first)
            {
                RosterChanges(before, hostBefore);
                // What went out on a lost connection and was never answered can't be answered now.
                foreach (var kv in new List<KeyValuePair<string, (Action<bool> done, int epoch)>>(applied))
                {
                    if (kv.Value.epoch >= epoch) continue;
                    applied.Remove(kv.Key);
                    kv.Value.done(false);
                }
                // A moderation call sent on the lost connection is never answered now: it faults, it doesn't hang.
                foreach (var kv in new List<KeyValuePair<string, (TaskCompletionSource<bool> task, int epoch)>>(moderations))
                {
                    if (kv.Value.epoch >= epoch) continue;
                    moderations.Remove(kv.Key);
                    kv.Value.task.TrySetException(new NimbleException("NETWORK", "The connection was lost before the room answered."));
                }
            }
            if (first)
            {
                Raise(Room.connection, "connected");
                Raise(Room.ready, info);
            }
            else
            {
                reconnecting = false;
                Raise(Room.connection, "resumed");
            }
        }

        static IEnumerable<string> Union(IEnumerable<string> a, IEnumerable<string> b)
        {
            var seen = new HashSet<string>();
            foreach (var k in a)
                if (seen.Add(k)) yield return k;
            foreach (var k in b)
                if (seen.Add(k)) yield return k;
        }

        static object GetOr<T>(IDictionary<string, T> map, string key) => map.TryGetValue(key, out var v) ? (object)v : null;

        /// <summary>A rejoin's roster against the one last applied: leaves, joins, card updates, then a new host.</summary>
        void RosterChanges(List<RoomPlayer> before, string hostBefore)
        {
            foreach (var p in before)
                if (Find(p.Id) == null)
                {
                    p.Status = "left";
                    Raise(Room.leave, p, "left");
                }
            foreach (var p in players)
                if (!before.Exists(b => b.Id == p.Id)) Raise(Room.join, p);
            foreach (var p in players)
            {
                var old = before.Find(b => b.Id == p.Id);
                if (old != null && VisiblyChanged(old, p)) Raise(Room.update, p);
            }
            if (hostPid != hostBefore && hostPid != null) Raise(Room.host, Find(hostPid) ?? Stranger(hostPid));
        }

        void OnPlayerCard(IDictionary<string, object> msg)
        {
            if (!(Get(msg, "player") is IDictionary<string, object> card) || !(Str(card, "pid") is string pid)) return;
            var kind = Str(msg, "event");
            if (kind == "leave")
            {
                var left = Find(pid) ?? Card(card);
                left.Status = "left";
                players.Remove(left);
                readyOf.Remove(pid);
                Raise(Room.leave, left, Str(msg, "reason"));
                return;
            }
            if (Get(card, "spectator") is bool s && s) return;
            readyOf.TryGetValue(pid, out bool wasReady);
            bool? cardReady = Get(card, "ready") as bool?;
            if (cardReady != null) readyOf[pid] = cardReady.Value;
            var player = Card(card);
            var known = Find(pid);
            // The waiting room's fields (ready, rttMs) are the game's own UI's: a card that changes nothing a game
            // sees raises nothing.
            bool changed = known == null || kind == "join" || VisiblyChanged(known, player);
            if (known != null)
            {
                known.Name = player.Name;
                known.Color = player.Color;
                known.Seat = player.Seat;
                known.IsHost = player.IsHost;
                known.IsSpectator = player.IsSpectator;
                known.Guest = player.Guest;
                known.Status = player.Status;
            }
            else
            {
                int at = players.Count;
                while (at > 0 && players[at - 1].Seat > player.Seat) at--;
                players.Insert(at, player);
            }
            if (changed)
            {
                if (kind == "join") Raise(Room.join, known ?? player);
                else Raise(Room.update, known ?? player);
            }
            // A room Mp seated this player in has no site lobby around it, so the game draws its waiting room and
            // hears readiness.
            if (mpRoom != null && cardReady != null && cardReady.Value != wasReady)
            {
                bool all = players.Count > 0;
                foreach (var p in players)
                    if (!(readyOf.TryGetValue(p.Id, out var r) && r)) all = false;
                Raise(Room.readiness, new Readiness { Pid = pid, Ready = cardReady.Value, AllReady = all });
            }
        }

        void OnState(IDictionary<string, object> msg)
        {
            switch (Str(msg, "scope"))
            {
                case "shared":
                    if (Get(msg, "revs") is IDictionary<string, object> r)
                        foreach (var kv in r)
                            if (kv.Value is double rev) revs[kv.Key] = (long)rev;
                    if (Get(msg, "patch") is IDictionary<string, object> sharedPatch)
                        foreach (var kv in sharedPatch)
                        {
                            sharedValues[kv.Key] = kv.Value;
                            Raise(Room.shared, kv.Key);
                        }
                    return;
                case "player":
                {
                    if (!(Str(msg, "pid") is string pid) || !(Get(msg, "patch") is IDictionary<string, object> patch)) return;
                    var next = states.TryGetValue(pid, out var old) ? new Dictionary<string, object>(old) : new Dictionary<string, object>();
                    foreach (var kv in patch) next[kv.Key] = kv.Value;
                    states[pid] = next;
                    Raise(Room.state, Find(pid) ?? Stranger(pid));
                    return;
                }
                case "private":
                    privateState = Get(msg, "value");
                    Raise(Room.privateValue, privateState);
                    return;
            }
        }

        void Close(string reason)
        {
            inRoom = false;
            if (closed) return;
            closed = true;
            mpRoom = null;
            server = null;
            SettleApplied();
            DropModerations();
            Raise(Room.closed, reason);
        }

        void DropModerations()
        {
            var all = new List<(TaskCompletionSource<bool> task, int epoch)>(moderations.Values);
            moderations.Clear();
            foreach (var m in all) m.task.TrySetException(new NimbleException("NOT_IN_ROOM", "Not in a room."));
        }

        void SettleApplied()
        {
            var all = new List<(Action<bool> done, int epoch)>(applied.Values);
            applied.Clear();
            foreach (var a in all) a.done(false);
        }

        /// <summary>Forgets the room this SDK was in, for the next one in the same frame (SDK 2.0).</summary>
        void ResetRoom()
        {
            SettleApplied();
            DropModerations();
            lastActionAt = double.NegativeInfinity;
            if (mineTimer != null) mineTimer.Cancelled = true;
            mineTimer = null;
            mine = null;
            ownState = null;
            closed = inRoom = joinedOnce = reconnecting = warnedOver = bridgeOutage = false;
            roomPhase = raisedPhase = null;
            info = null;
            me = null;
            hostPid = appliedHost = null;
            server = null;
            players = new List<RoomPlayer>();
            readyOf = new Dictionary<string, bool>();
            sharedValues = new Dictionary<string, object>();
            revs = new Dictionary<string, long>();
            states = new Dictionary<string, IDictionary<string, object>>();
            privateState = null;
        }

        // ---------- sending to the room ----------

        /// <summary>Takes a token for a message; none left: false, and one RATE_LIMITED error a second at most.</summary>
        bool Allow()
        {
            double now = Now;
            double rate = BucketShare * maxMessagesPerSecond;
            double capacity = Math.Floor(BucketShare * BucketFactor * maxMessagesPerSecond);
            tokens = Math.Min(capacity, tokens == null ? capacity : tokens.Value + (now - refilledAt) * rate / 1000);
            refilledAt = now;
            if (tokens < 1)
            {
                if (!rateQueued)
                {
                    rateQueued = true;
                    Later(0, RaiseRateLimited);
                }
                return false;
            }
            tokens -= 1;
            return true;
        }

        void RaiseRateLimited()
        {
            rateQueued = false;
            double now = Now;
            if (now - rateRaisedAt < 1000) return;
            rateRaisedAt = now;
            double missing = 1 - (tokens ?? 1);
            double retryAfterMs = missing > 0 ? Math.Ceiling(missing * 1000 / (BucketShare * maxMessagesPerSecond)) : 0;
            Raise(Room.error, new NimbleException("RATE_LIMITED", retryAfterMs: retryAfterMs));
        }

        /// <summary>A message's JSON when it fits the room's limit, else null.</summary>
        bool Fits(Dictionary<string, object> msg)
        {
            var json = Json(msg);
            return json != null && Encoding.UTF8.GetByteCount(json) <= maxMessageBytes;
        }

        /// <summary>A game's value as the room will have it (a JSON copy), or false when it has no JSON form.</summary>
        static bool Copy(object value, out object copy)
        {
            copy = null;
            var json = Json(value);
            return json != null && NetJson.TryParse(json, out copy);
        }

        internal bool SendState(string key, object value, Dictionary<string, object> extra)
        {
            if (!inRoom || key == null || Array.IndexOf(MpArgs.ProtoKeys, key) >= 0 || !Copy(value, out var copy)) return false;
            var msg = new Dictionary<string, object> { ["type"] = "nf:room:state", ["scope"] = "shared", ["patch"] = new Dictionary<string, object> { [key] = copy } };
            foreach (var kv in extra) msg[kv.Key] = kv.Value;
            if (!Fits(msg) || !Allow()) return false;
            return PostRoom(msg);
        }

        internal Task<bool> SetSharedIf(string key, object value, long rev)
        {
            var requestId = NewId();
            var tcs = new TaskCompletionSource<bool>();
            if (rev < 0 || !SendState(key, value, new Dictionary<string, object> { ["ifRev"] = new Dictionary<string, object> { [key ?? ""] = rev }, ["requestId"] = requestId }))
                tcs.SetResult(false);
            else applied[requestId] = (ok => tcs.TrySetResult(ok), epoch);
            return tcs.Task;
        }

        internal void SetTimer(string name, double seconds)
        {
            if (!inRoom || name == null || !MpArgs.Event.IsMatch(name) || !(seconds > 0 && seconds <= 86400)) return;
            var msg = new Dictionary<string, object> { ["type"] = "nf:room:timer", ["name"] = name, ["seconds"] = seconds };
            if (Allow()) PostRoom(msg);
        }

        internal void SetMine(IDictionary<string, object> value)
        {
            if (!Copy(value, out var copy) || !(copy is IDictionary<string, object> map)) return; // no JSON: nothing is sent
            ownState = map;
            mine = map;
            if (mineTimer != null) return;
            mineTimer = Later(mineSentAt + SetMineIntervalMs - Now, FlushMine);
        }

        void FlushMine()
        {
            mineTimer = null;
            var value = mine;
            mine = null;
            if (value == null || !inRoom) return;
            var msg = new Dictionary<string, object> { ["type"] = "nf:room:state", ["scope"] = "mine", ["patch"] = value };
            if (!Fits(msg) || !Allow()) return;
            mineSentAt = Now;
            PostRoom(msg);
        }

        internal IDictionary<string, object> GetState(string pid)
        {
            if (pid == null) return null;
            if (me != null && pid == me.Id && ownState != null) return ownState;
            return states.TryGetValue(pid, out var s) ? s : null;
        }

        internal SendResult Send(string type, object data, SendTo to, string playerId)
        {
            if (!inRoom || me == null) return new SendResult { Code = "NOT_IN_ROOM" };
            if (!Copy(data, out var copy)) return new SendResult { Code = "BAD_REQUEST" };
            if (Encoding.UTF8.GetByteCount(Json(copy)) > maxMessageBytes) return new SendResult { Code = "TOO_LARGE" };
            var msg = new Dictionary<string, object> { ["type"] = "nf:room:send", ["event"] = type, ["data"] = copy };
            if (to == SendTo.Player) msg["to"] = new List<object> { playerId };
            else if (to == SendTo.Host) msg["to"] = new List<object> { hostPid };
            if (type == null || !MpArgs.Event.IsMatch(type) || (msg.TryGetValue("to", out var list) && !MpArgs.IsPid(((List<object>)list)[0])) || !Fits(msg))
                return new SendResult { Code = "BAD_REQUEST" };
            if (!Allow()) return new SendResult { Code = "RATE_LIMITED" };
            if (!PostRoom(msg)) return new SendResult { Code = "NETWORK" };
            if (to == SendTo.All)
            {
                var e = new RoomEvent { Type = type, From = me.Id, Data = copy };
                Later(0, () => Raise(Room.evt, e));
            }
            return new SendResult { Ok = true };
        }

        internal SendResult SendAction(string type, object data)
        {
            if (!inRoom || me == null) return new SendResult { Code = "NOT_IN_ROOM" };
            var limits = info?.SpectatorActions;
            if (limits == null || !me.IsSpectator) return new SendResult { Code = "NOT_ALLOWED" };
            if (!Copy(data, out var copy)) return new SendResult { Code = "BAD_REQUEST" };
            var msg = new Dictionary<string, object> { ["type"] = "nf:room:spectatorAction", ["event"] = type, ["data"] = copy };
            if (type == null || !MpArgs.Event.IsMatch(type) || !Fits(msg)) return new SendResult { Code = "BAD_REQUEST" };
            if (Encoding.UTF8.GetByteCount(Json(copy)) > limits.MaxBytes) return new SendResult { Code = "TOO_LARGE" };
            var wait = lastActionAt + limits.IntervalMs - Now;
            if (wait > 0) return new SendResult { Code = "RATE_LIMITED", RetryAfterMs = (int)Math.Ceiling(wait) };
            if (!Allow()) return new SendResult { Code = "RATE_LIMITED" };
            if (!PostRoom(msg)) return new SendResult { Code = "NETWORK" };
            lastActionAt = Now;
            return new SendResult { Ok = true };
        }

        internal Task<bool> Moderate(string op, string id)
        {
            if (!inRoom || me == null) return Task.FromException<bool>(new NimbleException("NOT_IN_ROOM", "Not in a room."));
            if (info?.SpectatorActions == null) return Task.FromException<bool>(new NimbleException("NOT_ALLOWED", "This room takes no spectator actions."));
            if (me.Id != hostPid) return Task.FromException<bool>(new NimbleException("HOST_ONLY", "Only the room's host moderates spectators."));
            if (id == null || !Tag.IsMatch(id)) return Task.FromException<bool>(new NimbleException("BAD_REQUEST", op + "Spectator: not a spectator's id"));
            var requestId = NewId();
            var tcs = new TaskCompletionSource<bool>();
            moderations[requestId] = (tcs, epoch);
            if (!PostRoom(new Dictionary<string, object> { ["type"] = "nf:room:spectatorModerate", ["sid"] = id, ["op"] = op, ["requestId"] = requestId }))
            {
                moderations.Remove(requestId);
                tcs.TrySetException(new NimbleException("NETWORK"));
            }
            return tcs.Task;
        }

        internal void Emote(string id)
        {
            if (!inRoom || !MpArgs.IsId(id)) return;
            if (Allow()) PostRoom(new Dictionary<string, object> { ["type"] = "nf:room:emote", ["id"] = id });
        }

        internal void EndMatch(string winner, IDictionary<string, double> scores)
        {
            if (scores != null)
                foreach (var kv in scores)
                    if (double.IsNaN(kv.Value) || double.IsInfinity(kv.Value)) throw new ArgumentException("Room.EndMatch: scores are finite numbers", nameof(scores));
            if (!inRoom || me == null) return;
            if (me.Id != hostPid)
            {
                Warn("Room.EndMatch: only the host's call ends the match; this player isn't the host");
                return;
            }
            if (roomPhase == "over")
            {
                if (!warnedOver) Warn("Room.EndMatch: the match is already over; call it again in the next match");
                warnedOver = true;
                return;
            }
            if (winner != null && Find(winner) == null)
            {
                Warn("Room.EndMatch: the winner " + winner + " isn't a player in this room; it is left out");
                winner = null;
            }
            var standings = new List<object>();
            foreach (var s in Standings(players, winner, scores))
            {
                var o = new Dictionary<string, object> { ["pid"] = s.Pid, ["rank"] = s.Rank };
                if (s.Score != null) o["score"] = s.Score.Value;
                standings.Add(o);
            }
            var msg = new Dictionary<string, object> { ["type"] = "nf:room:result", ["standings"] = standings };
            if (!Fits(msg)) return;
            Allow(); // counted, never refused
            PostRoom(msg);
        }

        /// <summary>
        /// The standings: the winner first, then players with a score (higher first), then the rest; equal places share
        /// a rank and the next rank skips (1, 1, 3); by rank, then seat. Nobody placed is no standings.
        /// </summary>
        static List<Standing> Standings(List<RoomPlayer> players, string winner, IDictionary<string, double> scores)
        {
            double? ScoreOf(RoomPlayer p) => scores != null && scores.TryGetValue(p.Id, out var s) ? s : (double?)null;
            var result = new List<Standing>();
            if (!players.Exists(p => p.Id == winner || ScoreOf(p) != null)) return result;
            (int, double) Place(RoomPlayer p) => p.Id == winner ? (0, 0) : ScoreOf(p) is double s ? (1, -s) : (2, 0);
            bool Ahead(RoomPlayer a, RoomPlayer b)
            {
                var x = Place(a);
                var y = Place(b);
                return x.Item1 < y.Item1 || (x.Item1 == y.Item1 && x.Item2 < y.Item2);
            }
            var ranked = new List<(RoomPlayer p, int rank)>();
            foreach (var p in players) ranked.Add((p, 1 + players.FindAll(o => Ahead(o, p)).Count));
            ranked.Sort((a, b) => a.rank != b.rank ? a.rank.CompareTo(b.rank) : a.p.Seat.CompareTo(b.p.Seat));
            foreach (var (p, rank) in ranked) result.Add(new Standing { Pid = p.Id, Rank = rank, Score = ScoreOf(p) });
            return result;
        }

        internal void Leave()
        {
            if (!inRoom) return;
            Allow(); // counted, never refused
            PostRoom(new Dictionary<string, object> { ["type"] = "nf:room:leave" });
        }

        internal Task<CopyResult> CopyInvite()
        {
            var tcs = new TaskCompletionSource<CopyResult>();
            Ready(true, () =>
            {
                var url = mpRoom?.InviteUrl;
                // The frame may not copy: the page does, from the link it made.
                void AskPage() => Ask("copyInvite", MpArgs.Of(), true, v => tcs.TrySetResult(CopyResultOf(v)), e => tcs.TrySetException(e));
                // Copied only once the browser has written it; a refused write asks the page, as JS does.
                if (url == null || !TryCopy(url, written =>
                    {
                        if (written) tcs.TrySetResult(new CopyResult { Copied = true, Url = url });
                        else AskPage();
                    }))
                    AskPage();
            }, e => tcs.TrySetException(e));
            return tcs.Task;
        }
    }
}
