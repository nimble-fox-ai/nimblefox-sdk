using System;
using System.Collections.Generic;

namespace NimbleFox.Multiplayer
{
    // SDK 2.0's values: the JS SDK's types with their names in PascalCase. JSON values (meta,
    // data, shared) are NetJson's values. Results carry only what the page said; a field it left out is null.

    /// <summary>Who may find a room: by its code and link only, or listed (and filled by quick play).</summary>
    public enum RoomAccess { Private, Public }

    /// <summary>A kick's ban: this room, this server, or the whole game (the owner and moderators only).</summary>
    public enum BanScope { Room, Server, Game }

    /// <summary>A report's reason: the site's own list. Reports take no note.</summary>
    public enum ReportReason { Harassment, Hateful, Sexual, Violent, Cheating, InappropriateName, Underage, Spam, Other }

    /// <summary>Who <see cref="Room.Send"/> sends to.</summary>
    public enum SendTo { Others, Player, Host, All }

    /// <summary>
    /// A refusal: code (with SDK 2.0's), whether a retry may work, and the details the answer gave. Every
    /// <c>…Async</c> call fails with one; none throws.
    /// </summary>
    public sealed class NimbleException : Exception
    {
        public NimbleException(string code, string message = null, double? retryAfterMs = null, IReadOnlyList<string> allowed = null, string field = null, string reason = null)
            : base(message ?? code)
        {
            Code = code;
            Retryable = NetErrors.IsRetryable(code);
            RetryAfterMs = retryAfterMs;
            Allowed = allowed;
            Field = field;
            Reason = reason;
        }

        public string Code { get; }
        public bool Retryable { get; }
        public double? RetryAfterMs { get; }

        /// <summary>What is allowed instead (UNSUPPORTED), when the answer says.</summary>
        public IReadOnlyList<string> Allowed { get; }

        /// <summary>The field that was refused (BAD_META), when the answer says.</summary>
        public string Field { get; }

        /// <summary>Why, in a word (NOT_ALLOWED's <c>one-open-room</c>, SERVER_ASLEEP_RETRY's <c>waking</c>), when the answer says.</summary>
        public string Reason { get; }
    }

    // ---------- the calls' options ----------

    public sealed class CreateRoom
    {
        public string Mode { get; set; }
        public RoomAccess? Access { get; set; }
        public int? MaxPlayers { get; set; }

        /// <summary>At most 8 keys, values strings (≤ 64), finite numbers or booleans, ≤ 1 KiB in all.</summary>
        public IDictionary<string, object> Meta { get; set; }
    }

    public sealed class ListRooms
    {
        public string Mode { get; set; }
        public IDictionary<string, object> Where { get; set; }
        public int? Limit { get; set; }
    }

    public sealed class Kick
    {
        public BanScope? Ban { get; set; }
        public int? Hours { get; set; }
    }

    // ---------- results ----------

    /// <summary>Who is playing: <c>Id</c> is the game's player id (the room's pid).</summary>
    public sealed class MpPlayer
    {
        public string Id { get; internal set; }
        public string Name { get; internal set; }
        public bool Guest { get; internal set; }
        public bool SignedIn { get; internal set; }
        public bool IsOwner { get; internal set; }
    }

    /// <summary>The seat a reload left: a room's code or a server's id.</summary>
    public sealed class MpResume
    {
        public string Room { get; internal set; }
        public string Server { get; internal set; }
    }

    /// <summary>What the page was opened for: a friend's room or a server link, or the seat a reload left.</summary>
    public sealed class MpLaunch
    {
        public string Room { get; internal set; }
        public string Server { get; internal set; }
        public string InvitedBy { get; internal set; }
        public MpResume Resume { get; internal set; }
    }

    /// <summary>The page around the game: <c>Kind</c> "site", "custom-domain" or "embed".</summary>
    public sealed class MpHost
    {
        public string Kind { get; internal set; }
        public string Origin { get; internal set; }
    }

    /// <summary>A mode of the game, as its multiplayer.json names it. <c>Start</c> is "host" or "auto".</summary>
    public sealed class MpMode
    {
        public string Id { get; internal set; }
        public string Label { get; internal set; }
        public string Architecture { get; internal set; }
        public int? MinPlayers { get; internal set; }
        public int? MaxPlayers { get; internal set; }
        public string Start { get; internal set; }
    }

    /// <summary>
    /// <see cref="Mp.InitAsync"/>'s answer. With <c>Available</c> false (<c>Reason</c> "off", "timeout" (the page didn't
    /// answer within 3 s), "unsupported-host", "service-down" or "not-online-version"), every call fails MULTIPLAYER_OFF and the rest is a
    /// stand-in: a guest with an empty id, no launch and host kind "embed".
    /// </summary>
    public sealed class MpSession
    {
        public bool Available { get; internal set; }
        public string Reason { get; internal set; }
        public MpPlayer Player { get; internal set; }
        public MpLaunch Launch { get; internal set; }
        public MpHost Host { get; internal set; }
        public IReadOnlyList<string> Capabilities { get; internal set; }
        public IReadOnlyList<MpMode> Modes { get; internal set; }
        public string Sdk { get; internal set; }
    }

    /// <summary>A room this player was seated in by Mp. <c>InviteUrl</c> is the link the page made on its own host.</summary>
    public sealed class MpRoom
    {
        public string RoomId { get; internal set; }
        public string Code { get; internal set; }
        public string Mode { get; internal set; }
        public RoomAccess Access { get; internal set; }
        public int MaxPlayers { get; internal set; }
        public string Region { get; internal set; }
        /// <summary>Whether this player hosts. On a server (<c>Server</c>) it follows the room, as <see cref="Room.IsHost"/> does.</summary>
        public bool IsHost
        {
            get => FollowsRoom ? Mp.C.mpRoom == this && Room.IsHost : isHost;
            internal set => isHost = value;
        }
        public string Start { get; internal set; }
        public string Server { get; internal set; }
        public string InviteUrl { get; internal set; }
        bool isHost;
        internal bool FollowsRoom;
    }

    /// <summary>An open room to join by its code. <c>Phase</c> is "waiting" or "playing".</summary>
    public sealed class RoomSummary
    {
        public string Code { get; internal set; }
        public string Mode { get; internal set; }
        public int Players { get; internal set; }
        public int MaxPlayers { get; internal set; }
        public IDictionary<string, object> Meta { get; internal set; }
        public string Region { get; internal set; }
        public string Phase { get; internal set; }
        public bool Full { get; internal set; }
    }

    /// <summary>One of the game's servers. <c>Status</c> is "awake", "asleep" or "updating".</summary>
    public sealed class ServerSummary
    {
        public string Id { get; internal set; }
        public string Name { get; internal set; }
        public int Players { get; internal set; }
        public int MaxPlayers { get; internal set; }
        public string Region { get; internal set; }
        public string Status { get; internal set; }
        public IDictionary<string, object> Meta { get; internal set; }
    }

    public sealed class PlayerCount
    {
        public int Playing { get; internal set; }
        public int Rooms { get; internal set; }
    }

    /// <summary><c>Url</c> is the invite link, to show for copying by hand when <c>Copied</c> is false.</summary>
    public sealed class CopyResult
    {
        public bool Copied { get; internal set; }
        public string Url { get; internal set; }
    }

    public sealed class ShareResult
    {
        public bool Shared { get; internal set; }
    }

    /// <summary>What <see cref="Room.Send"/> did: <c>Code</c> says why when it sent nothing.</summary>
    public sealed class SendResult
    {
        public bool Ok { get; internal set; }
        public string Code { get; internal set; }
        /// <summary>How long until <see cref="Room.SendAction"/> may send again, when its code is RATE_LIMITED.</summary>
        public int? RetryAfterMs { get; internal set; }
    }

    // ---------- the room's values and events ----------

    /// <summary>A persistent server's saved state of an older <c>stateVersion</c>: <c>From</c> → <c>To</c>.</summary>
    public sealed class MineVersion
    {
        public int From { get; internal set; }
        public int To { get; internal set; }
    }

    /// <summary><see cref="Room.OnReady"/>'s info. On a persistent server: its id, and this player's saved state's versions.</summary>
    public sealed class RoomInfo
    {
        public string RoomId { get; internal set; }
        public string ModeId { get; internal set; }
        public string Region { get; internal set; }
        public bool Rejoined { get; internal set; }
        public string Server { get; internal set; }
        public MineVersion MineVersion { get; internal set; }
        /// <summary>The room takes spectators' actions (null where it doesn't).</summary>
        public SpectatorActionLimits SpectatorActions { get; internal set; }
    }

    /// <summary>A player in the room. <c>Status</c> is "here" in <see cref="Room.Players"/>, "left" in <see cref="Room.OnLeave"/>.</summary>
    public sealed class RoomPlayer
    {
        public string Id { get; internal set; }
        public string Name { get; internal set; }
        public int Color { get; internal set; }
        public int Seat { get; internal set; }
        public bool IsHost { get; internal set; }
        public bool IsMe { get; internal set; }
        public bool IsSpectator { get; internal set; }
        public bool Guest { get; internal set; }
        public string Status { get; internal set; }
    }

    /// <summary>A player's Ready changed; <c>AllReady</c> is whether every player is ready now (advisory).</summary>
    public sealed class Readiness
    {
        public string Pid { get; internal set; }
        public bool Ready { get; internal set; }
        public bool AllReady { get; internal set; }
    }

    /// <summary>A player's place in a match the room ended.</summary>
    public sealed class Standing
    {
        public string Pid { get; internal set; }
        public int Rank { get; internal set; }
        public double? Score { get; internal set; }
    }

    /// <summary>A match began (<c>Phase</c> "started"), or the room ended it ("over", with its standings).</summary>
    public sealed class MatchEvent
    {
        public string Phase { get; internal set; }
        public IReadOnlyList<Standing> Standings { get; internal set; }
    }

    /// <summary>Another player's <see cref="Room.Send"/> (<c>From</c> is their id), or the room's own (<c>From</c> "server").</summary>
    public sealed class RoomEvent
    {
        public string Type { get; internal set; }
        public string From { get; internal set; }
        public object Data { get; internal set; }
    }

    /// <summary>A spectator's action, as the room's host gets it. <c>From</c> is the spectator's tag in this
    /// room, never who it is.</summary>
    public sealed class SpectatorAction
    {
        public string From { get; internal set; }
        public string Type { get; internal set; }
        public object Data { get; internal set; }
    }

    /// <summary>A room that takes spectators' actions: at most <c>MaxBytes</c> of JSON each, one per
    /// <c>IntervalMs</c> per spectator.</summary>
    public sealed class SpectatorActionLimits
    {
        public int MaxBytes { get; internal set; }
        public int IntervalMs { get; internal set; }
    }

    /// <summary>The game plays without a room; <c>Kind</c> is "solo", "bots" or "practice".</summary>
    public sealed class SoloEvent
    {
        public string Mode { get; internal set; }
        public string Kind { get; internal set; }
    }

    /// <summary>An emote, a quick phrase or a text line from a player (<c>Kind</c> "emote", "phrase" or "text").</summary>
    public sealed class ChatMessage
    {
        public string From { get; internal set; }
        public string Kind { get; internal set; }
        public string Id { get; internal set; }
        public string Text { get; internal set; }
    }

    /// <summary>A persistent server saved its world, at <c>At</c> (ms since the epoch).</summary>
    public sealed class ServerSaved
    {
        public double At { get; internal set; }
    }

    /// <summary>A new version was published: the server closes ("updated") in <c>InMs</c> unless everyone leaves sooner.</summary>
    public sealed class ServerUpdating
    {
        public double InMs { get; internal set; }
    }

    /// <summary>
    /// The server's saved world is of <c>stateVersion</c> <c>From</c>, the game's is <c>To</c>; the room opened empty. The
    /// host's game answers <see cref="RoomServer.KeepAsync"/> or <see cref="RoomServer.ResetAsync"/> within 10 s, else
    /// the server resets.
    /// </summary>
    public sealed class ServerMigration
    {
        public int From { get; internal set; }
        public int To { get; internal set; }
        public IDictionary<string, object> Shared { get; internal set; }
        public IDictionary<string, object> Mine { get; internal set; }
    }
}
