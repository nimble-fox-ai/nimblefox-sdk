// Tests: mp core.

using System;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class MpCoreTests : IDisposable
    {
        public MpCoreTests() => Mp.Detach();

        public void Dispose() => Mp.Detach();

        static FakePort Welcomed()
        {
            var port = new FakePort();
            Mp.Attach(port);
            Mp.Receive(Scenario.Welcome.GetRawText());
            return port;
        }

        static string Answer(string id, string body) => "{\"type\":\"nf:mp:res\",\"protocol\":1,\"id\":\"" + id + "\"," + body + "}";

        static NimbleException Refusal(Task t)
        {
            Assert.True(t.IsFaulted, "the call is a faulted Task");
            var x = t.Exception?.InnerException as NimbleException;
            Assert.True(x != null, "faulted with a NimbleException");
            return x;
        }

        [Fact(DisplayName = "the multiplayer SDK is 2.0.0 (Mp.SdkVersion, the session's sdk), in an assembly of the same major version")]
        public void VersionIs200()
        {
            Assert.Equal("2.0.0", Mp.SdkVersion);
            Assert.Equal(2, typeof(Mp).Assembly.GetName().Version.Major);
        }

        [Fact(DisplayName = "with no port attached (not in a page of ours), InitAsync gives available false, unsupported-host, at once; calls reject MULTIPLAYER_OFF")]
        public void NoPort()
        {
            var session = Done.Value(Mp.InitAsync());
            Assert.False(session.Available);
            Assert.Equal("unsupported-host", Plain.Of(session.Reason)?.ToString());
            Assert.Equal("MULTIPLAYER_OFF", Refusal(Mp.CreateRoomAsync(new CreateRoom { Mode = "duel" })).Code);
            Mp.Tick(); // nothing to do, and no port to do it on
        }

        [Fact(DisplayName = "the first request waits for the bridge's welcome (the .jslib's handshake), then init asks once")]
        public void WaitsForTheWelcome()
        {
            var port = new FakePort();
            Mp.Attach(port);
            var init = Mp.InitAsync();
            Mp.Tick();
            Assert.Empty(port.Requests());
            Mp.Receive(Scenario.Welcome.GetRawText());
            var reqs = port.Requests();
            Assert.Single(reqs);
            Assert.Equal("init", (string)reqs[0]["op"]);
            Assert.False(init.IsCompleted);
        }

        [Fact(DisplayName = "answers settle inside Mp.Receive, on the caller's thread: the Task is complete when Receive returns")]
        public void SettlesInsideReceive()
        {
            var port = Welcomed();
            var init = Mp.InitAsync();
            var id = (string)port.Requests()[0]["id"];
            Mp.Receive(Answer(id, "\"ok\":true,\"value\":{\"available\":true,\"player\":{\"id\":\"PLAYERAAAAAAAAAAAAAA\",\"name\":\"Ada\",\"guest\":false,\"signedIn\":true,\"isOwner\":false},\"launch\":null,\"host\":{\"kind\":\"site\",\"origin\":\"https://x.test\"},\"capabilities\":[],\"modes\":[]}"));
            var session = Done.Value(init);
            Assert.True(session.Available);
            Assert.Equal("Ada", session.Player.Name);
            Assert.Equal("2.0.0", session.Sdk);
        }

        [Fact(DisplayName = "a call with an argument that can't be right never throws: it is a faulted Task with BAD_REQUEST, and nothing is asked")]
        public void RefusalsAreFaultedTasks()
        {
            var port = Welcomed();
            var init = Mp.InitAsync();
            Mp.Receive(Answer((string)port.Requests()[0]["id"], "\"ok\":true,\"value\":{\"available\":true,\"player\":{\"id\":\"PLAYERAAAAAAAAAAAAAA\",\"name\":\"Ada\",\"guest\":false,\"signedIn\":true,\"isOwner\":false},\"launch\":null,\"host\":{\"kind\":\"site\",\"origin\":\"https://x.test\"},\"capabilities\":[],\"modes\":[]}"));
            int before = port.Posted.Count;
            Func<Task>[] calls =
            {
                () => Mp.JoinRoomAsync(null), () => Mp.CreateRoomAsync(null), () => Mp.CreateRoomAsync(new CreateRoom()), () => Mp.QuickPlayAsync(null),
                () => Mp.JoinServerAsync(null), () => Mp.BlockAsync(null), () => Mp.BlockAsync(""), () => Mp.UnblockAsync("x"),
                () => Mp.ListRoomsAsync(new ListRooms { Limit = 0 }), () => Mp.CountAsync("a b"),
                () => Mp.CreateRoomAsync(new CreateRoom { Mode = "duel", Meta = new System.Collections.Generic.Dictionary<string, object> { ["__proto__"] = 1.0 } }),
            };
            foreach (var call in calls)
            {
                Task t = null;
                try
                {
                    t = call();
                }
                catch (Exception e)
                {
                    Assert.Fail("threw instead of a faulted Task: " + e);
                }
                Assert.Equal("BAD_REQUEST", Refusal(t).Code);
            }
            Assert.Equal(before, port.Posted.Count);
        }

        [Fact(DisplayName = "Detach forgets everything; a new port's InitAsync asks again")]
        public void DetachForgets()
        {
            var first = Welcomed();
            Mp.InitAsync();
            Mp.Detach();
            var second = Welcomed();
            Mp.InitAsync();
            Assert.Single(second.Requests());
            Assert.Null(Room.Code);
            Assert.False(Room.IsHost);
            Assert.Empty(Room.Players);
        }

        [Fact(DisplayName = "(b): Loaded tells the page once through the port; InitAsync settling tells it too, once in all")]
        public void LoadedOnce()
        {
            var port = Welcomed();
            Mp.Loaded();
            Mp.Loaded();
            var init = Mp.InitAsync();
            Mp.Receive(Answer((string)port.Requests()[0]["id"], "\"ok\":true,\"value\":{\"available\":false,\"reason\":\"off\"}"));
            Assert.True(init.IsCompletedSuccessfully);
            Assert.Equal(1, port.Loaded);
        }
    }
}
