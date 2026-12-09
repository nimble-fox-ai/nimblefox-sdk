// Test support: scenario.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace NimbleFox.Multiplayer.Tests
{
    internal sealed class Outcome
    {
        public JsonArray Up = new JsonArray();
        public JsonObject Results = new JsonObject();
        public JsonArray Events = new JsonArray();
        public JsonNode Room;
        public int Loaded;
        public readonly List<string> Problems = new List<string>();
    }

    internal static class Scenario
    {
        public static readonly Regex RequestId = new Regex("^[A-Za-z0-9_-]{1,32}$");

        public static JsonElement Welcome => Oracles.Ops("mp.jsonl", "mp.welcome").Single().GetProperty("msg");

        public static Outcome Run(JsonElement v)
        {
            var clipboard = v.TryGetProperty("clipboard", out var c) ? c : default;
            var refuses = clipboard.ValueKind == JsonValueKind.String && clipboard.GetString() == "refuses";
            var port = new FakePort { CanCopy = clipboard.ValueKind == JsonValueKind.True || refuses, Refuses = refuses };
            var outcome = new Outcome();
            var tasks = new Dictionary<string, (Task task, bool hasValue)>();
            var callOf = new Dictionary<string, int>();
            var answered = new Dictionary<int, JsonElement>();
            Mp.Detach();
            using (var recorder = new Recorder(outcome.Events))
            {
                Mp.Attach(port);
                Mp.Receive(Welcome.GetRawText());
                foreach (var step in v.GetProperty("steps").EnumerateArray())
                {
                    if (step.TryGetProperty("call", out var call))
                    {
                        int before = port.Requests().Count;
                        var (task, hasValue) = Call(call.GetString(), step.GetProperty("args"));
                        if (step.TryGetProperty("as", out var label))
                        {
                            if (task == null) outcome.Problems.Add($"{call.GetString()} as {label.GetString()}: no Task");
                            else tasks[label.GetString()] = (task, hasValue);
                            if (port.Requests().Count > before) callOf[label.GetString()] = before;
                        }
                    }
                    else if (step.TryGetProperty("answer", out var answer))
                    {
                        var requests = port.Requests();
                        int to = step.TryGetProperty("to", out var t) ? t.GetInt32() : Enumerable.Range(0, requests.Count).Reverse().First(i => !answered.ContainsKey(i));
                        answered[to] = answer;
                        var res = (JsonObject)JsonNode.Parse(answer.GetRawText());
                        res["type"] = "nf:mp:res";
                        res["protocol"] = 1;
                        res["id"] = (string)requests[to]["id"];
                        Mp.Receive(res.ToJsonString());
                    }
                    else if (step.TryGetProperty("down", out var down))
                    {
                        var msg = (JsonObject)JsonNode.Parse(down.GetRawText());
                        if (!msg.ContainsKey("protocol")) msg["protocol"] = 1;
                        if (step.TryGetProperty("idOf", out var idOf)) msg["id"] = (string)port.Requests()[idOf.GetInt32()]["id"];
                        Mp.Receive(msg.ToJsonString());
                    }
                    else if (step.TryGetProperty("wait", out var wait))
                    {
                        for (double left = wait.GetDouble(); left > 0; left -= 100)
                        {
                            port.Now += Math.Min(100, left);
                            Mp.Tick();
                        }
                    }
                    port.Now += 20;
                    Mp.Tick();
                }

                foreach (var kv in tasks)
                {
                    var (task, hasValue) = kv.Value;
                    if (!task.IsCompleted) outcome.Results[kv.Key] = new JsonObject { ["pending"] = true };
                    else if (task.IsCompletedSuccessfully)
                    {
                        var r = new JsonObject { ["ok"] = true };
                        if (hasValue)
                        {
                            var value = Plain.Of(task.GetType().GetProperty("Result").GetValue(task));
                            if (value != null) r["value"] = value;
                        }
                        outcome.Results[kv.Key] = r;
                    }
                    else
                    {
                        var x = task.Exception?.InnerException;
                        if (x is NimbleException nx)
                        {
                            bool withMessage = callOf.TryGetValue(kv.Key, out var index) && answered.TryGetValue(index, out var a)
                                && a.TryGetProperty("error", out var e) && e.TryGetProperty("message", out _);
                            outcome.Results[kv.Key] = new JsonObject { ["error"] = Plain.Error(nx, withMessage) };
                        }
                        else outcome.Results[kv.Key] = new JsonObject { ["error"] = new JsonObject { ["code"] = "not a NimbleException: " + (x?.GetType().Name ?? "cancelled") } };
                    }
                }

                var seen = new HashSet<string>();
                foreach (var m in port.Messages())
                {
                    var type = (string)m["type"];
                    if (type == "nf:room:init" || type == "nf:room:ping") continue;
                    if (type == "nf:mp:req")
                    {
                        var id = m["id"]?.GetValueKind() == JsonValueKind.String ? (string)m["id"] : null;
                        if (id == null || !RequestId.IsMatch(id)) outcome.Problems.Add($"request id {Plain.Show(m["id"])} isn't 1–32 of [A-Za-z0-9_-]");
                        else if (!seen.Add(id)) outcome.Problems.Add($"request id {id} used twice");
                        m["id"] = "*";
                    }
                    outcome.Up.Add(Plain.Clean(m));
                }
                if (v.TryGetProperty("room", out _))
                    outcome.Room = new JsonObject
                    {
                        ["code"] = Room.Code, ["inviteUrl"] = Room.InviteUrl, ["isHost"] = Room.IsHost, ["players"] = Plain.Of(Room.Players),
                    };
                outcome.Loaded = port.Loaded;
            }
            Mp.Detach();
            return outcome;
        }

        // ---------- the game's calls, as the vectors name them (JS names, JSON arguments) ----------

        static (Task, bool) Call(string name, JsonElement args)
        {
            var a = args.EnumerateArray().ToArray();
            JsonElement? opt(int i) => a.Length > i ? a[i] : (JsonElement?)null;
            string str(JsonElement? e, string key) => e is JsonElement o && o.ValueKind == JsonValueKind.Object && o.TryGetProperty(key, out var x) ? x.GetString() : null;
            int? num(JsonElement? e, string key) => e is JsonElement o && o.ValueKind == JsonValueKind.Object && o.TryGetProperty(key, out var x) ? x.GetInt32() : (int?)null;
            IDictionary<string, object> map(JsonElement? e, string key = null)
            {
                if (!(e is JsonElement o)) return null;
                if (key != null)
                {
                    if (o.ValueKind != JsonValueKind.Object || !o.TryGetProperty(key, out var inner)) return null;
                    o = inner;
                }
                return (IDictionary<string, object>)Value(o);
            }

            switch (name)
            {
                case "mp.init": return (Mp.InitAsync(), true);
                case "mp.loaded": Mp.Loaded(); return (null, false);
                case "mp.createRoom":
                    return (Mp.CreateRoomAsync(new CreateRoom
                    {
                        Mode = str(a[0], "mode"),
                        Access = str(a[0], "access") is string access ? Enum.Parse<RoomAccess>(Pascal(access)) : (RoomAccess?)null,
                        MaxPlayers = num(a[0], "maxPlayers"),
                        Meta = map(a[0], "meta"),
                    }), true);
                case "mp.joinRoom": return (Mp.JoinRoomAsync(a[0].GetString()), true);
                case "mp.watchRoom": return (Mp.WatchRoomAsync(a[0].GetString()), true);
                case "mp.quickPlay": return (Mp.QuickPlayAsync(str(a[0], "mode"), map(a[0], "where")), true);
                case "mp.listRooms":
                    return (a.Length == 0 ? Mp.ListRoomsAsync() : Mp.ListRoomsAsync(new ListRooms { Mode = str(a[0], "mode"), Where = map(a[0], "where"), Limit = num(a[0], "limit") }), true);
                case "mp.listServers": return (Mp.ListServersAsync(), true);
                case "mp.joinServer": return (Mp.JoinServerAsync(a[0].GetString()), true);
                case "mp.block": return (Mp.BlockAsync(a[0].GetString()), false);
                case "mp.unblock": return (Mp.UnblockAsync(a[0].GetString()), false);
                case "mp.count": return (a.Length == 0 ? Mp.CountAsync() : Mp.CountAsync(str(a[0], "mode")), true);
                case "room.copyInvite": return (Room.CopyInviteAsync(), true);
                case "room.shareInvite": return (a.Length == 0 ? Room.ShareInviteAsync() : Room.ShareInviteAsync(str(a[0], "text")), true);
                case "room.setReady": return (Room.SetReadyAsync(a[0].GetBoolean()), false);
                case "room.start": return (Room.StartAsync(), false);
                case "room.playAgain": return (Room.PlayAgainAsync(), false);
                case "room.kick":
                    if (a.Length == 1) return (Room.KickAsync(a[0].GetString()), false);
                    return (Room.KickAsync(a[0].GetString(), new Kick
                    {
                        Ban = str(a[1], "ban") is string ban ? Enum.Parse<BanScope>(Pascal(ban)) : (BanScope?)null,
                        Hours = num(a[1], "hours"),
                    }), false);
                case "room.report": return (Room.ReportAsync(a[0].GetString(), Enum.Parse<ReportReason>(Pascal(str(a[1], "reason")))), false);
                case "room.setMeta": return (Room.SetMetaAsync(map(a[0])), false);
                case "room.setAccess": return (Room.SetAccessAsync(Enum.Parse<RoomAccess>(Pascal(a[0].GetString()))), false);
                case "room.server.keep": return (a.Length == 0 ? Room.Server.KeepAsync() : Room.Server.KeepAsync(map(a[0])), false);
                case "room.server.reset": return (Room.Server.ResetAsync(), false);
                case "room.endMatch":
                {
                    IDictionary<string, double> scores = null;
                    if (opt(0) is JsonElement r && r.TryGetProperty("scores", out var s))
                        scores = s.EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetDouble());
                    Room.EndMatch(str(opt(0), "winner"), scores);
                    return (null, false);
                }
                case "room.send": Room.Send(a[0].GetString(), Value(a[1])); return (null, false);
                case "room.setShared": Room.SetShared(a[0].GetString(), Value(a[1])); return (null, false);
                case "room.emote": Room.Emote(a[0].GetString()); return (null, false);
                case "room.leave": Room.Leave(); return (null, false);
            }
            throw new InvalidOperationException("the C# runner has no call " + name);
        }

        /// <summary>A JSON value as the C# core holds JSON (NetJson's values).</summary>
        public static object Value(JsonElement e)
        {
            if (!NetJson.TryParse(Encoding.UTF8.GetBytes(e.GetRawText()), out var value)) throw new InvalidOperationException("NetJson refused " + e.GetRawText());
            return value;
        }

        /// <summary>"inappropriate-name" → "InappropriateName".</summary>
        public static string Pascal(string kebab) => string.Concat(kebab.Split('-').Select(w => w.Length == 0 ? w : char.ToUpperInvariant(w[0]) + w.Substring(1)));

        /// <summary>Records the events mp.events names, by their JS names, while it lives.</summary>
        sealed class Recorder : IDisposable
        {
            readonly JsonArray events;
            readonly List<Action> undo = new List<Action>();

            public Recorder(JsonArray events)
            {
                this.events = events;
                Action<RoomInfo> ready = i => Add("ready", i);
                Action<string> closed = r => Add("closed", r);
                Action<RoomPlayer> join = p => Add("join", p);
                Action<RoomPlayer, string> leave = (p, r) => Add("leave", p, r);
                Action<RoomPlayer> host = p => Add("host", p);
                Action<MatchEvent> match = m => Add("match", m);
                Action<Readiness> readiness = r => Add("readiness", r);
                Action<NimbleException> error = x => Add("error", Plain.Error(x, false));
                Action<RoomEvent> evt = e => Add("event", e);
                Action<ServerSaved> saved = s => Add("saved", s);
                Action<ServerUpdating> updating = u => Add("updating", u);
                Action<ServerMigration> migrate = m => Add("migrate", m);
                Action<MpPlayer> player = p => Add("player", p);
                Action<MpSession> available = s => Add("available", s);
                Room.OnReady += ready; undo.Add(() => Room.OnReady -= ready);
                Room.OnClosed += closed; undo.Add(() => Room.OnClosed -= closed);
                Room.OnJoin += join; undo.Add(() => Room.OnJoin -= join);
                Room.OnLeave += leave; undo.Add(() => Room.OnLeave -= leave);
                Room.OnHost += host; undo.Add(() => Room.OnHost -= host);
                Room.OnMatch += match; undo.Add(() => Room.OnMatch -= match);
                Room.OnReadiness += readiness; undo.Add(() => Room.OnReadiness -= readiness);
                Room.OnError += error; undo.Add(() => Room.OnError -= error);
                Room.OnEvent += evt; undo.Add(() => Room.OnEvent -= evt);
                Room.OnSaved += saved; undo.Add(() => Room.OnSaved -= saved);
                Room.OnUpdating += updating; undo.Add(() => Room.OnUpdating -= updating);
                Room.OnMigrate += migrate; undo.Add(() => Room.OnMigrate -= migrate);
                Mp.OnPlayer += player; undo.Add(() => Mp.OnPlayer -= player);
                Mp.OnAvailable += available; undo.Add(() => Mp.OnAvailable -= available);
            }

            void Add(string name, params object[] args)
            {
                var e = new JsonArray { name };
                foreach (var arg in args) e.Add(Plain.Of(arg));
                events.Add(e);
            }

            public void Dispose()
            {
                foreach (var u in undo) u();
            }
        }
    }
}
