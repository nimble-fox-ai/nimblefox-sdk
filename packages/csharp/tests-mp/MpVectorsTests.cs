// Tests: mp vectors.

using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class MpVectorsTests
    {
        public static IEnumerable<object[]> Sdk20 => Ids("sdk-2.0");
        public static IEnumerable<object[]> Servers => Ids("servers");

        static IEnumerable<object[]> Ids(string since) =>
            Oracles.Ops("mp.jsonl", "mp.scenario").Where(v => v.GetProperty("since").GetString() == since).Select(v => new object[] { v.GetProperty("id").GetString() });

        [Theory(DisplayName = "the C# SDK meets each scenario of mp.jsonl: the same port messages, results, events and room as the JS SDK")]
        [MemberData(nameof(Sdk20))]
        public void MeetsM61Scenario(string id) => Check(id);

        [Theory(DisplayName = "the C# SDK meets each scenario of mp.jsonl (servers: serverDecide, saved, updating, migrate)")]
        [MemberData(nameof(Servers))]
        public void MeetsServersScenario(string id) => Check(id);

        static void Check(string id)
        {
            var v = Oracles.ById("mp.jsonl", id);
            var what = id + " " + v.GetProperty("what").GetString();
            var got = Scenario.Run(v);
            Assert.True(got.Problems.Count == 0, what + ": " + string.Join("; ", got.Problems));
            Compare(what, "up", JsonNode.Parse(v.GetProperty("up").GetRawText()), got.Up);
            Compare(what, "results", JsonNode.Parse(v.GetProperty("results").GetRawText()), got.Results);
            Compare(what, "events", JsonNode.Parse(v.GetProperty("events").GetRawText()), got.Events);
            if (v.TryGetProperty("room", out var room)) Compare(what, "room", JsonNode.Parse(room.GetRawText()), got.Room);
            if (v.TryGetProperty("loaded", out var loaded)) Assert.True(loaded.GetInt32() == got.Loaded, $"{what}: nimble-loaded {got.Loaded} times, wanted {loaded.GetInt32()}");
        }

        static void Compare(string what, string part, JsonNode want, JsonNode got)
        {
            if (Plain.Same(want, got)) return;
            if (want is JsonArray wa && got is JsonArray ga)
                for (int i = 0; i < System.Math.Max(wa.Count, ga.Count); i++)
                {
                    var w = i < wa.Count ? wa[i] : null;
                    var g = i < ga.Count ? ga[i] : null;
                    if (!Plain.Same(w, g)) Assert.Fail($"{what}: {part}[{i}]\n  wanted {Plain.Show(w)}\n  got    {Plain.Show(g)}");
                }
            if (want is JsonObject wo && got is JsonObject go)
                foreach (var key in wo.Select(kv => kv.Key).Union(go.Select(kv => kv.Key)))
                    if (!Plain.Same(wo[key], go[key])) Assert.Fail($"{what}: {part}.{key}\n  wanted {Plain.Show(wo[key])}\n  got    {Plain.Show(go[key])}");
            Assert.Fail($"{what}: {part}\n  wanted {Plain.Show(want)}\n  got    {Plain.Show(got)}");
        }

        [Fact(DisplayName = "NimbleError's codes in C# are mp.jsonl's table, with retryable: 22, ACCOUNT_EGRESS and SDK 2.0's five")]
        public void ErrorCodesAreTheTable()
        {
            var codes = Oracles.Ops("mp.jsonl", "mp.codes").Single().GetProperty("codes");
            var want = codes.EnumerateObject().Select(p => p.Name).OrderBy(c => c, System.StringComparer.Ordinal).ToList();
            Assert.Equal(want, NetErrors.Codes.OrderBy(c => c, System.StringComparer.Ordinal).ToList());
            foreach (var p in codes.EnumerateObject())
                Assert.True(p.Value.GetProperty("retryable").GetBoolean() == NetErrors.IsRetryable(p.Name), $"{p.Name} retryable {p.Value.GetProperty("retryable").GetBoolean()}");
        }
    }
}
