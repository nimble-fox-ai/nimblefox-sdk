// Tests: nimble room.

using System.Collections.Generic;
using System.Linq;
using NUnit.Framework;

namespace NimbleFox.Multiplayer.Tests
{
    public class NimbleRoomTests
    {
        RoomRig rig;

        [SetUp] public void SetUp() => rig = new RoomRig();
        [TearDown] public void TearDown() => rig.Dispose();

        static List<string> Pids() => NimbleRoom.Players.Select(p => p.Pid).ToList();

        void JoinBridge(params string[] pids)
        {
            rig.Say(RoomRig.Welcome("bridge"));
            rig.Say(RoomRig.Joined(pids));
            rig.Say(RoomRig.Status("joined"));
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.True);
            Assert.That(Pids(), Is.EqualTo(pids.ToList()));
        }

        string TheResyncRequest()
        {
            var asked = rig.SentOf("nf:room:resync");
            Assert.That(asked.Count, Is.EqualTo(1), "after the resync NimbleRoom asked the platform once for the room as it is now (nf:room:resync)");
            Assert.That(asked[0].TryGetValue("protocol", out var protocol) && protocol is double p && p == 1, Is.True, "protocol 1");
            Assert.That(asked[0].TryGetValue("requestId", out var id) ? id as string : null, Is.Not.Null.And.Not.Empty, "with a requestId (NetRequestIds)");
            return (string)asked[0]["requestId"];
        }

        [Test(Description = ": a hidden tab's overflow dropped a leave and a join; after the resync NimbleRoom asks for the room again and the answer corrects the stale roster, raising the difference once")]
        public void OverflowResyncCorrectsAStaleRoster()
        {
            JoinBridge("pA", "pB", "pC");
            rig.Loop.Visible = false;
            rig.Pump();
            rig.Say(RoomRig.Player("leave", "pB", 1, "left"));
            rig.Say(RoomRig.Player("join", "pD", 3));
            rig.Overflow(); // the queue passes 2,000,000 bytes: the leave and the join are dropped with the rest
            rig.Loop.Visible = true;
            rig.PumpAll();
            Assert.That(rig.LeftPids, Is.Empty, "the leave never reached the game");
            Assert.That(rig.JoinedPids, Is.Empty, "nor the join");

            var id = TheResyncRequest();
            rig.Say(RoomRig.Joined(new[] { "pA", "pC", "pD" }, requestId: id)); // the platform: the room as it is now
            rig.Pump();
            Assert.That(Pids(), Is.EqualTo(new List<string> { "pA", "pC", "pD" }), "the roster is the current one");
            Assert.That(NimbleRoom.InRoom, Is.True);
            Assert.That(NimbleRoom.RoomId, Is.EqualTo("r1"));
            Assert.That(rig.LeftPids, Is.EqualTo(new List<string> { "pB" }), "the player who left meanwhile is raised once (OnPlayerLeft)");
            Assert.That(rig.JoinedPids, Is.EqualTo(new List<string> { "pD" }), "the player who joined meanwhile is raised once (OnPlayerJoined); nobody else");
        }

        [Test(Description = "the resync's answer is a refresh of the same connection: reliable up frames go on with their seq, while a new connection's joined restarts it at 1")]
        public void ResyncKeepsTheUpSeq()
        {
            JoinBridge("pA", "pB");
            Assert.That(rig.SendReliable(1), Is.EqualTo(1u));
            Assert.That(rig.SendReliable(1), Is.EqualTo(2u));
            rig.Loop.Visible = false;
            rig.Pump();
            rig.Overflow();
            rig.Loop.Visible = true;
            rig.PumpAll();
            var id = TheResyncRequest();
            rig.Say(RoomRig.Joined(new[] { "pA", "pB" }, requestId: id));
            rig.Pump();
            Assert.That(rig.SendReliable(1), Is.EqualTo(3u), "the same connection: the server would drop a restarted seq as a duplicate");

            rig.Say(RoomRig.Joined(new[] { "pA", "pB" })); // a reconnect: a new connection's joined, no requestId
            rig.Pump();
            Assert.That(rig.SendReliable(1), Is.EqualTo(1u), "a new connection starts again at 1");
        }

        [Test(Description = "the room ended while the tab was hidden and the overflow dropped the left; after the resync the platform's answer leaves the room (InRoom false, Status ended, OnLeft once)")]
        public void OverflowResyncFindsTheRoomEnded()
        {
            JoinBridge("pA", "pB");
            rig.Loop.Visible = false;
            rig.Pump();
            rig.Say(RoomRig.Status("ended"));
            rig.Say("{\"type\":\"nf:room:left\",\"protocol\":1,\"reason\":\"room-closed\"}");
            rig.Overflow();
            rig.Loop.Visible = true;
            rig.PumpAll();
            Assert.That(rig.LeftReasons, Is.Empty, "the left never reached the game");

            var id = TheResyncRequest();
            rig.Say(RoomRig.Status("ended", requestId: id));
            rig.Say($"{{\"type\":\"nf:room:left\",\"protocol\":1,\"reason\":\"room-closed\",\"requestId\":\"{id}\"}}");
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.False);
            Assert.That(NimbleRoom.Status, Is.EqualTo("ended"));
            Assert.That(rig.LeftReasons, Is.EqualTo(new List<string> { "room-closed" }));
        }

        // ---- the direct-mode ticket retry backs off ---------------------------------------------------------

        const string TicketType = "nf:room:ticket";

        /// <summary>Answers the newest ticket request, lets the socket fail, and returns how long until the next request.</summary>
        double FailAndTimeTheRetry()
        {
            var asked = rig.SentOf(TicketType);
            Assert.That(asked, Is.Not.Empty);
            var id = (string)asked.Last()["requestId"];
            rig.Say($"{{\"type\":\"nf:room:ticket\",\"protocol\":1,\"requestId\":\"{id}\",\"url\":\"wss://rooms.test/r1\",\"protocols\":[\"nfmp.1\"]}}");
            rig.Say("{\"type\":\"nfmp:socket\",\"state\":\"closed\",\"code\":1006}");
            rig.Pump();
            double closedAt = rig.Now;
            int before = rig.SentOf(TicketType).Count;
            while (rig.Now - closedAt < 120_000)
            {
                rig.Now += 20;
                rig.Pump();
                if (rig.SentOf(TicketType).Count > before)
                {
                    Assert.That(rig.SentOf(TicketType).Count, Is.EqualTo(before + 1), "one request per retry");
                    return rig.Now - closedAt;
                }
            }
            Assert.Fail("no ticket request within 120 s of the socket closing");
            return 0;
        }

        [Test(Description = "after the direct socket closes the ticket is asked for again after about 1 s, then with a growing backoff that never passes 30 s, and from about 1 s again once a socket got into a room")]
        [Ignore("direct mode was removed in SDK 2.0")]
        public void TicketRetryBacksOff()
        {
            rig.Say(RoomRig.Welcome("direct"));
            rig.Say(RoomRig.Status("connecting"));
            rig.Pump();
            Assert.That(rig.SentOf(TicketType).Count, Is.EqualTo(1), "connecting: the game asks for its ticket");

            var gaps = new List<double>();
            for (int k = 0; k < 7; k++) gaps.Add(FailAndTimeTheRetry());
            TestContext.WriteLine("retry gaps (ms): " + string.Join(", ", gaps));
            Assert.That(gaps[0], Is.InRange(800.0, 1300.0), "the first retry after about 1 s");
            Assert.That(gaps[4], Is.GreaterThanOrEqualTo(4 * 0.8 * gaps[0]), "it backs off: the fifth wait is at least about 4× the first");
            Assert.That(gaps.Max(), Is.LessThanOrEqualTo(30_000 * 1.25 + 20), "never more than 30 s apart (a little jitter allowed)");

            // A socket that opens and joins resets the backoff.
            var id = (string)rig.SentOf(TicketType).Last()["requestId"];
            rig.Say($"{{\"type\":\"nf:room:ticket\",\"protocol\":1,\"requestId\":\"{id}\",\"url\":\"wss://rooms.test/r1\",\"protocols\":[\"nfmp.1\"]}}");
            rig.Say("{\"type\":\"nfmp:socket\",\"state\":\"open\"}");
            rig.Say(RoomRig.Joined(new[] { "pA", "pB" }));
            rig.Pump();
            Assert.That(NimbleRoom.InRoom, Is.True);
            rig.Now += 60_000;
            rig.Pump();
            double reset = FailAndTimeTheRetry();
            Assert.That(reset, Is.LessThanOrEqualTo(1.25 * gaps[0] + 20), "after a socket got into a room the backoff starts again");
        }
    }
}
