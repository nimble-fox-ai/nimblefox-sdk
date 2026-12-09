// Test support: runs one `sa.scenario` of protocol/vectors/mp-spectator-actions.jsonl through the C# SDK.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Xunit.Sdk;

namespace NimbleFox.Multiplayer.Tests
{
    internal static class SaScenario
    {
        const BindingFlags Static = BindingFlags.Public | BindingFlags.Static;

        public static Outcome Run(JsonElement v)
        {
            var port = new FakePort();
            var outcome = new Outcome();
            var calls = new Dictionary<string, (object ret, Exception thrown)>();
            Mp.Detach();
            using (var recorder = new Recorder(outcome.Events))
            {
                Mp.Attach(port);
                Mp.Receive(Scenario.Welcome.GetRawText());
                foreach (var step in v.GetProperty("steps").EnumerateArray())
                {
                    if (step.TryGetProperty("call", out var call))
                    {
                        object ret = null;
                        Exception thrown = null;
                        try
                        {
                            ret = Call(call.GetString(), step.GetProperty("args").EnumerateArray().ToArray());
                        }
                        catch (TargetInvocationException x) when (x.InnerException is NimbleException)
                        {
                            thrown = x.InnerException;
                        }
                        if (step.TryGetProperty("as", out var label)) calls[label.GetString()] = (ret, thrown);
                    }
                    else if (step.TryGetProperty("get", out var get))
                    {
                        if (get.GetString() != "room.me") throw new InvalidOperationException("the C# runner has no getter " + get.GetString());
                        calls[step.GetProperty("as").GetString()] = (Room.Me, null);
                    }
                    else if (step.TryGetProperty("answer", out var answer))
                    {
                        var requests = port.Requests();
                        var res = (JsonObject)JsonNode.Parse(answer.GetRawText());
                        res["type"] = "nf:mp:res";
                        res["protocol"] = 1;
                        res["id"] = (string)requests[requests.Count - 1]["id"];
                        Mp.Receive(res.ToJsonString());
                    }
                    else if (step.TryGetProperty("down", out var down))
                    {
                        var msg = (JsonObject)JsonNode.Parse(down.GetRawText());
                        if (!msg.ContainsKey("protocol")) msg["protocol"] = 1;
                        if (step.TryGetProperty("requestIdOf", out var k))
                        {
                            var withId = port.Messages().Where(m => (string)m["type"] != "nf:mp:req" && m["requestId"]?.GetValueKind() == JsonValueKind.String).ToList();
                            if (k.GetInt32() < withId.Count) msg["requestId"] = (string)withId[k.GetInt32()]["requestId"];
                        }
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

                foreach (var kv in calls)
                {
                    var (ret, thrown) = kv.Value;
                    if (thrown is NimbleException tx) outcome.Results[kv.Key] = new JsonObject { ["error"] = Plain.Error(tx, false) };
                    else if (ret is Task task)
                    {
                        if (!task.IsCompleted) outcome.Results[kv.Key] = new JsonObject { ["pending"] = true };
                        else if (task.IsCompletedSuccessfully)
                        {
                            var r = new JsonObject { ["ok"] = true };
                            var result = task.GetType().GetProperty("Result")?.GetValue(task);
                            var value = task.GetType().IsGenericType ? Plain.Of(result) : null;
                            if (value != null) r["value"] = value;
                            outcome.Results[kv.Key] = r;
                        }
                        else if (task.Exception?.InnerException is NimbleException nx) outcome.Results[kv.Key] = new JsonObject { ["error"] = Plain.Error(nx, false) };
                        else outcome.Results[kv.Key] = new JsonObject { ["error"] = new JsonObject { ["code"] = "not a NimbleException: " + (task.Exception?.InnerException?.GetType().Name ?? "cancelled") } };
                    }
                    else
                    {
                        var value = ret is Box box ? box.Value : ret;
                        outcome.Results[kv.Key] = value == null ? new JsonObject { ["ok"] = true } : new JsonObject { ["ok"] = true, ["value"] = Plain.Of(value) };
                    }
                }

                foreach (var m in port.Messages())
                {
                    var type = (string)m["type"];
                    if (type == "nf:room:init" || type == "nf:room:ping") continue;
                    if (type == "nf:mp:req") m["id"] = "*";
                    else if (m["requestId"]?.GetValueKind() == JsonValueKind.String) m["requestId"] = "*";
                    outcome.Up.Add(Plain.Clean(m));
                }
            }
            Mp.Detach();
            return outcome;
        }

        /// <summary>The game's calls, by their JS names; the new ones by reflection.</summary>
        static object Call(string name, JsonElement[] a)
        {
            switch (name)
            {
                case "mp.init": return Mp.InitAsync();
                case "mp.createRoom": return Mp.CreateRoomAsync(new CreateRoom { Mode = a[0].GetProperty("mode").GetString() });
                case "room.getShared": return new Box(Room.GetShared(a[0].GetString()));
                case "mp.watchRoom": return Invoke(typeof(Mp), "WatchRoomAsync", new[] { typeof(string) }, a[0].GetString());
                case "room.sendAction": return Invoke(typeof(Room), "SendAction", new[] { typeof(string), typeof(object) }, a[0].GetString(), Scenario.Value(a[1]));
                case "room.muteSpectator": return Invoke(typeof(Room), "MuteSpectatorAsync", new[] { typeof(string) }, a[0].GetString());
                case "room.unmuteSpectator": return Invoke(typeof(Room), "UnmuteSpectatorAsync", new[] { typeof(string) }, a[0].GetString());
                case "room.dropSpectator": return Invoke(typeof(Room), "DropSpectatorAsync", new[] { typeof(string) }, a[0].GetString());
            }
            throw new InvalidOperationException("the C# runner has no call " + name);
        }

        /// <summary>A call's plain value (a getter's or GetShared's), so a Task-valued one isn't read as a call's Task.</summary>
        sealed class Box
        {
            public readonly object Value;
            public Box(object value) => Value = value;
        }

        public static object Invoke(Type type, string member, Type[] signature, params object[] args)
        {
            var m = type.GetMethod(member, Static, null, signature, null);
            if (m == null) throw new XunitException($"{type.Name}.{member}({string.Join(", ", signature.Select(t => t.Name))}) isn't in the C# SDK");
            return m.Invoke(null, args);
        }

        /// <summary>Records ready, closed, error, shared, event and the new action event (by reflection), by their JS names.</summary>
        sealed class Recorder : IDisposable
        {
            readonly JsonArray events;
            readonly List<Action> undo = new List<Action>();

            public Recorder(JsonArray events)
            {
                this.events = events;
                Action<RoomInfo> ready = i => Add("ready", Plain.Of(i));
                Action<string> closed = r => Add("closed", Plain.Of(r));
                Action<NimbleException> error = x => Add("error", Plain.Error(x, false));
                Action<string> shared = k => Add("shared", Plain.Of(k));
                Action<RoomEvent> evt = e => Add("event", Plain.Of(e));
                Room.OnReady += ready; undo.Add(() => Room.OnReady -= ready);
                Room.OnShared += shared; undo.Add(() => Room.OnShared -= shared);
                Room.OnEvent += evt; undo.Add(() => Room.OnEvent -= evt);
                Room.OnClosed += closed; undo.Add(() => Room.OnClosed -= closed);
                Room.OnError += error; undo.Add(() => Room.OnError -= error);
                var e = typeof(Room).GetEvent("OnAction", Static);
                if (e == null) throw new XunitException("Room.OnAction isn't in the C# SDK");
                var handler = Delegate.CreateDelegate(e.EventHandlerType, this,
                    typeof(Recorder).GetMethod(nameof(Action), BindingFlags.NonPublic | BindingFlags.Instance).MakeGenericMethod(e.EventHandlerType.GetGenericArguments()[0]));
                e.AddEventHandler(null, handler);
                undo.Add(() => e.RemoveEventHandler(null, handler));
            }

            void Action<T>(T action) => Add("action", Plain.Of(action));

            void Add(string name, JsonNode arg) => events.Add(new JsonArray { name, arg });

            public void Dispose()
            {
                foreach (var u in undo) u();
            }
        }
    }
}
