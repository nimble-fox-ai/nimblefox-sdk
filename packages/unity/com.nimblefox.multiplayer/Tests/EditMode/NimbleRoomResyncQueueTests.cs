// Tests: nimble room resync queue.

using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using NUnit.Framework;

namespace NimbleFox.Multiplayer.Tests
{
    public class NimbleRoomResyncQueueTests
    {
        RoomRig rig;
        int ready;
        int playersAtReady;

        void OnReady()
        {
            ready++;
            playersAtReady = NimbleRoom.Players.Count;
        }

        [SetUp]
        public void SetUp()
        {
            rig = new RoomRig();
            ready = 0;
            playersAtReady = -1;
            NimbleRoom.OnReady += OnReady;
        }

        [TearDown]
        public void TearDown()
        {
            NimbleRoom.OnReady -= OnReady;
            rig.Dispose();
        }

        static List<string> Pids() => NimbleRoom.Players.Select(p => p.Pid).ToList();

        const string TicketType = "nf:room:ticket";
        const string ResyncType = "nf:room:resync";
        const string Closed = "{\"type\":\"nfmp:socket\",\"state\":\"closed\",\"code\":1006}";
        const string Open = "{\"type\":\"nfmp:socket\",\"state\":\"open\"}";

        static string Ticket(string id) =>
            $"{{\"type\":\"nf:room:ticket\",\"protocol\":1,\"requestId\":\"{id}\",\"url\":\"wss://rooms.test/r1\",\"protocols\":[\"nf-mp-v1\",\"t\"],\"expiresAt\":1}}";

        static string RateLimited(string requestId, int retryAfterMs) =>
            $"{{\"type\":\"nf:room:error\",\"protocol\":1,\"code\":\"RATE_LIMITED\",\"retryable\":true,\"retryAfterMs\":{retryAfterMs}{(requestId == null ? "" : $",\"requestId\":\"{requestId}\"")}}}";

        /// <summary>
        /// A settable bool of LoopbackTransport, by reflection so the assembly compiles before it exists. contract:
        /// <c>SocketConnecting</c> (public settable bool, false by default) stands for a direct socket on its way (the
        /// .jslib's readyState CONNECTING), as <c>SocketOpen</c> stands for an open one.
        /// </summary>
        static void SetLoop(LoopbackTransport loop, string name, bool value)
        {
            var property = typeof(LoopbackTransport).GetProperty(name, BindingFlags.Public | BindingFlags.Instance);
            Assert.That(property != null && property.CanWrite && property.PropertyType == typeof(bool), Is.True,
                $"LoopbackTransport has a public settable bool {name} (the direct socket's state NimbleRoom reads on a resync)");
            property.SetValue(loop, value);
        }

        /// <summary>How long after now until the game asks for a ticket again (−1: not within <paramref name="withinMs"/>).</summary>
        double TimeToNextTicket(double withinMs = 60_000)
        {
            int before = rig.SentOf(TicketType).Count;
            double from = rig.Now;
            while (rig.Now - from < withinMs)
            {
                rig.Now += 20;
                rig.Pump();
                if (rig.SentOf(TicketType).Count > before) return rig.Now - from;
            }
            return -1;
        }

        /// <summary>Steps the clock in 20 ms pumps until <paramref name="ms"/> after <paramref name="from"/>, or until <paramref name="stop"/>.</summary>
        void StepUntil(double from, double ms, System.Func<bool> stop = null)
        {
            while (rig.Now - from < ms && (stop == null || !stop()))
            {
                rig.Now += 20;
                rig.Pump();
            }
        }

        /// <summary>Hidden: the platform says <paramref name="said"/>, then the queue overflows; visible again, pumped out.</summary>
        void HiddenOverflow(params string[] said)
        {
            rig.Loop.Visible = false;
            rig.Pump();
            foreach (var json in said) rig.Say(json);
            rig.Overflow();
            rig.Loop.Visible = true;
            rig.PumpAll();
        }

        /// <summary>Direct mode: welcome, Quick play's connecting, and the game's ticket request; returns its requestId.</summary>
        string DirectAskingForTicket()
        {
            rig.Say(RoomRig.Welcome("direct"));
            rig.Say(RoomRig.Status("connecting"));
            rig.Pump();
            var id = (string)rig.SentOf(TicketType).Last()["requestId"];
            Assert.That(id, Is.Not.Null.And.Not.Empty);
            return id;
        }

        // ---- a refresh that is the first sight of the room ----

        [Test(Description = "the overflow dropped the connection's own status and joined (bridge mode); the resync's joined {requestId} arrives while not in a room and raises OnReady once, after the roster; a later refresh in the room raises none")]
        public void FirstSightRefreshRaisesOnReadyOnce()
        {
            rig.Say(RoomRig.Welcome("bridge"));
            rig.Say(RoomRig.Status("connecting"));
            rig.Pump();
            HiddenOverflow(RoomRig.Status("joined"), RoomRig.Joined(new[] { "pA", "pB" }));
            Assert.That(NimbleRoom.InRoom, Is.False, "the connection's own joined went with the overflow");
            Assert.That(ready, Is.EqualTo(0));
            var id = (string)rig.SentOf(ResyncType).Single()["requestId"];

            rig.Say(RoomRig.Status("joined", requestId: id));
            rig.Say(RoomRig.Joined(new[] { "pA", "pB" }, requestId: id));
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.True);
            Assert.That(Pids(), Is.EqualTo(new List<string> { "pA", "pB" }));
            Assert.That(ready, Is.EqualTo(1), "the refresh is the game's first sight of the room: OnReady, once");
            Assert.That(playersAtReady, Is.EqualTo(2), "raised after the roster is in");

            HiddenOverflow();
            var again = (string)rig.SentOf(ResyncType).Last()["requestId"];
            Assert.That(again, Is.Not.EqualTo(id));
            rig.Say(RoomRig.Joined(new[] { "pA", "pB" }, requestId: again));
            rig.Pump();
            Assert.That(ready, Is.EqualTo(1), "a refresh while in the room raises no OnReady");
        }

        [Test(Description = "a first-sight refresh keeps the up seqs (-: keeping them is the safe direction); a new connection's joined still restarts them")]
        public void FirstSightRefreshKeepsTheUpSeqs()
        {
            rig.Say(RoomRig.Welcome("bridge"));
            rig.Say(RoomRig.Joined(new[] { "pA", "pB" }));
            rig.Pump();
            Assert.That(ready, Is.EqualTo(1));
            Assert.That(rig.SendReliable(3), Is.EqualTo(1u));
            Assert.That(rig.SendReliable(3), Is.EqualTo(2u));
            rig.Say("{\"type\":\"nf:room:left\",\"protocol\":1,\"reason\":\"room-closed\"}");
            rig.Say(RoomRig.Status("connecting"));
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.False);

            HiddenOverflow(RoomRig.Status("joined"), RoomRig.Joined(new[] { "pA", "pC" }));
            var id = (string)rig.SentOf(ResyncType).Last()["requestId"];
            rig.Say(RoomRig.Joined(new[] { "pA", "pC" }, requestId: id));
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.True);
            Assert.That(ready, Is.EqualTo(2), "OnReady for the room the refresh showed");
            Assert.That(rig.SendReliable(3), Is.EqualTo(3u), "the up seqs go on: a refresh never restarts them");

            rig.Say(RoomRig.Joined(new[] { "pA", "pC" }));
            rig.Pump();
            Assert.That(rig.SendReliable(3), Is.EqualTo(1u), "a new connection's joined restarts them at 1");
        }

        [Test(Description = "direct mode, the socket opened while hidden and its joined went with the overflow: the kept open notice, the resync on the open socket, and its answer raises OnReady once; no ticket is asked for again")]
        [Ignore("direct mode was removed in SDK 2.0")]
        public void DirectFirstSightRefreshRaisesOnReady()
        {
            var ticket = DirectAskingForTicket();
            HiddenOverflow(Ticket(ticket), Open, RoomRig.Joined(new[] { "pA", "pB" }));
            var asked = rig.SentOf(ResyncType);
            Assert.That(asked.Count, Is.EqualTo(1), "the socket is open: the room host is asked");
            rig.Say(RoomRig.Joined(new[] { "pA", "pB" }, requestId: (string)asked[0]["requestId"]));
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.True);
            Assert.That(ready, Is.EqualTo(1), "OnReady once");
            Assert.That(TimeToNextTicket(), Is.EqualTo(-1.0), "no new ticket: the socket is fine");
        }

        // ---- direct mode, the ticket retry and a socket still connecting ----

        [Test(Description = "the resync found the socket not open (its ticket's answer went with the overflow, the socket was on its way) and armed the ticket retry; the socket then opens and joins, so Joined clears that retry: when the socket closes half a second later, the ticket is asked for about 1 s after the close (the backoff's first step), not when the stale retry falls due")]
        [Ignore("direct mode was removed in SDK 2.0")]
        public void JoinedClearsAnArmedTicketRetry()
        {
            var ticket = DirectAskingForTicket();
            SetLoop(rig.Loop, "SocketOpen", false);
            HiddenOverflow(Ticket(ticket));
            Assert.That(NimbleRoom.InRoom, Is.False);
            Assert.That(rig.SentOf(ResyncType), Is.Empty, "nothing to ask a socket that isn't open");

            rig.Say(Open);
            rig.Say(RoomRig.Joined(new[] { "pA", "pB" }));
            SetLoop(rig.Loop, "SocketOpen", true);
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.True, "the socket joined");
            Assert.That(ready, Is.EqualTo(1));
            Assert.That(TimeToNextTicket(500), Is.EqualTo(-1.0), "in the room: no ticket");

            rig.Say(Closed);
            SetLoop(rig.Loop, "SocketOpen", false);
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.False);
            double wait = TimeToNextTicket();
            Assert.That(wait, Is.InRange(800.0, 1300.0),
                $"a new ticket about 1 s after the close ({wait} ms): the retry the resync armed before the joined must not fire (Joined clears it)");
        }

        [Test(Description = "a resync while the direct socket is still connecting doesn't count as closed: no resync, no ticket retry; the socket's notice and joined then raise OnReady, nothing reconnects, and a later close asks for a ticket after about 1 s as usual")]
        [Ignore("direct mode was removed in SDK 2.0")]
        public void ConnectingIsNotClosed()
        {
            var ticket = DirectAskingForTicket();
            SetLoop(rig.Loop, "SocketOpen", false);
            SetLoop(rig.Loop, "SocketConnecting", true);
            HiddenOverflow(Ticket(ticket));
            Assert.That(rig.SentOf(ResyncType), Is.Empty, "nothing to ask a socket that isn't open yet");
            Assert.That(TimeToNextTicket(5_000), Is.EqualTo(-1.0), "connecting isn't closed: no ticket retry is armed");

            rig.Say(Open);
            rig.Say(RoomRig.Joined(new[] { "pA", "pB" }));
            SetLoop(rig.Loop, "SocketConnecting", false);
            SetLoop(rig.Loop, "SocketOpen", true);
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.True);
            Assert.That(ready, Is.EqualTo(1), "the socket's own joined: OnReady once");
            Assert.That(TimeToNextTicket(), Is.EqualTo(-1.0), "nothing reconnects");

            rig.Say(Closed);
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.False);
            double wait = TimeToNextTicket();
            Assert.That(wait, Is.InRange(800.0, 1300.0), $"the socket closed later: a new ticket after about 1 s ({wait} ms), the pending ticket state cleared by Joined");
        }

        // ----, R side: the refused resync is retried ----

        [Test(Description = "a resync refused RATE_LIMITED {requestId, retryAfterMs} is sent again once retryAfterMs has passed, not before, again after a second refusal's retryAfterMs, and no more once answered; a RATE_LIMITED for anything else sends no resync")]
        public void RateLimitedResyncIsRetriedAfterRetryAfterMs()
        {
            rig.Say(RoomRig.Welcome("bridge"));
            rig.Say(RoomRig.Joined(new[] { "pA", "pB" }));
            rig.Pump();
            HiddenOverflow(RoomRig.Player("leave", "pB", 1, "left"));
            System.Func<int> asked = () => rig.SentOf(ResyncType).Count;
            Assert.That(asked(), Is.EqualTo(1));
            var first = (string)rig.SentOf(ResyncType).Last()["requestId"];

            rig.Say(RateLimited(first, 800));
            rig.Pump();
            double t0 = rig.Now;
            StepUntil(t0, 760);
            Assert.That(asked(), Is.EqualTo(1), "not before retryAfterMs");
            StepUntil(t0, 1500, () => asked() > 1);
            Assert.That(asked(), Is.EqualTo(2), "sent again once retryAfterMs passed");
            Assert.That(rig.Now - t0, Is.InRange(800.0, 1300.0), $"soon after the 800 ms ({rig.Now - t0} ms)");
            var second = (string)rig.SentOf(ResyncType).Last()["requestId"];
            Assert.That(second, Is.Not.Null.And.Not.Empty);

            rig.Say(RateLimited(second, 2000));
            rig.Pump();
            double t1 = rig.Now;
            StepUntil(t1, 1960);
            Assert.That(asked(), Is.EqualTo(2), "the second refusal's 2,000 ms");
            StepUntil(t1, 2700, () => asked() > 2);
            Assert.That(asked(), Is.EqualTo(3), "then once more");
            var third = (string)rig.SentOf(ResyncType).Last()["requestId"];

            rig.Say(RoomRig.Status("joined", requestId: third));
            rig.Say(RoomRig.Joined(new[] { "pA" }, requestId: third));
            rig.Pump();
            Assert.That(Pids(), Is.EqualTo(new List<string> { "pA" }), "the answer refreshed the roster");
            double t2 = rig.Now;
            StepUntil(t2, 10_000);
            Assert.That(asked(), Is.EqualTo(3), "answered: no more resyncs");

            rig.Say(RateLimited("other1", 100));
            rig.Say(RateLimited(null, 100));
            rig.Say(RateLimited(first, 100)); // an old resync's, already superseded and answered
            rig.Pump();
            StepUntil(rig.Now, 3_000);
            Assert.That(asked(), Is.EqualTo(3), "a RATE_LIMITED for anything but the resync waiting for its answer sends none");
        }
    }
}
