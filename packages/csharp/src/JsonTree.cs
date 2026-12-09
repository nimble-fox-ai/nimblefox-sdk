using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// A small strict JSON reader (RFC 8259) for <c>schema.json</c>: objects become ordered (key, value) lists, arrays
    /// <c>List&lt;object&gt;</c>, numbers <c>double</c>. netstandard2.1 has no JSON parser without a package. Errors
    /// throw <see cref="NetSchemaException"/>. Schemas nest a few levels, so the reader recurses with a depth cap.
    /// </summary>
    static class JsonTree
    {
        const int MaxDepth = 64;

        internal sealed class Obj
        {
            public readonly List<KeyValuePair<string, object>> Members = new List<KeyValuePair<string, object>>();

            /// <summary>The member's value, the last one for a repeated key (as JSON.parse does).</summary>
            public bool TryGet(string key, out object value)
            {
                for (int i = Members.Count - 1; i >= 0; i--)
                    if (Members[i].Key == key) { value = Members[i].Value; return true; }
                value = null;
                return false;
            }

            /// <summary>The members with repeated keys collapsed to their last value, in first-seen order.</summary>
            public List<KeyValuePair<string, object>> Distinct()
            {
                var seen = new Dictionary<string, int>();
                var list = new List<KeyValuePair<string, object>>();
                foreach (var m in Members)
                {
                    if (seen.TryGetValue(m.Key, out int at)) list[at] = m;
                    else { seen[m.Key] = list.Count; list.Add(m); }
                }
                return list;
            }
        }

        public static object Parse(string text)
        {
            if (text == null) throw new NetSchemaException("no JSON");
            int i = 0;
            object value = Value(text, ref i, 0);
            Space(text, ref i);
            if (i != text.Length) throw new NetSchemaException("text after the JSON value");
            return value;
        }

        static object Value(string s, ref int i, int depth)
        {
            if (depth > MaxDepth) throw new NetSchemaException("JSON nested too deeply");
            Space(s, ref i);
            if (i >= s.Length) throw new NetSchemaException("JSON ends early");
            char c = s[i];
            if (c == '{')
            {
                var obj = new Obj();
                i++;
                Space(s, ref i);
                if (i < s.Length && s[i] == '}') { i++; return obj; }
                while (true)
                {
                    Space(s, ref i);
                    if (i >= s.Length || s[i] != '"') throw new NetSchemaException("a JSON key is a string");
                    string key = String(s, ref i);
                    Space(s, ref i);
                    Expect(s, ref i, ':');
                    obj.Members.Add(new KeyValuePair<string, object>(key, Value(s, ref i, depth + 1)));
                    Space(s, ref i);
                    if (i < s.Length && s[i] == ',') { i++; continue; }
                    Expect(s, ref i, '}');
                    return obj;
                }
            }
            if (c == '[')
            {
                var list = new List<object>();
                i++;
                Space(s, ref i);
                if (i < s.Length && s[i] == ']') { i++; return list; }
                while (true)
                {
                    list.Add(Value(s, ref i, depth + 1));
                    Space(s, ref i);
                    if (i < s.Length && s[i] == ',') { i++; continue; }
                    Expect(s, ref i, ']');
                    return list;
                }
            }
            if (c == '"') return String(s, ref i);
            if (Word(s, ref i, "true")) return true;
            if (Word(s, ref i, "false")) return false;
            if (Word(s, ref i, "null")) return null;
            return Number(s, ref i);
        }

        static void Expect(string s, ref int i, char c)
        {
            if (i >= s.Length || s[i] != c) throw new NetSchemaException("expected '" + c + "' in JSON");
            i++;
        }

        static bool Word(string s, ref int i, string word)
        {
            if (string.CompareOrdinal(s, i, word, 0, word.Length) != 0) return false;
            i += word.Length;
            return true;
        }

        static double Number(string s, ref int i)
        {
            int start = i;
            if (i < s.Length && s[i] == '-') i++;
            if (i < s.Length && s[i] == '0') i++;
            else if (!Digits(s, ref i)) throw new NetSchemaException("not JSON");
            if (i < s.Length && s[i] == '.') { i++; if (!Digits(s, ref i)) throw new NetSchemaException("bad JSON number"); }
            if (i < s.Length && (s[i] == 'e' || s[i] == 'E'))
            {
                i++;
                if (i < s.Length && (s[i] == '+' || s[i] == '-')) i++;
                if (!Digits(s, ref i)) throw new NetSchemaException("bad JSON number");
            }
            // TryParse: some BCLs (Mono's) throw OverflowException where .NET gives infinity; neither is a schema number.
            if (!double.TryParse(s.Substring(start, i - start), NumberStyles.Float, CultureInfo.InvariantCulture, out double d)
                || double.IsInfinity(d) || double.IsNaN(d))
                throw new NetSchemaException("a JSON number past double's range");
            return d;
        }

        static bool Digits(string s, ref int i)
        {
            int start = i;
            while (i < s.Length && s[i] >= '0' && s[i] <= '9') i++;
            return i > start;
        }

        static string String(string s, ref int i)
        {
            var sb = new StringBuilder();
            for (i++; i < s.Length; i++)
            {
                char c = s[i];
                if (c == '"') { i++; return sb.ToString(); }
                if (c < 0x20) throw new NetSchemaException("control character in a JSON string");
                if (c != '\\') { sb.Append(c); continue; }
                if (++i >= s.Length) break;
                switch (s[i])
                {
                    case '"': sb.Append('"'); break;
                    case '\\': sb.Append('\\'); break;
                    case '/': sb.Append('/'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'n': sb.Append('\n'); break;
                    case 'r': sb.Append('\r'); break;
                    case 't': sb.Append('\t'); break;
                    case 'u':
                        if (i + 4 >= s.Length) throw new NetSchemaException("bad JSON escape");
                        int code = 0;
                        for (int k = 1; k <= 4; k++)
                        {
                            char h = s[i + k];
                            int d = h >= '0' && h <= '9' ? h - '0' : h >= 'a' && h <= 'f' ? h - 'a' + 10 : h >= 'A' && h <= 'F' ? h - 'A' + 10 : -1;
                            if (d < 0) throw new NetSchemaException("bad JSON escape");
                            code = code * 16 + d;
                        }
                        sb.Append((char)code);
                        i += 4;
                        break;
                    default: throw new NetSchemaException("bad JSON escape");
                }
            }
            throw new NetSchemaException("unterminated JSON string");
        }

        static void Space(string s, ref int i)
        {
            while (i < s.Length && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) i++;
        }
    }
}
