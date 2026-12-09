using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// The parts of a game's <c>schema.json</c> that level-2 payloads use ("Level-2 payloads"): the
    /// <c>inputs</c>, <c>state</c> and <c>private</c> blocks, the events and the lists presets name. It reads every
    /// schema checker accepts and refuses what can't be one; the other checks stay the protocol checker's.
    /// </summary>
    public sealed class NetPayloadSchema
    {
        internal readonly PayloadType Inputs, State, Private;
        internal readonly Dictionary<string, PayloadType> Events = new Dictionary<string, PayloadType>(StringComparer.Ordinal);
        internal bool HasPrivateBlock => Private.Fields.Length > 0;

        NetPayloadSchema(JsonTree.Obj root)
        {
            var lists = new Dictionary<string, int>(StringComparer.Ordinal);
            if (root.TryGet("lists", out var l))
                foreach (var m in AsObject(l, "lists").Distinct())
                {
                    if (!(m.Value is List<object> items) || items.Count < 1) throw new NetSchemaException("list " + m.Key + " is not a list of ids");
                    lists[m.Key] = items.Count;
                }
            Inputs = Block(root, "inputs", lists);
            State = Block(root, "state", lists);
            Private = Block(root, "private", lists);
            if (root.TryGet("events", out var e))
                foreach (var m in AsObject(e, "events").Distinct()) Events[m.Key] = PayloadType.Object(AsObject(m.Value, "event " + m.Key), lists, 0);
        }

        /// <summary>Reads the raw <c>schema.json</c> text; throws <see cref="NetSchemaException"/> for what isn't a schema.</summary>
        public static NetPayloadSchema Parse(string schemaJson)
        {
            if (!(JsonTree.Parse(schemaJson) is JsonTree.Obj root)) throw new NetSchemaException("a schema is a JSON object");
            return new NetPayloadSchema(root);
        }

        static PayloadType Block(JsonTree.Obj root, string name, Dictionary<string, int> lists) =>
            root.TryGet(name, out var fields) ? PayloadType.Object(AsObject(fields, name), lists, 0) : PayloadType.Object(new JsonTree.Obj(), lists, 0);

        internal static JsonTree.Obj AsObject(object value, string what) =>
            value as JsonTree.Obj ?? throw new NetSchemaException(what + " is not a JSON object");
    }

    enum PayloadKind { Bool, Int, Float, Vec2, Vec3, Quat, Enum, Id, Bytes, Array, Map, Object }

    /// <summary>A schema type, compiled. Object fields are in ordinal name order, the wire order.</summary>
    sealed class PayloadType
    {
        const int MaxNesting = 16;

        public PayloadKind Kind;
        public int Lo, Hi, Max;      // int range (a preset is int(0, n − 1)); bytes, array and map max
        public double Precision;      // float(P)
        public string[] Members;      // enum
        public PayloadType Item;      // array item, map value
        public string[] Names;        // object field names
        public PayloadType[] Fields;  // object field types

        public bool IsContainer => Kind == PayloadKind.Array || Kind == PayloadKind.Map || Kind == PayloadKind.Object;

        /// <summary>Whether a <c>bytes</c> leaf (the only mutable leaf) is anywhere under this type; set at parse.</summary>
        public bool HasBytes { get; internal set; }

        public int IndexOf(string name) => Array.BinarySearch(Names, name, StringComparer.Ordinal);

        public static PayloadType Object(JsonTree.Obj fields, Dictionary<string, int> lists, int depth)
        {
            var members = fields.Distinct();
            members.Sort((a, b) => string.CompareOrdinal(a.Key, b.Key));
            var t = new PayloadType { Kind = PayloadKind.Object, Names = new string[members.Count], Fields = new PayloadType[members.Count] };
            for (int i = 0; i < members.Count; i++)
            {
                t.Names[i] = members[i].Key;
                t.Fields[i] = Of(members[i].Value, lists, depth);
                t.HasBytes |= t.Fields[i].HasBytes;
            }
            return t;
        }

        static PayloadType Of(object node, Dictionary<string, int> lists, int depth)
        {
            if (node is string s) return Simple(s, lists);
            var obj = NetPayloadSchema.AsObject(node, "a type");
            if (depth >= MaxNesting) throw new NetSchemaException("a type nests more than 16 levels");
            if (obj.TryGet("object", out var fields)) return Object(NetPayloadSchema.AsObject(fields, "object"), lists, depth + 1);
            bool isArray = obj.TryGet("array", out var item);
            if (!isArray && !obj.TryGet("map", out item)) throw new NetSchemaException("unknown type");
            if (!obj.TryGet("max", out var max) || !(max is double m) || m != Math.Floor(m) || m < 1 || m > 65535)
                throw new NetSchemaException("an array or map needs a max of 1-65535");
            var itemType = Of(item, lists, depth + 1);
            return new PayloadType { Kind = isArray ? PayloadKind.Array : PayloadKind.Map, Max = (int)m, Item = itemType, HasBytes = itemType.HasBytes };
        }

        /// <summary>A type string; whitespace counts only at its ends and next to ( ) [ ] , (rule).</summary>
        static PayloadType Simple(string raw, Dictionary<string, int> lists)
        {
            string t = Compact(raw);
            switch (t)
            {
                case "bool": return new PayloadType { Kind = PayloadKind.Bool };
                case "vec2": return new PayloadType { Kind = PayloadKind.Vec2 };
                case "vec3": return new PayloadType { Kind = PayloadKind.Vec3 };
                case "quat": return new PayloadType { Kind = PayloadKind.Quat };
                case "id": return new PayloadType { Kind = PayloadKind.Id };
            }
            if (Args(t, "int(", ')', out var a))
            {
                var parts = a.Split(',');
                if (parts.Length != 2 || !Int(parts[0], out int lo) || !Int(parts[1], out int hi) || lo > hi)
                    throw new NetSchemaException("bad type " + raw);
                return new PayloadType { Kind = PayloadKind.Int, Lo = lo, Hi = hi };
            }
            if (Args(t, "float(", ')', out a))
            {
                if (!double.TryParse(a, NumberStyles.Float, CultureInfo.InvariantCulture, out double p) || !(p > 0) || double.IsInfinity(p))
                    throw new NetSchemaException("bad type " + raw);
                return new PayloadType { Kind = PayloadKind.Float, Precision = p };
            }
            if (Args(t, "bytes(", ')', out a))
            {
                if (!Int(a, out int max) || max < 1 || max > 16384) throw new NetSchemaException("bad type " + raw);
                return new PayloadType { Kind = PayloadKind.Bytes, Max = max, HasBytes = true };
            }
            if (Args(t, "enum[", ']', out a))
            {
                var members = a.Split(',');
                if (members.Length < 1 || members.Length > 256 || new HashSet<string>(members).Count != members.Length || Array.Exists(members, x => x.Length == 0))
                    throw new NetSchemaException("bad type " + raw);
                return new PayloadType { Kind = PayloadKind.Enum, Members = members };
            }
            if (Args(t, "preset(", ')', out a))
            {
                if (!lists.TryGetValue(a, out int n)) throw new NetSchemaException("unknown list " + a);
                return new PayloadType { Kind = PayloadKind.Int, Lo = 0, Hi = n - 1 };
            }
            if (t.StartsWith("string", StringComparison.Ordinal) || t.StartsWith("text", StringComparison.Ordinal))
                throw new NetSchemaException("free strings are not a type (" + raw + ")");
            throw new NetSchemaException("unknown type " + raw);
        }

        static string Compact(string raw)
        {
            string t = raw.Trim(' ', '\t', '\n', '\r');
            var sb = new StringBuilder(t.Length);
            for (int i = 0; i < t.Length; i++)
            {
                char c = t[i];
                if (c == ' ' || c == '\t' || c == '\n' || c == '\r')
                {
                    char before = sb.Length > 0 ? sb[sb.Length - 1] : '\0';
                    int j = i;
                    while (j < t.Length && (t[j] == ' ' || t[j] == '\t' || t[j] == '\n' || t[j] == '\r')) j++;
                    char after = j < t.Length ? t[j] : '\0';
                    if (!"()[],".Contains(before.ToString()) && !"()[],".Contains(after.ToString())) throw new NetSchemaException("bad type " + raw);
                    i = j - 1;
                    continue;
                }
                sb.Append(c);
            }
            return sb.ToString();
        }

        static bool Args(string t, string open, char close, out string args)
        {
            args = null;
            if (!t.StartsWith(open, StringComparison.Ordinal) || t[t.Length - 1] != close) return false;
            args = t.Substring(open.Length, t.Length - open.Length - 1);
            return true;
        }

        static bool Int(string s, out int v)
        {
            v = 0;
            if (s.Length == 0 || s.Length > 12) return false;
            for (int i = s[0] == '-' ? 1 : 0; i < s.Length; i++) if (s[i] < '0' || s[i] > '9') return false;
            if (s == "-") return false;
            if (!long.TryParse(s, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out long l) || l < int.MinValue || l > int.MaxValue) return false;
            v = (int)l;
            return true;
        }
    }
}
