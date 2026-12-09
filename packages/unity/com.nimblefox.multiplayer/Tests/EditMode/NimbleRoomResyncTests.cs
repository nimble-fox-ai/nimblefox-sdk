// Tests: nimble room resync.

using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using NUnit.Framework;

namespace NimbleFox.Multiplayer.Tests
{
    public class NimbleRoomResyncTests
    {
        RoomRig rig;

        [SetUp] public void SetUp() => rig = new RoomRig();
        [TearDown] public void TearDown() => rig.Dispose();

        static List<string> Pids() => NimbleRoom.Players.Select(p => p.Pid).ToList();

        const string TicketType = "nf:room:ticket";
        const string Closed = "{\"type\":\"nfmp:socket\",\"state\":\"closed\",\"code\":1006}";
        const string Open = "{\"type\":\"nfmp:socket\",\"state\":\"open\"}";

        static string Ticket(string id) =>
            $"{{\"type\":\"nf:room:ticket\",\"protocol\":1,\"requestId\":\"{id}\",\"url\":\"wss://rooms.test/r1\",\"protocols\":[\"nf-mp-v1\",\"t\"],\"expiresAt\":1}}";

        /// <summary>
        /// <c>LoopbackTransport.SocketOpen</c> (a public settable bool, true by default) stands for the direct
        /// socket's state, which NimbleRoom reads from the transport on a resync (the WebGL DirectTransport reads the
        /// .jslib's socket). Reflection keeps the rest of this assembly compiling until it exists.
        /// </summary>
        static void SetSocketOpen(LoopbackTransport loop, bool open)
        {
            var property = typeof(LoopbackTransport).GetProperty("SocketOpen", BindingFlags.Public | BindingFlags.Instance);
            Assert.That(property != null && property.CanWrite && property.PropertyType == typeof(bool), Is.True,
                "LoopbackTransport has a public settable bool SocketOpen (the direct socket's state NimbleRoom reads on a resync)");
            property.SetValue(loop, open);
        }

        void JoinDirect(params string[] pids)
        {
            rig.Say(RoomRig.Welcome("direct"));
            rig.Say(RoomRig.Status("connecting"));
            rig.Pump();
            var id = (string)rig.SentOf(TicketType).Last()["requestId"];
            rig.Say(Ticket(id));
            rig.Say(Open);
            rig.Say(RoomRig.Joined(pids));
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.True);
            Assert.That(NimbleRoom.Transport, Is.EqualTo("direct"));
        }

        /// <summary>How long after now until the game asks for a ticket again (−1: not within 60 s).</summary>
        double TimeToNextTicket()
        {
            int before = rig.SentOf(TicketType).Count;
            double from = rig.Now;
            while (rig.Now - from < 60_000)
            {
                rig.Now += 20;
                rig.Pump();
                if (rig.SentOf(TicketType).Count > before) return rig.Now - from;
            }
            return -1;
        }

        // ---- C-2: the socket's notice and the socket's state ----

        [Test(Description = " C-2: the Loopback queue (NetInboundQueue, the.jslib's policy in C#) keeps the socket's own notice through an overflow: Resync, then the newest nfmp:socket, then what came after")]
        [Ignore("direct mode was removed in SDK 2.0")]
        public void OverflowKeepsTheSocketNotice()
        {
            var loop = new LoopbackTransport(() => 0);
            loop.Visible = false;
            loop.DeliverText(Open);
            loop.DeliverText(Closed);
            loop.DeliverText("{\"type\":\"nf:room:player\",\"protocol\":1,\"event\":\"leave\",\"player\":{\"pid\":\"pB\"}}");
            for (uint i = 1; i <= 2600; i++)
            {
                var f = Frames.Numbered(i, extra: 1000);
                loop.Deliver(f, 0, f.Length);
            }
            loop.Visible = true;
            var buffer = new byte[4096];
            var got = new List<string>();
            for (int i = 0; i < 4000; i++)
            {
                int n = loop.Poll(buffer, out var kind);
                if (kind == NetInbound.None) break;
                got.Add(kind == NetInbound.Text ? System.Text.Encoding.UTF8.GetString(buffer, 0, n) : kind.ToString());
            }
            Assert.That(got.Count, Is.GreaterThan(2));
            Assert.That(got[0], Is.EqualTo("Resync"), "the resync first");
            Assert.That(got[1], Is.EqualTo(Closed), "then the newest socket notice, kept through the overflow");
            Assert.That(got.Count(x => x.Contains("nfmp:socket")), Is.EqualTo(1), "only the newest");
            Assert.That(got.Any(x => x.Contains("nf:room:player")), Is.False, "the room's messages went with the rest");
            Assert.That(got.Skip(2).All(x => x == "Frame"), Is.True, "after it, only what came after the overflow");
        }

        [Test(Description = " C-2: in direct mode the socket closed while hidden and the queue overflowed: the kept notice takes NimbleRoom out of the room and the ticket is asked for again after about 1 s")]
        [Ignore("direct mode was removed in SDK 2.0")]
        public void DirectOverflowKeepsTheClosedNoticeAndReconnects()
        {
            JoinDirect("pA", "pB");
            rig.Loop.Visible = false;
            rig.Pump();
            rig.Say(Closed);
            rig.Overflow();
            rig.Loop.Visible = true;
            rig.PumpAll();
            Assert.That(NimbleRoom.InRoom, Is.False, "the socket closed: not in a room (the notice survived the overflow)");
            double wait = TimeToNextTicket();
            Assert.That(wait, Is.InRange(800.0, 1300.0), $"a new ticket after about 1 s ({wait} ms)");
        }

        [Test(Description = " C-2: in direct mode, on the resync NimbleRoom reads the socket's state from the transport: closed (its notice lost), it leaves the room, sends no resync and asks for a ticket again after about 1 s")]
        [Ignore("direct mode was removed in SDK 2.0")]
        public void DirectResyncReadsAClosedSocketAndReconnects()
        {
            JoinDirect("pA", "pB");
            rig.Loop.Visible = false;
            rig.Pump();
            rig.Overflow(); // no notice reaches the game: only the transport knows the socket closed
            SetSocketOpen(rig.Loop, false);
            rig.Loop.Visible = true;
            rig.PumpAll();
            Assert.That(NimbleRoom.InRoom, Is.False, "the socket is closed: not in a room");
            Assert.That(rig.SentOf("nf:room:resync"), Is.Empty, "nothing to ask a closed socket");
            double wait = TimeToNextTicket();
            Assert.That(wait, Is.InRange(800.0, 1300.0), $"a new ticket after about 1 s ({wait} ms)");
        }

        [Test(Description = " C-2: in direct mode with the socket open, the resync asks the room host (nf:room:resync with a requestId); its joined refreshes the roster without a new ticket")]
        [Ignore("direct mode was removed in SDK 2.0")]
        public void DirectResyncWithTheSocketOpenAsksTheRoom()
        {
            JoinDirect("pA", "pB", "pC");
            SetSocketOpen(rig.Loop, true);
            rig.Loop.Visible = false;
            rig.Pump();
            rig.Say(RoomRig.Player("leave", "pB", 1, "left"));
            rig.Overflow();
            rig.Loop.Visible = true;
            rig.PumpAll();
            var asked = rig.SentOf("nf:room:resync");
            Assert.That(asked.Count, Is.EqualTo(1), "one nf:room:resync");
            var id = asked[0]["requestId"] as string;
            Assert.That(id, Is.Not.Null.And.Not.Empty);
            int tickets = rig.SentOf(TicketType).Count;
            rig.Say(RoomRig.Joined(new[] { "pA", "pC" }, requestId: id));
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.True);
            Assert.That(Pids(), Is.EqualTo(new List<string> { "pA", "pC" }));
            Assert.That(rig.LeftPids, Is.EqualTo(new List<string> { "pB" }));
            rig.Now += 5000;
            rig.Pump();
            Assert.That(rig.SentOf(TicketType).Count, Is.EqualTo(tickets), "no new ticket: the socket is fine");
        }

        // ---- player state on a refresh ----

        [Test(Description = " ( 'roster and state'): the refresh's states raise OnPlayerState once per pid with that player's whole state; the status before it sets Status")]
        public void RefreshRaisesPlayerState()
        {
            var seen = new List<string>();
            System.Action<string, IDictionary<string, object>> onState = (pid, patch) =>
                seen.Add(pid + ":" + string.Join(",", patch.OrderBy(kv => kv.Key).Select(kv => kv.Key + "=" + NetJson.Stringify(kv.Value))));
            NimbleRoom.OnPlayerState += onState;
            try
            {
                rig.Say(RoomRig.Welcome("bridge"));
                rig.Say(RoomRig.Joined(new[] { "pA", "pB", "pC" }));
                rig.Pump();
                rig.Say(RoomRig.Status("reconnecting"));
                rig.Loop.Visible = false;
                rig.Pump();
                rig.Overflow();
                rig.Loop.Visible = true;
                rig.PumpAll();
                var id = (string)rig.SentOf("nf:room:resync").Single()["requestId"];
                seen.Clear();
                var answer = RoomRig.Joined(new[] { "pA", "pB", "pC" }, requestId: id);
                answer = answer.Substring(0, answer.Length - 1) + ",\"shared\":{},\"revs\":{},\"states\":{\"pB\":{\"hp\":3,\"x\":1.5},\"pC\":{\"hp\":5}}}";
                rig.Say(RoomRig.Status("joined", requestId: id));
                rig.Say(answer);
                rig.Pump();
                Assert.That(NimbleRoom.Status, Is.EqualTo("joined"), "the answer's status first: no longer reconnecting");
                Assert.That(seen.OrderBy(x => x).ToList(), Is.EqualTo(new List<string> { "pB:hp=3,x=1.5", "pC:hp=5" }), "each player's state, once");
            }
            finally
            {
                NimbleRoom.OnPlayerState -= onState;
            }
        }

        // ---- L-b: the jitter after the cap ----

        [Test(Description = " L-b: at the 30 s cap the ticket retries still spread (jitter applied after the cap): within about 27–33 s, some above 30 s, not all the same")]
        [Ignore("direct mode was removed in SDK 2.0")]
        public void TicketRetryJitterSurvivesTheCap()
        {
            rig.Say(RoomRig.Welcome("direct"));
            rig.Say(RoomRig.Status("connecting"));
            rig.Pump();
            var gaps = new List<double>();
            for (int k = 0; k < 18; k++)
            {
                var id = (string)rig.SentOf(TicketType).Last()["requestId"];
                rig.Say(Ticket(id));
                rig.Say(Closed);
                rig.Pump();
                double wait = TimeToNextTicket();
                Assert.That(wait, Is.GreaterThan(0), $"retry {k + 1} came");
                gaps.Add(wait);
            }
            var capped = gaps.Skip(6).ToList(); // 1, 2, 4, 8, 16 s, then the cap
            TestContext.WriteLine("gaps at the cap (ms): " + string.Join(", ", capped));
            Assert.That(capped.All(g => g >= 26_900 && g <= 33_100), Is.True, "each about 30 s ± 10 %");
            Assert.That(capped.Max(), Is.GreaterThan(30_100), "some above 30 s: the jitter isn't clipped by the cap");
            Assert.That(capped.Max() - capped.Min(), Is.GreaterThan(1_000), "spread, not clumped at 30 s");
        }
    }
}
