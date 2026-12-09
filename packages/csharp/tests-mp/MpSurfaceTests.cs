// Tests: mp surface.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class MpSurfaceTests
    {
        static readonly Assembly Core = typeof(NetJson).Assembly;

        static Type TypeOf(string name)
        {
            var t = Core.GetType("NimbleFox.Multiplayer." + name);
            Assert.True(t != null, $"the core assembly has NimbleFox.Multiplayer.{name}");
            return t;
        }

        public static IEnumerable<object[]> Rows()
        {
            var table = Oracles.Json("vectors/mp-surface.json");
            foreach (var section in new[] { "mp", "room", "roomServer", "mpEvents", "roomEvents" })
                foreach (var p in table.GetProperty(section).EnumerateObject())
                    yield return new object[] { section, p.Name, p.Value.GetString() };
        }

        [Theory(DisplayName = "each name of the surface table is its C# member (…Async returns a Task; events are static events)")]
        [MemberData(nameof(Rows))]
        public void HasMember(string section, string js, string cs)
        {
            var type = TypeOf(section.StartsWith("mp") ? "Mp" : section == "roomServer" ? "RoomServer" : "Room");
            var flags = BindingFlags.Public | (section == "roomServer" ? BindingFlags.Instance : BindingFlags.Static);
            if (section.EndsWith("Events"))
            {
                var e = type.GetEvent(cs, flags);
                Assert.True(e != null, $"{type.Name}.{cs} is a public static event (JS {section}.{js})");
                return;
            }
            var methods = type.GetMethods(flags).Where(m => m.Name == cs).ToList();
            var property = type.GetProperty(cs, flags);
            Assert.True(methods.Count > 0 || property != null, $"{type.Name}.{cs} exists (JS {section}.{js})");
            if (cs.EndsWith("Async"))
                foreach (var m in methods)
                    Assert.True(typeof(Task).IsAssignableFrom(m.ReturnType), $"{type.Name}.{cs} returns a Task, not {m.ReturnType.Name}");
            else
                foreach (var m in methods)
                    Assert.False(typeof(Task).IsAssignableFrom(m.ReturnType), $"{type.Name}.{cs} returns no Task (or it is …Async)");
        }

        [Fact(DisplayName = "Mp and Room are static classes; nothing else on them returns a Task without ending in Async")]
        public void StaticAndAsyncNamed()
        {
            foreach (var name in new[] { "Mp", "Room" })
            {
                var t = TypeOf(name);
                Assert.True(t.IsAbstract && t.IsSealed, $"{name} is a static class");
                foreach (var m in t.GetMethods(BindingFlags.Public | BindingFlags.Static).Where(m => typeof(Task).IsAssignableFrom(m.ReturnType)))
                    Assert.True(m.Name.EndsWith("Async"), $"{name}.{m.Name} returns a Task, so it ends in Async");
            }
        }

        [Fact(DisplayName = "the enums the calls take name exactly the protocol's values: RoomAccess, BanScope, and ReportReason as the web's report reasons")]
        public void EnumsAreTheProtocols()
        {
            string[] Kebab(Type t) => Enum.GetNames(t).Select(Plain.Kebab).OrderBy(n => n, StringComparer.Ordinal).ToArray();
            Assert.Equal(new[] { "private", "public" }, Kebab(TypeOf("RoomAccess")));
            Assert.Equal(new[] { "game", "room", "server" }, Kebab(TypeOf("BanScope")));
            Assert.Equal(
                new[] { "harassment", "hateful", "sexual", "violent", "cheating", "inappropriate-name", "underage", "spam", "other" }.OrderBy(n => n, StringComparer.Ordinal).ToArray(),
                Kebab(TypeOf("ReportReason")));
        }

        [Fact(DisplayName = "NimbleException is an Exception with Code, Retryable, RetryAfterMs, Allowed, Field and Reason")]
        public void NimbleExceptionShape()
        {
            var t = typeof(NimbleException);
            Assert.True(typeof(Exception).IsAssignableFrom(t));
            void Has(string name, Type type)
            {
                var p = t.GetProperty(name, BindingFlags.Public | BindingFlags.Instance);
                Assert.True(p != null && p.PropertyType == type, $"NimbleException.{name} is a {type.Name}");
            }
            Has("Code", typeof(string));
            Has("Retryable", typeof(bool));
            Has("RetryAfterMs", typeof(double?));
            Has("Allowed", typeof(IReadOnlyList<string>));
            Has("Field", typeof(string));
            Has("Reason", typeof(string));
        }
    }
}
