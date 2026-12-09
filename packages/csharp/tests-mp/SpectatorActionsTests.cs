// Tests: spectator actions, on protocol/vectors/mp-spectator-actions.jsonl.

using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class SpectatorActionsTests
    {
        public static IEnumerable<object[]> Ids() =>
            Oracles.Ops("mp-spectator-actions.jsonl", "sa.scenario").Select(v => new object[] { v.GetProperty("id").GetString() });

        [Theory(DisplayName = "the C# SDK meets each scenario of mp-spectator-actions.jsonl: the same port messages, results and events as the JS SDK")]
        [MemberData(nameof(Ids))]
        public void MeetsScenario(string id)
        {
            var v = Oracles.ById("mp-spectator-actions.jsonl", id);
            var what = id + " " + v.GetProperty("what").GetString();
            var got = SaScenario.Run(v);
            Same(what, "up", JsonNode.Parse(v.GetProperty("up").GetRawText()), got.Up);
            Same(what, "results", JsonNode.Parse(v.GetProperty("results").GetRawText()), got.Results);
            Same(what, "events", JsonNode.Parse(v.GetProperty("events").GetRawText()), got.Events);
        }

        static void Same(string what, string part, JsonNode want, JsonNode got) =>
            Assert.True(Plain.Same(want, got), $"{what}: {part}\n  wanted {Plain.Show(want)}\n  got    {Plain.Show(got)}");

        const BindingFlags Static = BindingFlags.Public | BindingFlags.Static;
        static readonly Assembly Core = typeof(NetJson).Assembly;

        [Fact(DisplayName = "the C# names and signatures: Mp.WatchRoomAsync(string) → Task<MpRoom>, Room.SendAction(string, object) → SendResult, Room.Mute/Unmute/DropSpectatorAsync(string) → Task<bool>, event Action<SpectatorAction> Room.OnAction")]
        public void Surface()
        {
            Assert.Equal(typeof(Task<MpRoom>), typeof(Mp).GetMethod("WatchRoomAsync", Static, null, new[] { typeof(string) }, null)?.ReturnType);
            Assert.Equal(typeof(SendResult), typeof(Room).GetMethod("SendAction", Static, null, new[] { typeof(string), typeof(object) }, null)?.ReturnType);
            foreach (var name in new[] { "MuteSpectatorAsync", "UnmuteSpectatorAsync", "DropSpectatorAsync" })
                Assert.True(typeof(Task<bool>) == typeof(Room).GetMethod(name, Static, null, new[] { typeof(string) }, null)?.ReturnType, $"Room.{name}(string) → Task<bool>");
            var action = Core.GetType("NimbleFox.Multiplayer.SpectatorAction");
            Assert.True(action != null, "NimbleFox.Multiplayer.SpectatorAction exists");
            Assert.Equal(typeof(System.Action<>).MakeGenericType(action), typeof(Room).GetEvent("OnAction", Static)?.EventHandlerType);
            Assert.Equal(new[] { "Data:Object", "From:String", "Type:String" }, action.GetProperties().Select(p => $"{p.Name}:{p.PropertyType.Name}").OrderBy(x => x));
        }

        [Fact(DisplayName = "RoomInfo.SpectatorActions {MaxBytes, IntervalMs} (null in an off room) and SendResult.RetryAfterMs (int?)")]
        public void Types()
        {
            var limits = typeof(RoomInfo).GetProperty("SpectatorActions")?.PropertyType;
            Assert.True(limits != null, "RoomInfo.SpectatorActions");
            Assert.Equal(new[] { "IntervalMs:Int32", "MaxBytes:Int32" }, limits.GetProperties().Select(p => $"{p.Name}:{p.PropertyType.Name}").OrderBy(x => x));
            Assert.Equal(typeof(int?), typeof(SendResult).GetProperty("RetryAfterMs")?.PropertyType);
        }

        [Fact(DisplayName = "SPECTATOR_ACTIONS in C#: NetLimits.SpectatorActionMaxBytes 256, SpectatorActionIntervalMs 5000, MaxActionSpectators 120")]
        public void Constants()
        {
            var t = Core.GetType("NimbleFox.Multiplayer.NetLimits");
            Assert.NotNull(t);
            int Const(string name) => (int)(t.GetField(name, Static)?.GetValue(null) ?? -1);
            Assert.Equal(256, Const("SpectatorActionMaxBytes"));
            Assert.Equal(5000, Const("SpectatorActionIntervalMs"));
            Assert.Equal(120, Const("MaxActionSpectators"));
        }
    }
}
