// Tests: room support.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using NUnit.Framework;
using UnityEngine;

namespace NimbleFox.Multiplayer.Tests
{
    internal sealed class RoomRig : IDisposable
    {
        /// <summary>The transport's clock (ms): what <see cref="ITransport.NowMs"/> reads.</summary>
        public double Now = 10_000;

        public readonly LoopbackTransport Loop;

        /// <summary>Every control message the game sent, parsed, oldest first.</summary>
        public readonly List<IDictionary<string, object>> Sent = new List<IDictionary<string, object>>();

        public readonly List<string> JoinedPids = new List<string>();
        public readonly List<string> LeftPids = new List<string>();
        public readonly List<string> LeftReasons = new List<string>();

        public RoomRig()
        {
            Loop = new LoopbackTransport(() => Now);
            NimbleRoom.OnPlayerJoined += OnJoined;
            NimbleRoom.OnPlayerLeft += OnPlayerLeft;
            NimbleRoom.OnLeft += OnLeft;
            NimbleRoom.Start(Loop);
        }

        void OnJoined(NetPlayer p) => JoinedPids.Add(p.Pid);
        void OnPlayerLeft(NetPlayer p, string reason) => LeftPids.Add(p.Pid);
        void OnLeft(string reason) => LeftReasons.Add(reason);

        /// <summary>The platform says <paramref name="json"/> (a control message).</summary>
        public void Say(string json) => Loop.DeliverText(json);

        /// <summary>One frame of the network pump (what its Update does), then what the game sent is collected.</summary>
        public void Pump()
        {
            NimbleNetPump.Instance.Pump();
            while (Loop.TryTakeSentText(out var json))
            {
                Assert.That(NetJson.TryParse(json, out var value) && value is IDictionary<string, object>, Is.True, $"the game sent one JSON object: {json}");
                Sent.Add((IDictionary<string, object>)value);
            }
        }

        public List<IDictionary<string, object>> SentOf(string type) => Sent.Where(m => m.TryGetValue("type", out var t) && (t as string) == type).ToList();

        /// <summary>The seq of the next reliable up frame the game sends on <paramref name="channel"/> (through NimbleRoom.SendFrame).</summary>
        public uint SendReliable(int channel)
        {
            var payload = new byte[] { 1, 2, 3, 4 };
            Assert.That(NimbleRoom.SendFrame(2, channel, true, false, payload, 0, payload.Length), Is.True, "in a room, the frame is sent");
            byte[] frame = null;
            while (Loop.TryTakeSent(out var f)) frame = f;
            Assert.That(frame, Is.Not.Null, "an up frame went out");
            return (uint)(frame[4] | frame[5] << 8 | frame[6] << 16 | frame[7] << 24);
        }

        /// <summary>A hidden tab past the 2,000,000-byte queue: everything queued so far is dropped and one resync follows.</summary>
        public void Overflow()
        {
            for (uint i = 1; i <= 2600; i++)
            {
                var f = Frames.Numbered(i, extra: 1000);
                Loop.Deliver(f, 0, f.Length);
            }
        }

        /// <summary>Pumps until the transport has nothing left.</summary>
        public void PumpAll()
        {
            for (int i = 0; i < 200 && Loop.QueuedBytes > 0; i++) Pump();
            Pump();
            Assert.That(Loop.QueuedBytes, Is.EqualTo(0), "drained");
        }

        public static string Num(double v) => v.ToString("R", CultureInfo.InvariantCulture);

        public static string Card(string pid, int slot, bool you) =>
            $"{{\"pid\":\"{pid}\",\"slot\":{slot},\"name\":\"{pid}\",\"color\":{slot % 12},\"you\":{(you ? "true" : "false")},\"guest\":false}}";

        public static string Welcome(string transport, string you = "pA") =>
            $"{{\"type\":\"nf:room:welcome\",\"protocol\":1,\"you\":{Card(you, 0, true)},\"limits\":{{\"maxMessageBytes\":16384,\"maxMessagesPerSecond\":60,\"maxInputHz\":60,\"tickHz\":20,\"maxPlayers\":8}},\"features\":{{\"chatBubbles\":false,\"emotes\":[],\"spectating\":false}},\"transport\":\"{transport}\"}}";

        /// <summary>An <c>nf:room:joined</c> for room r1 with <paramref name="pids"/> (the first is the local player), answering <paramref name="requestId"/> when given.</summary>
        public static string Joined(string[] pids, string requestId = null)
        {
            var cards = string.Join(",", pids.Select((p, i) => Card(p, i, i == 0)));
            var answer = requestId == null ? "" : $",\"requestId\":\"{requestId}\"";
            return $"{{\"type\":\"nf:room:joined\",\"protocol\":1,\"room\":{{\"id\":\"r1\",\"mode\":\"duel\",\"region\":\"ams\",\"spectator\":false}},\"you\":{{\"pid\":\"{pids[0]}\",\"seat\":0}},\"players\":[{cards}],\"serverTime\":1000{answer}}}";
        }

        public static string Player(string evt, string pid, int slot, string reason = null) =>
            $"{{\"type\":\"nf:room:player\",\"protocol\":1,\"event\":\"{evt}\",\"player\":{Card(pid, slot, false)}{(reason == null ? "" : $",\"reason\":\"{reason}\"")}}}";

        public static string Status(string state, string requestId = null) =>
            $"{{\"type\":\"nf:room:status\",\"protocol\":1,\"state\":\"{state}\"{(requestId == null ? "" : $",\"requestId\":\"{requestId}\"")}}}";

        public void Dispose()
        {
            NimbleRoom.OnPlayerJoined -= OnJoined;
            NimbleRoom.OnPlayerLeft -= OnPlayerLeft;
            NimbleRoom.OnLeft -= OnLeft;
            NimbleRoom.Stop();
            foreach (var pump in UnityEngine.Object.FindObjectsByType<NimbleNetPump>(FindObjectsSortMode.None)) UnityEngine.Object.DestroyImmediate(pump.gameObject);
        }
    }

    internal static class UnityMessages
    {
        /// <summary>
        /// Runs <paramref name="component"/>'s per-frame Unity messages (Update, then LateUpdate, whichever it has), as
        /// the player loop does each frame; EditMode doesn't run them by itself.
        /// </summary>
        public static void Frame(MonoBehaviour component)
        {
            bool any = false;
            foreach (var name in new[] { "Update", "LateUpdate" })
            {
                var method = component.GetType().GetMethod(name, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic, null, Type.EmptyTypes, null);
                if (method == null) continue;
                method.Invoke(component, null);
                any = true;
            }
            Assert.That(any, Is.True, $"{component.GetType().Name} has a per-frame Update or LateUpdate");
        }
    }
}
