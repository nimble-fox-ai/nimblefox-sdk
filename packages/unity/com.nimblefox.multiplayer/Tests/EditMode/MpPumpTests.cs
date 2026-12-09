// Tests: mp pump.

using System.Collections.Generic;
using System.Threading.Tasks;
using NUnit.Framework;
using UnityEngine;

namespace NimbleFox.Multiplayer.Tests
{
    public class MpPumpTests
    {
        const string Welcome = "{\"type\":\"nf:room:welcome\",\"protocol\":1,\"you\":{\"pid\":\"PLAYERAAAAAAAAAAAAAA\",\"slot\":0,\"name\":\"Ada\",\"color\":0,\"you\":true,\"guest\":false},\"limits\":{\"maxMessageBytes\":16384,\"maxMessagesPerSecond\":60,\"maxInputHz\":60,\"tickHz\":20,\"maxPlayers\":8},\"features\":{\"chatBubbles\":false,\"emotes\":[],\"spectating\":false},\"transport\":\"bridge\"}";
        const string Session = "{\"available\":true,\"player\":{\"id\":\"PLAYERAAAAAAAAAAAAAA\",\"name\":\"Ada\",\"guest\":false,\"signedIn\":true,\"isOwner\":false},\"launch\":null,\"host\":{\"kind\":\"site\",\"origin\":\"https://x.test\"},\"capabilities\":[],\"modes\":[]}";
        const string Joined = "{\"type\":\"nf:room:joined\",\"protocol\":1,\"room\":{\"id\":\"room-k7qf\",\"mode\":\"duel\",\"region\":\"ams\",\"spectator\":false,\"hostPid\":\"PLAYERAAAAAAAAAAAAAA\"},\"you\":{\"pid\":\"PLAYERAAAAAAAAAAAAAA\",\"seat\":0},\"players\":[{\"pid\":\"PLAYERAAAAAAAAAAAAAA\",\"slot\":0,\"name\":\"Ada\",\"color\":0,\"you\":true,\"guest\":false}],\"serverTime\":50000,\"shared\":{},\"revs\":{},\"states\":{}}";

        double now = 10_000;
        LoopbackTransport loop;
        readonly List<IDictionary<string, object>> sent = new List<IDictionary<string, object>>();

        [SetUp]
        public void SetUp()
        {
            now = 10_000;
            sent.Clear(); // NUnit keeps one instance for every test of the fixture
            loop = new LoopbackTransport(() => now);
            MpPump.Start(loop);
        }

        [TearDown]
        public void TearDown()
        {
            MpPump.Stop();
            foreach (var pump in Object.FindObjectsByType<NimbleNetPump>(FindObjectsSortMode.None)) Object.DestroyImmediate(pump.gameObject);
        }

        void Pump()
        {
            NimbleNetPump.Instance.Pump();
            while (loop.TryTakeSentText(out var json))
            {
                Assert.That(NetJson.TryParse(json, out var value) && value is IDictionary<string, object>, Is.True, json);
                sent.Add((IDictionary<string, object>)value);
            }
        }

        List<IDictionary<string, object>> Requests() => sent.FindAll(m => m["type"] as string == "nf:mp:req");

        void Answer(int request, string body)
        {
            loop.DeliverText("{\"type\":\"nf:mp:res\",\"protocol\":1,\"id\":\"" + Requests()[request]["id"] + "\"," + body + "}");
            Pump();
        }

        MpSession Init()
        {
            loop.DeliverText(Welcome);
            var init = Mp.InitAsync();
            Pump();
            Assert.That(Requests().Count, Is.EqualTo(1), "init asks once, after the welcome the pump delivered");
            Answer(0, "\"ok\":true,\"value\":" + Session);
            Assert.That(init.IsCompleted, Is.True, "settled inside the pump's dispatch");
            return init.Result;
        }

        [Test(Description = "MpPump hands the pump's messages to Mp.Receive: the welcome, then init's answer, settled on the pump")]
        public void InitOnThePump()
        {
            var session = Init();
            Assert.That(session.Available, Is.True);
            Assert.That(session.Player.Name, Is.EqualTo("Ada"));
            Assert.That(session.Sdk, Is.EqualTo("2.0.0"));
        }

        [Test(Description = "a seat through Mp and its joined raise Room.OnReady on the pump; Room's own messages go out as the transport's text")]
        public void SeatAndPlayOnThePump()
        {
            Init();
            RoomInfo ready = null;
            System.Action<RoomInfo> onReady = info => ready = info;
            Room.OnReady += onReady;
            try
            {
                var room = Mp.CreateRoomAsync(new CreateRoom { Mode = "duel" });
                Pump();
                Assert.That(Requests()[1]["op"], Is.EqualTo("createRoom"));
                Answer(1, "\"ok\":true,\"value\":{\"roomId\":\"room-k7qf\",\"code\":\"K7QF\",\"mode\":\"duel\",\"access\":\"private\",\"maxPlayers\":2,\"region\":\"ams\",\"isHost\":true,\"inviteUrl\":\"https://x.test/?room=K7QF\"}");
                Assert.That(room.IsCompleted && room.Result.Code == "K7QF", Is.True);
                loop.DeliverText(Joined);
                Pump();
                Assert.That(ready, Is.Not.Null, "OnReady on the pump");
                Assert.That(ready.RoomId, Is.EqualTo("room-k7qf"));
                Assert.That(Room.Code, Is.EqualTo("K7QF"));
                Assert.That(Room.IsHost, Is.True);
                Assert.That(Room.Send("tap", new Dictionary<string, object> { ["n"] = 1.0 }).Ok, Is.True);
                Pump();
                Assert.That(sent.Exists(m => m["type"] as string == "nf:room:send" && m["event"] as string == "tap"), Is.True, "the event went out on the transport");
            }
            finally
            {
                Room.OnReady -= onReady;
            }
        }

        [Test(Description = "Mp.Tick runs after each pump: a request the page never answers fails TIMEOUT after 30 s of the transport's clock")]
        public void TickRunsOnThePump()
        {
            Init();
            Task<PlayerCount> count = Mp.CountAsync();
            Pump();
            now += 29_000;
            Pump();
            Assert.That(count.IsCompleted, Is.False);
            now += 1_100;
            Pump();
            Assert.That(count.IsFaulted, Is.True);
            Assert.That(((NimbleException)count.Exception.InnerException).Code, Is.EqualTo("TIMEOUT"));
        }

        [Test(Description = "in the Editor the copy is the page's (the.jslib's clipboard is WebGL's): CopyInviteAsync asks the shell")]
        public void CopyAsksThePageInTheEditor()
        {
            Init();
            Mp.CreateRoomAsync(new CreateRoom { Mode = "duel" });
            Pump();
            Answer(1, "\"ok\":true,\"value\":{\"roomId\":\"room-k7qf\",\"code\":\"K7QF\",\"mode\":\"duel\",\"access\":\"private\",\"maxPlayers\":2,\"region\":\"ams\",\"isHost\":true,\"inviteUrl\":\"https://x.test/?room=K7QF\"}");
            loop.DeliverText(Joined);
            Pump();
            var copy = Room.CopyInviteAsync();
            Pump();
            Assert.That(Requests()[2]["op"], Is.EqualTo("copyInvite"));
            Answer(2, "\"ok\":true,\"value\":{\"copied\":true,\"url\":\"https://x.test/?room=K7QF\"}");
            Assert.That(copy.IsCompleted && copy.Result.Copied, Is.True);
        }

        [Test(Description = "MpPump.Stop detaches Mp (unsupported-host) and leaves the pump without its transport")]
        public void StopDetaches()
        {
            MpPump.Stop();
            var session = Mp.InitAsync();
            Assert.That(session.IsCompleted && !session.Result.Available && session.Result.Reason == "unsupported-host", Is.True);
            Assert.That(NimbleNetPump.Instance.Transport, Is.Null);
        }
    }
}
