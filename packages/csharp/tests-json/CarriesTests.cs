// Tests: carries.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class CarriesTests
    {
        // ---- received events are read-only -------------------------------------------------------------------

        const string NestedSchema = @"{
          ""state"": {""score"": ""int(0, 9)""},
          ""events"": {
            ""hit"": {
              ""who"": ""id"",
              ""at"": ""vec3"",
              ""tags"": {""array"": ""id"", ""max"": 8},
              ""scores"": {""map"": ""int(0, 100)"", ""max"": 8},
              ""detail"": {""object"": {""n"": ""int(0, 9)"", ""items"": {""array"": {""object"": {""k"": ""id""}}, ""max"": 4}}},
              ""blob"": ""bytes(16)""
            }
          }
        }";

        static IDictionary<string, object> HitData() => new Dictionary<string, object>
        {
            ["who"] = "p1",
            ["at"] = new NetVec3(1.5f, 0f, -2f),
            ["tags"] = new List<object> { "red", "fast" },
            ["scores"] = new Dictionary<string, object> { ["a"] = 3, ["b"] = 90 },
            ["detail"] = new Dictionary<string, object>
            {
                ["n"] = 4,
                ["items"] = new List<object> { new Dictionary<string, object> { ["k"] = "x" }, new Dictionary<string, object> { ["k"] = "y" } },
            },
            ["blob"] = new byte[] { 1, 2, 3 },
        };

        static NetFrame EventFrame(byte[] payload, uint seq) =>
            new NetFrame { Kind = 2, Reliable = true, Channel = 2, Seq = seq, From = 0xFFFF, Payload = payload };

        [Fact(DisplayName = "event data Receive returns is read-only at every depth (object, array, map, array of objects)")]
        public void ReceivedEventDataIsReadOnly()
        {
            var schema = NetPayloadSchema.Parse(NestedSchema);
            var rx = new NetPayloadReceiver(schema);
            var r = rx.Receive(EventFrame(NetPayload.EncodeEvent(schema, "hit", HitData()), 1));
            Assert.True(r.Ok, r.Code);
            var ev = Assert.IsType<NetEventPayload>(r.Value);
            Assert.Equal("hit", ev.Event);
            int containers = ReadOnlyCheck.AssertDeep(ev.Data, "data");
            Assert.True(containers >= 6, "walked " + containers + " containers"); // data, tags, scores, detail, items, items[0], items[1]
            Assert.Equal(new[] { "red", "fast" }, ((IList<object>)ev.Data["tags"]).Cast<string>());
            Assert.Equal(90, ((IDictionary<string, object>)ev.Data["scores"])["b"]);
        }

        [Fact(DisplayName = "a later event isn't affected by what a game did to an earlier one's bytes, and every vector event's data is read-only")]
        public void EventsAreTheCallersOwn()
        {
            var schema = NetPayloadSchema.Parse(NestedSchema);
            var rx = new NetPayloadReceiver(schema);
            var bytes = NetPayload.EncodeEvent(schema, "hit", HitData());
            var first = (NetEventPayload)rx.Receive(EventFrame(bytes, 1)).Value;
            ((byte[])first.Data["blob"])[0] = 99;
            var second = (NetEventPayload)rx.Receive(EventFrame(bytes, 2)).Value;
            Assert.Equal(new byte[] { 1, 2, 3 }, (byte[])second.Data["blob"]);
            Assert.Equal(new[] { (2, 2u) }, rx.Acks.Select(a => (a.Channel, a.UpToSeq)));

            foreach (var id in new[] { "PAY-0023", "PAY-0025", "PAY-0027", "PAY-0029", "PAY-0031" })
            {
                var v = Oracles.ById("payload.jsonl", id);
                var vrx = new NetPayloadReceiver(JsonFormsTests.SchemaByName(v.GetProperty("schemaRef").GetString()));
                var got = vrx.Receive(EventFrame(Oracles.FromHex(v.GetProperty("hex").GetString()), 1));
                Assert.True(got.Ok, id + ": " + got.Code);
                Assert.True(ReadOnlyCheck.AssertDeep(((NetEventPayload)got.Value).Data, id) >= 1);
            }
        }

        // ---- HasBytes -------------------------------------------------------------------------------------

        [Fact(DisplayName = "carry: PayloadType.HasBytes is a property with no public setter (internal set), not a public field")]
        public void HasBytesHasNoPublicSetter()
        {
            const BindingFlags all = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
            var type = typeof(NetPayloadSchema).Assembly.GetType("NimbleFox.Multiplayer.PayloadType", throwOnError: true);
            Assert.Null(type.GetField("HasBytes", all));
            var property = type.GetProperty("HasBytes", all);
            Assert.NotNull(property);
            Assert.Equal(typeof(bool), property.PropertyType);
            Assert.NotNull(property.GetMethod);
            var setter = property.SetMethod;
            Assert.True(setter == null || setter.IsAssembly || setter.IsPrivate || setter.IsFamilyAndAssembly,
                "the setter is " + (setter == null ? "none" : setter.Attributes.ToString()));
            Assert.True(setter == null || !setter.ReturnParameter.GetRequiredCustomModifiers().Any(m => m.Name == "IsExternalInit"),
                "not an init accessor (that is public)");
        }

        // ---- request ids ------------------------------------------------------------------------------------

        static readonly Regex IdShape = new Regex("^[A-Za-z0-9_-]{16,64}$"); // requestId rule, with ≥ 16 characters

        [Fact(DisplayName = "NetRequestIds.New() has the requestId shape and 100,000 calls never repeat one")]
        public void RequestIdsNeverRepeat()
        {
            var seen = new HashSet<string>(StringComparer.Ordinal);
            for (int i = 0; i < 100_000; i++)
            {
                var id = NetRequestIds.New();
                Assert.True(IdShape.IsMatch(id), "shape: " + id);
                Assert.True(seen.Add(id), "repeated after " + i + " calls: " + id);
            }
        }

        [Fact(DisplayName = "request ids are random per call, not a per-session prefix plus a counter: each of the first 16 characters takes ≥ 32 values over 10,000 ids")]
        public void RequestIdsAreRandomPerCall()
        {
            var ids = Enumerable.Range(0, 10_000).Select(_ => NetRequestIds.New()).ToList();
            for (int position = 0; position < 16; position++)
            {
                int distinct = ids.Select(id => id[position]).Distinct().Count();
                Assert.True(distinct >= 32, "position " + position + " takes only " + distinct + " values");
            }
        }

        [Fact(DisplayName = "ids made on 8 threads at once (the Editor's transports) never collide")]
        public void RequestIdsAcrossThreads()
        {
            var batches = new List<string>[8];
            Parallel.For(0, 8, t =>
            {
                var mine = new List<string>(20_000);
                for (int i = 0; i < 20_000; i++) mine.Add(NetRequestIds.New());
                batches[t] = mine;
            });
            var all = batches.SelectMany(b => b).ToList();
            Assert.Equal(all.Count, all.Distinct(StringComparer.Ordinal).Count());
        }
    }
}
