// Tests: codec.

extern alias GoldenMinimal;
extern alias GoldenArena;
extern alias GoldenParty;

using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Runtime.Versioning;
using System.Text.Json;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class CodecTests
    {
        public static IEnumerable<object[]> Encodes => Oracles.Ids("schema.jsonl", "encode");
        public static IEnumerable<object[]> Decodes => Oracles.Ids("schema.jsonl", "decode");

        static JsonElement SchemaOf(JsonElement v) => Oracles.Json("golden/codegen/" + v.GetProperty("schemaRef").GetString() + "/schema.json");

        // ---- the library itself -------------------------------------------------------------------------------------

        [Fact(DisplayName = "the core is netstandard2.1 and references no UnityEngine")]
        public void CoreIsPlainNetStandard()
        {
            var asm = typeof(NetWriter).Assembly;
            Assert.Equal("NimbleFox.Multiplayer", asm.GetName().Name);
            Assert.Equal(".NETStandard,Version=v2.1", asm.GetCustomAttribute<TargetFrameworkAttribute>()?.FrameworkName);
            Assert.DoesNotContain(asm.GetReferencedAssemblies(), r => r.Name.StartsWith("Unity", StringComparison.Ordinal));
            foreach (var t in new[] { typeof(NetWriter), typeof(NetReader), typeof(NFixed), typeof(NetProtocol), typeof(NimbleTimeSync) })
                Assert.Equal("NimbleFox.Multiplayer", t.Namespace);
        }

        // ---- NetWriter / NetReader against every encode and decode vector ----------------------------------------------

        [Theory(DisplayName = "NetWriter encodes the schema vectors byte for byte")]
        [MemberData(nameof(Encodes))]
        public void WriterMatchesEncodeVectors(string id)
        {
            var v = Oracles.ById("schema.jsonl", id);
            var schema = SchemaOf(v);
            var w = new NetWriter();
            Walker.Write(w, schema, Walker.Resolve(schema, v.GetProperty("path").GetString()), v.GetProperty("value"));
            Assert.Equal(v.GetProperty("expect").GetProperty("hex").GetString(), Oracles.Hex(w.ToArray()));
        }

        [Theory(DisplayName = "NetReader decodes the schema vectors and refuses the bad ones with NetSchemaException")]
        [MemberData(nameof(Decodes))]
        public void ReaderMatchesDecodeVectors(string id)
        {
            var v = Oracles.ById("schema.jsonl", id);
            var schema = SchemaOf(v);
            var type = Walker.Resolve(schema, v.GetProperty("path").GetString());
            var r = new NetReader(Oracles.FromHex(v.GetProperty("hex").GetString()));
            var expect = v.GetProperty("expect");
            if (!expect.GetProperty("ok").GetBoolean())
            {
                bool refused;
                try { Walker.Read(r, schema, type); refused = !r.AtEnd; }
                catch (NetSchemaException) { refused = true; }
                Assert.True(refused, id + " (" + (v.Has("note") ? v.GetProperty("note").GetString() : "") + ") was accepted");
                return;
            }
            object got = Walker.Read(r, schema, type);
            Assert.True(r.AtEnd, id + ": trailing bytes left");
            Walker.AssertSame(expect.GetProperty("value"), got, id);
        }

        [Fact(DisplayName = "NetWriter refuses values the schema can't carry (NetSchemaException)")]
        public void WriterRefusesOutOfRangeValues()
        {
            Assert.Throws<NetSchemaException>(() => new NetWriter().WriteInt(1001, 0, 1000));
            Assert.Throws<NetSchemaException>(() => new NetWriter().WriteId("has space"));
            Assert.Throws<NetSchemaException>(() => new NetWriter().WriteId(""));
            Assert.Throws<NetSchemaException>(() => new NetWriter().WriteId(new string('a', 65)));
            Assert.Throws<NetSchemaException>(() => new NetWriter().WriteBytes(new byte[65], 64));
            Assert.Throws<NetSchemaException>(() => new NetWriter().WriteCount(10, 9));
            Assert.Throws<NetSchemaException>(() => new NetWriter().WriteEnum(3, 3));
            Assert.Throws<NetSchemaException>(() => new NetWriter().WriteVec2(new NetVec2(float.NaN, 0)));
            Assert.Throws<NetSchemaException>(() => new NetWriter().WriteMapKey("a1", "b2"));
        }

        // ---- the generated C# (golden NetSchema.cs) against the SDK ------------------------------------------------

        static Assembly GoldenAssembly(string schemaRef)
        {
            switch (schemaRef)
            {
                case "minimal": return typeof(GoldenMinimal::Game.Net.NetSchema).Assembly;
                case "arena": return typeof(GoldenArena::Game.Net.NetSchema).Assembly;
                case "party": return typeof(GoldenParty::Game.Net.NetSchema).Assembly;
                default: throw new ArgumentException(schemaRef);
            }
        }

        /// <summary>The generated class for a whole-struct path, or null for a field path.</summary>
        static Type GeneratedType(string schemaRef, string path)
        {
            string name;
            var parts = path.Split('.');
            if (parts.Length == 1)
                name = path switch { "inputs" => "Inputs", "state" => "State", "shared" => "Shared", "player" => "PlayerState", "private" => "Private", _ => null };
            else if (parts.Length == 2 && parts[0] == "events") name = Walker.Pascal(parts[1]) + "Event";
            else if (parts.Length == 3 && parts[0] == "rpcs") name = Walker.Pascal(parts[1]) + Walker.Pascal(parts[2]);
            else return null;
            if (name == null) return null;
            var t = GoldenAssembly(schemaRef).GetType("Game.Net." + name);
            Assert.True(t != null, "generated type Game.Net." + name + " missing in the " + schemaRef + " golden");
            return t;
        }

        [Fact(DisplayName = "the generated classes encode every whole-struct vector byte for byte")]
        public void GeneratedClassesEncodeVectors()
        {
            int n = 0;
            foreach (var v in Oracles.Ops("schema.jsonl", "encode"))
            {
                var t = GeneratedType(v.GetProperty("schemaRef").GetString(), v.GetProperty("path").GetString());
                if (t == null) continue;
                object value = Walker.Build(t, v.GetProperty("value"));
                var w = new NetWriter();
                t.GetMethod("Write").Invoke(value, new object[] { w });
                Assert.Equal(v.GetProperty("expect").GetProperty("hex").GetString(), Oracles.Hex(w.ToArray()));
                n++;
            }
            Assert.True(n >= 15, "only " + n + " whole-struct encode vectors");
        }

        [Fact(DisplayName = "the generated classes decode every whole-struct vector and refuse the bad ones")]
        public void GeneratedClassesDecodeVectors()
        {
            int ok = 0, bad = 0;
            foreach (var v in Oracles.Ops("schema.jsonl", "decode"))
            {
                var id = v.GetProperty("id").GetString();
                var t = GeneratedType(v.GetProperty("schemaRef").GetString(), v.GetProperty("path").GetString());
                if (t == null) continue;
                var hex = v.GetProperty("hex").GetString();
                var r = new NetReader(Oracles.FromHex(hex));
                var read = t.GetMethod("Read", BindingFlags.Public | BindingFlags.Static);
                if (!v.GetProperty("expect").GetProperty("ok").GetBoolean())
                {
                    bool refused;
                    try { read.Invoke(null, new object[] { r }); refused = !r.AtEnd; }
                    catch (TargetInvocationException e) when (e.InnerException is NetSchemaException) { refused = true; }
                    Assert.True(refused, id + " was accepted");
                    bad++;
                    continue;
                }
                object value = read.Invoke(null, new object[] { r });
                Assert.True(r.AtEnd, id + ": trailing bytes left");
                var w = new NetWriter();
                t.GetMethod("Write").Invoke(value, new object[] { w });
                Assert.Equal(hex, Oracles.Hex(w.ToArray()));
                ok++;
            }
            Assert.True(ok >= 15 && bad >= 15, "ok " + ok + ", bad " + bad);
        }

        // ---- the schema walker (test code: picks the NetWriter/NetReader call; the bytes come from the vectors) ------

        internal static class Walker
        {
            public static string Pascal(string name) =>
                string.Concat(name.Split('_').Where(p => p.Length > 0).Select(p => char.ToUpperInvariant(p[0]) + p.Substring(1)));

            /// <summary>The type node at a vector path: "inputs", "shared.round", "events.hit", "rpcs.play_card.req".</summary>
            public static JsonElement Resolve(JsonElement schema, string path)
            {
                var parts = path.Split('.');
                JsonElement node;
                if (parts[0] == "events") { node = Fields(schema.GetProperty("events").GetProperty(parts[1])); parts = parts.Skip(2).ToArray(); }
                else if (parts[0] == "rpcs") { node = Fields(schema.GetProperty("rpcs").GetProperty(parts[1]).GetProperty(parts[2])); parts = parts.Skip(3).ToArray(); }
                else { node = Fields(schema.GetProperty(parts[0])); parts = parts.Skip(1).ToArray(); }
                foreach (var p in parts) node = node.GetProperty("object").GetProperty(p);
                return node;
            }

            static JsonElement Fields(JsonElement fields) =>
                JsonDocument.Parse("{\"object\":" + fields.GetRawText() + "}").RootElement.Clone();

            static IEnumerable<JsonProperty> Sorted(JsonElement obj) =>
                obj.EnumerateObject().OrderBy(p => p.Name, StringComparer.Ordinal);

            sealed class Scalar
            {
                public string Kind; public double A, B; public string[] Members; public string List;
            }

            static Scalar Parse(JsonElement schema, string type)
            {
                var t = new string(type.Where(c => !char.IsWhiteSpace(c)).ToArray());
                string Arg(int open) => t.Substring(open + 1, t.Length - open - 2);
                if (t == "bool" || t == "vec2" || t == "vec3" || t == "quat" || t == "id") return new Scalar { Kind = t };
                if (t.StartsWith("int(")) { var a = Arg(3).Split(','); return new Scalar { Kind = "int", A = double.Parse(a[0], CultureInfo.InvariantCulture), B = double.Parse(a[1], CultureInfo.InvariantCulture) }; }
                if (t.StartsWith("float(")) return new Scalar { Kind = "float", A = double.Parse(Arg(5), CultureInfo.InvariantCulture) };
                if (t.StartsWith("bytes(")) return new Scalar { Kind = "bytes", A = double.Parse(Arg(5), CultureInfo.InvariantCulture) };
                if (t.StartsWith("enum[")) return new Scalar { Kind = "enum", Members = Arg(4).Split(',') };
                if (t.StartsWith("preset("))
                {
                    var list = Arg(6);
                    return new Scalar { Kind = "int", A = 0, B = schema.GetProperty("lists").GetProperty(list).GetArrayLength() - 1, List = list };
                }
                throw new InvalidOperationException("type " + type);
            }

            public static void Write(NetWriter w, JsonElement schema, JsonElement type, JsonElement value)
            {
                if (type.ValueKind == JsonValueKind.Object)
                {
                    if (type.Has("object")) { foreach (var f in Sorted(type.GetProperty("object"))) Write(w, schema, f.Value, value.GetProperty(f.Name)); return; }
                    int max = type.GetProperty("max").GetInt32();
                    if (type.Has("array"))
                    {
                        w.WriteCount(value.GetArrayLength(), max);
                        foreach (var item in value.EnumerateArray()) Write(w, schema, type.GetProperty("array"), item);
                        return;
                    }
                    var entries = value.EnumerateObject().OrderBy(p => p.Name, StringComparer.Ordinal).ToList();
                    w.WriteCount(entries.Count, max);
                    string prev = null;
                    foreach (var e in entries) { prev = w.WriteMapKey(e.Name, prev); Write(w, schema, type.GetProperty("map"), e.Value); }
                    return;
                }
                var s = Parse(schema, type.GetString());
                switch (s.Kind)
                {
                    case "bool": w.WriteBool(value.GetBoolean()); break;
                    case "int": w.WriteInt(value.GetInt32(), (int)s.A, (int)s.B); break;
                    case "float": w.WriteQuantized((float)value.GetDouble(), s.A); break;
                    case "vec2": w.WriteVec2(new NetVec2(F(value, "x"), F(value, "y"))); break;
                    case "vec3": w.WriteVec3(new NetVec3(F(value, "x"), F(value, "y"), F(value, "z"))); break;
                    case "quat": w.WriteQuat(new NetQuat(F(value, "x"), F(value, "y"), F(value, "z"), F(value, "w"))); break;
                    case "enum": w.WriteEnum(Array.IndexOf(s.Members, value.GetString()), s.Members.Length); break;
                    case "id": w.WriteId(value.GetString()); break;
                    case "bytes": w.WriteBytes(Oracles.FromHex(value.GetProperty("$bytes").GetString()), (int)s.A); break;
                }
            }

            static float F(JsonElement v, string name) => (float)v.GetProperty(name).GetDouble();

            public static object Read(NetReader r, JsonElement schema, JsonElement type)
            {
                if (type.ValueKind == JsonValueKind.Object)
                {
                    if (type.Has("object"))
                        return Sorted(type.GetProperty("object")).ToDictionary(f => f.Name, f => Read(r, schema, f.Value));
                    int max = type.GetProperty("max").GetInt32();
                    int n = r.ReadCount(max);
                    if (type.Has("array")) return Enumerable.Range(0, n).Select(_ => Read(r, schema, type.GetProperty("array"))).ToList();
                    var map = new Dictionary<string, object>();
                    string prev = null;
                    for (int i = 0; i < n; i++) { prev = r.ReadMapKey(prev); map[prev] = Read(r, schema, type.GetProperty("map")); }
                    return map;
                }
                var s = Parse(schema, type.GetString());
                switch (s.Kind)
                {
                    case "bool": return r.ReadBool();
                    case "int": return r.ReadInt((int)s.A, (int)s.B);
                    case "float": return r.ReadQuantized(s.A);
                    case "vec2": { var x = r.ReadVec2(); return new[] { x.X, x.Y }; }
                    case "vec3": { var x = r.ReadVec3(); return new[] { x.X, x.Y, x.Z }; }
                    case "quat": { var x = r.ReadQuat(); return new[] { x.X, x.Y, x.Z, x.W }; }
                    case "enum": return s.Members[r.ReadEnum(s.Members.Length)];
                    case "id": return r.ReadId();
                    case "bytes": return r.ReadBytes((int)s.A);
                }
                throw new InvalidOperationException(s.Kind);
            }

            /// <summary>Compares a decoded value with the vector's JSON value (floats as float32).</summary>
            public static void AssertSame(JsonElement want, object got, string where)
            {
                switch (got)
                {
                    case bool b: Assert.Equal(want.GetBoolean(), b); return;
                    case int i: Assert.Equal(want.GetInt32(), i); return;
                    case float f: Assert.True(Math.Abs(f - want.GetDouble()) <= 1e-6 * Math.Max(1, Math.Abs(want.GetDouble())), where + ": " + f + " vs " + want); return;
                    case string s: Assert.Equal(want.GetString(), s); return;
                    case byte[] bytes: Assert.Equal(want.GetProperty("$bytes").GetString(), Oracles.Hex(bytes)); return;
                    case float[] comps:
                        {
                            var names = new[] { "x", "y", "z", "w" };
                            for (int k = 0; k < comps.Length; k++) Assert.Equal((float)want.GetProperty(names[k]).GetDouble(), comps[k]);
                            Assert.Equal(comps.Length, want.EnumerateObject().Count());
                            return;
                        }
                    case Dictionary<string, object> obj:
                        Assert.Equal(want.EnumerateObject().Select(p => p.Name).OrderBy(n => n, StringComparer.Ordinal), obj.Keys.OrderBy(n => n, StringComparer.Ordinal));
                        foreach (var kv in obj) AssertSame(want.GetProperty(kv.Key), kv.Value, where + "." + kv.Key);
                        return;
                    case List<object> list:
                        Assert.Equal(want.GetArrayLength(), list.Count);
                        for (int k = 0; k < list.Count; k++) AssertSame(want[k], list[k], where + "[" + k + "]");
                        return;
                }
                throw new InvalidOperationException(where + ": " + got?.GetType());
            }

            /// <summary>Builds an instance of a generated class from a vector's JSON value (field names in PascalCase).</summary>
            public static object Build(Type t, JsonElement value)
            {
                if (t == typeof(bool)) return value.GetBoolean();
                if (t == typeof(int)) return value.GetInt32();
                if (t == typeof(float)) return (float)value.GetDouble();
                if (t == typeof(string)) return value.GetString();
                if (t == typeof(byte[])) return Oracles.FromHex(value.GetProperty("$bytes").GetString());
                if (t == typeof(NetVec2)) return new NetVec2(F(value, "x"), F(value, "y"));
                if (t == typeof(NetVec3)) return new NetVec3(F(value, "x"), F(value, "y"), F(value, "z"));
                if (t == typeof(NetQuat)) return new NetQuat(F(value, "x"), F(value, "y"), F(value, "z"), F(value, "w"));
                if (t.IsEnum) return Enum.Parse(t, Pascal(value.GetString()), ignoreCase: true);
                if (t.IsGenericType && t.GetGenericTypeDefinition() == typeof(List<>))
                {
                    var list = (IList)Activator.CreateInstance(t);
                    foreach (var item in value.EnumerateArray()) list.Add(Build(t.GetGenericArguments()[0], item));
                    return list;
                }
                if (t.IsGenericType && t.GetGenericTypeDefinition() == typeof(SortedDictionary<,>))
                {
                    var map = (IDictionary)Activator.CreateInstance(t, StringComparer.Ordinal);
                    foreach (var e in value.EnumerateObject()) map.Add(e.Name, Build(t.GetGenericArguments()[1], e.Value));
                    return map;
                }
                object o = Activator.CreateInstance(t);
                foreach (var p in value.EnumerateObject())
                {
                    var f = t.GetField(Pascal(p.Name));
                    Assert.True(f != null, t.Name + "." + Pascal(p.Name) + " missing");
                    f.SetValue(o, Build(f.FieldType, p.Value));
                }
                return o;
            }
        }
    }
}
