// Test support: plain.

using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace NimbleFox.Multiplayer.Tests
{
    internal static class Plain
    {
        /// <summary>A C# value (an SDK result, an event argument, a NetJson value) as plain JSON.</summary>
        public static JsonNode Of(object value)
        {
            switch (value)
            {
                case null:
                    return null;
                case JsonNode node:
                    return Clean(node);
                case JsonElement element:
                    return Clean(JsonNode.Parse(element.GetRawText()));
                case string s:
                    return JsonValue.Create(s);
                case bool b:
                    return JsonValue.Create(b);
                case Enum e:
                    return JsonValue.Create(Kebab(e.ToString()));
                case NimbleException x:
                    return Error(x, true);
                case IDictionary dict:
                {
                    var o = new JsonObject();
                    foreach (DictionaryEntry kv in dict)
                    {
                        var v = Of(kv.Value);
                        if (v != null) o[(string)kv.Key] = v;
                    }
                    return o;
                }
                case IEnumerable list:
                {
                    var a = new JsonArray();
                    foreach (var item in list) a.Add(Of(item));
                    return a;
                }
            }
            if (IsNumber(value)) return JsonValue.Create(Convert.ToDouble(value, CultureInfo.InvariantCulture));
            var obj = new JsonObject();
            var type = value.GetType();
            foreach (var p in type.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                if (p.GetIndexParameters().Length > 0) continue;
                var v = Of(p.GetValue(value));
                if (v != null) obj[Camel(p.Name)] = v;
            }
            foreach (var f in type.GetFields(BindingFlags.Public | BindingFlags.Instance))
            {
                var v = Of(f.GetValue(value));
                if (v != null) obj[Camel(f.Name)] = v;
            }
            return obj;
        }

        /// <summary>A refusal as the vectors write it: code, retryable and the details it has; message only when asked.</summary>
        public static JsonObject Error(NimbleException x, bool withMessage)
        {
            var o = new JsonObject { ["code"] = x.Code, ["retryable"] = x.Retryable };
            if (x.RetryAfterMs != null) o["retryAfterMs"] = (double)x.RetryAfterMs;
            if (x.Allowed != null) o["allowed"] = new JsonArray(x.Allowed.Select(a => (JsonNode)JsonValue.Create(a)).ToArray());
            if (x.Field != null) o["field"] = x.Field;
            if (x.Reason != null) o["reason"] = x.Reason;
            if (withMessage) o["message"] = x.Message;
            return o;
        }

        /// <summary>JSON with null members left out, recursively.</summary>
        public static JsonNode Clean(JsonNode node)
        {
            switch (node)
            {
                case null:
                    return null;
                case JsonObject o:
                {
                    var c = new JsonObject();
                    foreach (var kv in o)
                        if (kv.Value != null) c[kv.Key] = Clean(kv.Value);
                    return c;
                }
                case JsonArray a:
                {
                    var c = new JsonArray();
                    foreach (var item in a) c.Add(Clean(item));
                    return c;
                }
                default:
                    return JsonNode.Parse(node.ToJsonString());
            }
        }

        /// <summary>Equal as the vectors compare: the same keys (in any order), arrays in order, numbers as doubles.</summary>
        public static bool Same(JsonNode a, JsonNode b)
        {
            a = Clean(a);
            b = Clean(b);
            if (a == null || b == null) return a == null && b == null;
            if (a is JsonObject oa && b is JsonObject ob)
                return oa.Count == ob.Count && oa.All(kv => ob.ContainsKey(kv.Key) && Same(kv.Value, ob[kv.Key]));
            if (a is JsonArray aa && b is JsonArray ab)
                return aa.Count == ab.Count && aa.Zip(ab).All(p => Same(p.First, p.Second));
            if (a is JsonValue va && b is JsonValue vb)
            {
                var ka = va.GetValueKind();
                var kb = vb.GetValueKind();
                if (ka == JsonValueKind.Number && kb == JsonValueKind.Number) return va.GetValue<double>() == vb.GetValue<double>();
                return ka == kb && va.ToJsonString() == vb.ToJsonString();
            }
            return false;
        }

        public static string Show(JsonNode n) => n == null ? "null" : n.ToJsonString();

        public static string Camel(string name) => name.Length == 0 ? name : char.ToLowerInvariant(name[0]) + name.Substring(1);

        public static string Kebab(string name)
        {
            var sb = new StringBuilder();
            for (int i = 0; i < name.Length; i++)
            {
                if (char.IsUpper(name[i]) && i > 0) sb.Append('-');
                sb.Append(char.ToLowerInvariant(name[i]));
            }
            return sb.ToString();
        }

        static bool IsNumber(object v) =>
            v is double || v is float || v is int || v is long || v is short || v is byte || v is uint || v is ulong || v is ushort || v is sbyte || v is decimal;
    }
}
