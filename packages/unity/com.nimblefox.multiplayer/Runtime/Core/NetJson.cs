using System;
using System.Collections;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Globalization;
using System.Text;

namespace NimbleFox.Multiplayer
{
    /// <summary>
    /// JSON values for JSON bodies and the control messages the Unity layer reads and writes. Reading takes
    /// one JSON text (RFC 8259) as "JSON text" rule has it: strict UTF-8 (no overlong form, encoded surrogate,
    /// code point past U+10FFFF or truncated sequence), no byte order mark, JSON whitespace around the value and nothing
    /// after it, nesting depth at most <see cref="MaxDepth"/> (a scalar 0, <c>[]</c> 1), every number finite as a
    /// double, a repeated member name: the last one wins. Values: object → read-only
    /// <c>IDictionary&lt;string, object&gt;</c>, array → read-only <c>IList&lt;object&gt;</c>, string, double, bool,
    /// null. The reader stops one level past the limit, so a depth bomb costs about 130 stack frames (two per level:
    /// the value and its object or array).
    /// </summary>
    public static class NetJson
    {
        public const int MaxDepth = 64;

        static readonly object True = true, False = false;

        /// <summary>Reads one JSON text from <paramref name="count"/> bytes of UTF-8; false for anything else.</summary>
        public static bool TryParse(byte[] utf8, int offset, int count, out object value)
        {
            value = null;
            if (utf8 == null || offset < 0 || count < 0 || offset > utf8.Length - count) return false;
            var r = new Reader(utf8, offset, offset + count);
            try
            {
                r.Space();
                value = r.Value(0);
                r.Space();
                if (r.At != r.End) { value = null; return false; }
                return true;
            }
            catch (FormatException)
            {
                value = null;
                return false;
            }
        }

        public static bool TryParse(byte[] utf8, out object value) => TryParse(utf8, 0, utf8?.Length ?? 0, out value);

        public static bool TryParse(string text, out object value)
        {
            value = null;
            return text != null && TryParse(Encoding.UTF8.GetBytes(text), out value);
        }

        /// <summary>
        /// The JSON text of a value: dictionaries with string keys, lists, strings, bools, null and numbers. It is
        /// what <c>JSON.stringify</c> writes except for numbers, which are written round-trip (<c>"R"</c>), so
        /// <c>1E+15</c> or <c>1E-07</c> where JavaScript writes <c>1000000000000000</c> or <c>1e-7</c>; both are valid
        /// JSON for the same double. Throws <see cref="ArgumentException"/> for a non-finite number, a value of
        /// another type, or nesting deeper than <see cref="MaxDepth"/>.
        /// </summary>
        public static string Stringify(object value)
        {
            var sb = new StringBuilder();
            Write(sb, value, 0);
            return sb.ToString();
        }

        public static void Write(StringBuilder sb, object value) => Write(sb, value, 0);

        static void Write(StringBuilder sb, object value, int depth)
        {
            switch (value)
            {
                case null: sb.Append("null"); return;
                case string s: WriteString(sb, s); return;
                case bool b: sb.Append(b ? "true" : "false"); return;
                case int i: sb.Append(i.ToString(CultureInfo.InvariantCulture)); return;
                case long l: sb.Append(l.ToString(CultureInfo.InvariantCulture)); return;
                case uint u: sb.Append(u.ToString(CultureInfo.InvariantCulture)); return;
                case float f: WriteNumber(sb, f); return;
                case double d: WriteNumber(sb, d); return;
            }
            if (depth >= MaxDepth) throw new ArgumentException("nested deeper than " + MaxDepth);
            if (value is IDictionary<string, object> map)
            {
                sb.Append('{');
                bool first = true;
                foreach (var kv in map)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    WriteString(sb, kv.Key);
                    sb.Append(':');
                    Write(sb, kv.Value, depth + 1);
                }
                sb.Append('}');
                return;
            }
            if (value is IEnumerable list)
            {
                sb.Append('[');
                bool first = true;
                foreach (var item in list)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    Write(sb, item, depth + 1);
                }
                sb.Append(']');
                return;
            }
            throw new ArgumentException("no JSON form for " + value.GetType().Name);
        }

        static void WriteNumber(StringBuilder sb, double d)
        {
            if (double.IsNaN(d) || double.IsInfinity(d)) throw new ArgumentException("JSON numbers are finite");
            if (d == Math.Floor(d) && Math.Abs(d) < 1e15) sb.Append(((long)d).ToString(CultureInfo.InvariantCulture));
            else sb.Append(d.ToString("R", CultureInfo.InvariantCulture));
        }

        /// <summary>A JSON string literal, escaped as <c>JSON.stringify</c> does (lone surrogates as \u escapes).</summary>
        public static void WriteString(StringBuilder sb, string s)
        {
            sb.Append('"');
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '"': sb.Append("\\\""); continue;
                    case '\\': sb.Append("\\\\"); continue;
                    case '\b': sb.Append("\\b"); continue;
                    case '\f': sb.Append("\\f"); continue;
                    case '\n': sb.Append("\\n"); continue;
                    case '\r': sb.Append("\\r"); continue;
                    case '\t': sb.Append("\\t"); continue;
                }
                bool lone = char.IsHighSurrogate(c) ? i + 1 >= s.Length || !char.IsLowSurrogate(s[i + 1])
                    : char.IsLowSurrogate(c) && (i == 0 || !char.IsHighSurrogate(s[i - 1]));
                if (c < 0x20 || lone) sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                else sb.Append(c);
            }
            sb.Append('"');
        }

        /// <summary>A recursive-descent reader that never goes deeper than MaxDepth + 1 frames. Errors throw FormatException.</summary>
        struct Reader
        {
            readonly byte[] b;
            public int At;
            public readonly int End;
            StringBuilder sb;

            public Reader(byte[] bytes, int at, int end)
            {
                b = bytes;
                At = at;
                End = end;
                sb = null;
            }

            static FormatException Bad(string why) => new FormatException(why);

            public void Space()
            {
                while (At < End && (b[At] == ' ' || b[At] == '\t' || b[At] == '\n' || b[At] == '\r')) At++;
            }

            public object Value(int depth)
            {
                if (At >= End) throw Bad("ends early");
                byte c = b[At];
                if (c == '{' || c == '[')
                {
                    if (depth + 1 > MaxDepth) throw Bad("nested deeper than " + MaxDepth);
                    return c == '{' ? Object(depth + 1) : Array(depth + 1);
                }
                if (c == '"') return String();
                if (Word("true")) return True;
                if (Word("false")) return False;
                if (Word("null")) return null;
                return Number();
            }

            object Object(int depth)
            {
                At++;
                var map = new Dictionary<string, object>(StringComparer.Ordinal);
                Space();
                if (At < End && b[At] == '}')
                {
                    At++;
                    return new ReadOnlyDictionary<string, object>(map);
                }
                while (true)
                {
                    Space();
                    if (At >= End || b[At] != '"') throw Bad("a key is a string");
                    string key = String();
                    Space();
                    Expect(':');
                    Space();
                    map[key] = Value(depth); // a repeated name: the last one wins, as JSON.parse
                    Space();
                    if (At < End && b[At] == ',') { At++; continue; }
                    Expect('}');
                    return new ReadOnlyDictionary<string, object>(map);
                }
            }

            object Array(int depth)
            {
                At++;
                var list = new List<object>();
                Space();
                if (At < End && b[At] == ']')
                {
                    At++;
                    return new ReadOnlyCollection<object>(list);
                }
                while (true)
                {
                    Space();
                    list.Add(Value(depth));
                    Space();
                    if (At < End && b[At] == ',') { At++; continue; }
                    Expect(']');
                    return new ReadOnlyCollection<object>(list);
                }
            }

            void Expect(char c)
            {
                if (At >= End || b[At] != c) throw Bad("expected '" + c + "'");
                At++;
            }

            bool Word(string word)
            {
                if (End - At < word.Length) return false;
                for (int i = 0; i < word.Length; i++) if (b[At + i] != word[i]) return false;
                At += word.Length;
                return true;
            }

            object Number()
            {
                int start = At;
                if (At < End && b[At] == '-') At++;
                if (At < End && b[At] == '0') At++;
                else if (!Digits()) throw Bad("not JSON");
                if (At < End && b[At] == '.')
                {
                    At++;
                    if (!Digits()) throw Bad("a bad number");
                }
                if (At < End && (b[At] == 'e' || b[At] == 'E'))
                {
                    At++;
                    if (At < End && (b[At] == '+' || b[At] == '-')) At++;
                    if (!Digits()) throw Bad("a bad number");
                }
                // TryParse: Mono throws OverflowException where .NET gives infinity; neither is a JSON number here.
                string text = Encoding.ASCII.GetString(b, start, At - start);
                if (!double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out double d) || double.IsInfinity(d) || double.IsNaN(d))
                    throw Bad("a number past double's range");
                return d;
            }

            bool Digits()
            {
                int start = At;
                while (At < End && b[At] >= '0' && b[At] <= '9') At++;
                return At > start;
            }

            string String()
            {
                At++; // the opening quote
                int plain = At;
                while (At < End && b[At] != '"' && b[At] != '\\' && b[At] >= 0x20 && b[At] < 0x80) At++;
                if (At < End && b[At] == '"')
                {
                    // ASCII without escapes, the common case.
                    string s = Encoding.ASCII.GetString(b, plain, At - plain);
                    At++;
                    return s;
                }
                if (sb == null) sb = new StringBuilder();
                sb.Clear();
                sb.Append(Encoding.ASCII.GetString(b, plain, At - plain));
                while (true)
                {
                    if (At >= End) throw Bad("an unterminated string");
                    int c = b[At];
                    if (c == '"')
                    {
                        At++;
                        return sb.ToString();
                    }
                    if (c < 0x20) throw Bad("a control character in a string");
                    if (c == '\\')
                    {
                        Escape();
                        continue;
                    }
                    if (c < 0x80)
                    {
                        sb.Append((char)c);
                        At++;
                        continue;
                    }
                    int more, cp, min;
                    if ((c & 0xE0) == 0xC0) { more = 1; cp = c & 0x1F; min = 0x80; }
                    else if ((c & 0xF0) == 0xE0) { more = 2; cp = c & 0x0F; min = 0x800; }
                    else if ((c & 0xF8) == 0xF0) { more = 3; cp = c & 0x07; min = 0x10000; }
                    else throw Bad("not UTF-8");
                    if (End - At <= more) throw Bad("a truncated UTF-8 sequence");
                    for (int k = 1; k <= more; k++)
                    {
                        int next = b[At + k];
                        if ((next & 0xC0) != 0x80) throw Bad("not UTF-8");
                        cp = cp << 6 | (next & 0x3F);
                    }
                    if (cp < min || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) throw Bad("not UTF-8");
                    At += more + 1;
                    if (cp >= 0x10000)
                    {
                        cp -= 0x10000;
                        sb.Append((char)(0xD800 + (cp >> 10))).Append((char)(0xDC00 + (cp & 0x3FF)));
                    }
                    else sb.Append((char)cp);
                }
            }

            void Escape()
            {
                if (++At >= End) throw Bad("a bad escape");
                switch (b[At])
                {
                    case (byte)'"': sb.Append('"'); break;
                    case (byte)'\\': sb.Append('\\'); break;
                    case (byte)'/': sb.Append('/'); break;
                    case (byte)'b': sb.Append('\b'); break;
                    case (byte)'f': sb.Append('\f'); break;
                    case (byte)'n': sb.Append('\n'); break;
                    case (byte)'r': sb.Append('\r'); break;
                    case (byte)'t': sb.Append('\t'); break;
                    case (byte)'u':
                        if (End - At <= 4) throw Bad("a bad escape");
                        int code = 0;
                        for (int k = 1; k <= 4; k++)
                        {
                            int h = b[At + k];
                            int d = h >= '0' && h <= '9' ? h - '0' : h >= 'a' && h <= 'f' ? h - 'a' + 10 : h >= 'A' && h <= 'F' ? h - 'A' + 10 : -1;
                            if (d < 0) throw Bad("a bad escape");
                            code = code * 16 + d;
                        }
                        sb.Append((char)code); // a lone surrogate is kept, as JSON.parse keeps it
                        At += 4;
                        break;
                    default: throw Bad("a bad escape");
                }
                At++;
            }
        }
    }

    /// <summary>
    /// Request ids for control messages that carry one (social calls, <c>setSharedIf</c>, tickets). They are
    /// idempotency keys, so every call gets a fresh one: 24 characters of <c>[A-Za-z0-9_-]</c>, 144 random
    /// bits from a cryptographic generator (Mono's <c>new Random()</c> is seeded from the clock). A resend of the same
    /// call keeps its id. Safe from several threads.
    /// </summary>
    public static class NetRequestIds
    {
        const string Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
        const int Length = 24;
        static readonly System.Security.Cryptography.RandomNumberGenerator random = System.Security.Cryptography.RandomNumberGenerator.Create();

        public static string New()
        {
            var bytes = new byte[Length];
            lock (random) random.GetBytes(bytes);
            var chars = new char[Length];
            for (int i = 0; i < Length; i++) chars[i] = Alphabet[bytes[i] & 63]; // 256 = 4 × 64: uniform
            return new string(chars);
        }
    }
}
